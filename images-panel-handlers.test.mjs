import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { registerImagesPanelHandlers } from "./images-panel-handlers.mjs";
import { createTranslator } from "./runtime/i18n/translator.mjs";

const icon = readFileSync(new URL("./assets/icon.png", import.meta.url));
const privateImage = Buffer.concat([icon, Buffer.from("private")]);
const needsMac = { skip: process.platform !== "darwin" && "photos are shown with a macOS tool" };

function createWorker() {
	const homeDir = mkdtempSync(join(tmpdir(), "images-handlers-"));
	const imagesDir = join(homeDir, "Pictures", "claude-router");
	mkdirSync(imagesDir, { recursive: true });
	const save = (path, bytes = icon) => {
		writeFileSync(path, bytes);
		return path;
	};
	const handlers = {};
	const sentPhotos = [];
	const worker = { homeDir, imagesDir, save, sentPhotos, chosenPaths: [], ask: (name, input) => handlers[name](input) };
	registerImagesPanelHandlers(
		{ panels: { handle: (name, handler) => (handlers[name] = handler) } },
		{
			homeDir,
			async fetch(_url, { body }) {
				if (body) sentPhotos.push(...(JSON.parse(body).photos ?? []));
				return Response.json({ phase: "idle" });
			},
			runFile: async () => ({ stdout: JSON.stringify(worker.chosenPaths) }),
			router: { isRestartPending: () => false },
			translate: createTranslator("en").translate,
		},
	);
	return worker;
}

const edit = (worker, path) => worker.ask("images.startJob", { prompt: "x", photoPaths: [path] });

test("a photo replaced by a link after it was added is not sent", async () => {
	const worker = createWorker();
	const privatePath = worker.save(join(worker.homeDir, "private.png"), privateImage);
	const libraryPath = join(worker.imagesDir, "fox.png");
	const chosenPath = worker.save(join(worker.homeDir, "chosen.png"));
	worker.chosenPaths = [chosenPath];
	await worker.ask("images.choosePhotos", { isWaiting: false });
	rmSync(chosenPath);
	for (const path of [libraryPath, chosenPath]) {
		symlinkSync(privatePath, path);
		await assert.rejects(edit(worker, path), /is a link to another file now/);
		assert.deepEqual(await worker.ask("images.listPhotos", { paths: [path] }), []);
	}
	assert.deepEqual(worker.sentPhotos, []);
});

test("a link chosen in the window stands for the file it led to then", needsMac, async () => {
	const worker = createWorker();
	const linkPath = join(worker.homeDir, "link.png");
	const targetPath = worker.save(join(worker.homeDir, "target.png"));
	symlinkSync(targetPath, linkPath);
	worker.chosenPaths = [linkPath];
	const { photos } = await worker.ask("images.choosePhotos", { isWaiting: false });
	assert.match(photos[0].path, /target\.png$/);
	await edit(worker, photos[0].path);
	assert.equal(worker.sentPhotos.length, 1);
});

test("a photo that is gone is called gone, not missing from the form", async () => {
	const worker = createWorker();
	const libraryPath = join(worker.imagesDir, "fox.png");
	await assert.rejects(edit(worker, libraryPath), { message: `there is no file ${libraryPath}` });
	await assert.rejects(edit(worker, join(worker.homeDir, "never-chosen.png")), /was not added to the form/);
});

test("the good photos of a choice are added, and each bad one is named with its reason", needsMac, async () => {
	const worker = createWorker();
	const pathOf = (name) => join(worker.homeDir, name);
	const damagedPath = worker.save(pathOf("damaged.png"), icon.subarray(0, 12));
	const textPath = worker.save(pathOf("text.png"), "no image");
	worker.chosenPaths = [worker.save(pathOf("a.png")), damagedPath, textPath, pathOf("gone.png"), worker.save(pathOf("b.png"))];
	const { photos, problems } = await worker.ask("images.choosePhotos", { isWaiting: false });
	assert.deepEqual(photos.map(({ name }) => name), ["a.png", "b.png"]);
	assert.deepEqual(problems, [`${damagedPath} cannot be opened as an image, so it may be damaged`, `${textPath} is not a PNG, JPEG or WebP image`, `there is no file ${pathOf("gone.png")}`]);
	worker.chosenPaths = Array.from({ length: 17 }, (_, index) => worker.save(pathOf(`${index}.png`)));
	const many = await worker.ask("images.choosePhotos", { isWaiting: false });
	assert.deepEqual([many.photos.length, many.problems], [16, ["at most 16 photos can be edited at once"]]);
});
