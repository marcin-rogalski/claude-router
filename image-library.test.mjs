import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { test } from "node:test";
import { createImageLibrary } from "./image-library.mjs";
import { moveToTrash } from "./mac-desktop.mjs";
import { assertMessageIsJson } from "./orca-json.mjs";
import { saveImageDetails } from "./runtime/image-details.mjs";

const icon = readFileSync(new URL("./assets/icon.png", import.meta.url));
const isMac = process.platform === "darwin";
const details = { prompt: "Żółta łódź na jeziorze", providerId: "omlx", model: "painter", size: "1920x1080", drawnSize: "1920x1088", seconds: 89, steps: 12 };

function createFolder(names) {
	const imagesDir = mkdtempSync(join(tmpdir(), "image-library-"));
	for (const [index, name] of names.entries()) {
		writeFileSync(join(imagesDir, name), icon);
		utimesSync(join(imagesDir, name), 1000 - index, 1000 - index);
	}
	return imagesDir;
}

const namesOf = ({ images }) => images.map(({ name }) => name);

test("pages follow one another without a gap, also when an image is deleted in between", async () => {
	const imagesDir = createFolder(["a.png", "b.png", "c.png", "d.png", "e.png"]);
	const library = createImageLibrary({ imagesDir });
	const first = await library.listImages({ limit: 2 });
	assert.deepEqual([namesOf(first), first.totalCount, first.hasMore], [["a.png", "b.png"], 5, true]);
	rmSync(join(imagesDir, "b.png"));
	const rest = await library.listImages({ limit: 5, after: first.images[1] });
	assert.deepEqual([namesOf(rest), rest.totalCount, rest.hasMore], [["c.png", "d.png", "e.png"], 4, false]);
});

test("images saved in the same moment all get their page", async () => {
	const imagesDir = createFolder(["a.png", "b.png", "c.png"]);
	for (const name of ["a.png", "b.png", "c.png"]) utimesSync(join(imagesDir, name), 1000, 1000);
	const library = createImageLibrary({ imagesDir });
	const seen = [];
	for (let after; ; ) {
		const page = await library.listImages({ limit: 1, after });
		seen.push(...namesOf(page));
		if (!page.hasMore) break;
		after = page.images[0];
	}
	assert.deepEqual(seen, ["c.png", "b.png", "a.png"]);
});

test("links, folders and other files are not in the library, and a missing folder is an empty one", async () => {
	const imagesDir = createFolder(["real.png", "notes.txt"]);
	symlinkSync(join(imagesDir, "real.png"), join(imagesDir, "link.png"));
	mkdirSync(join(imagesDir, "folder.png"));
	assert.deepEqual(namesOf(await createImageLibrary({ imagesDir }).listImages({})), ["real.png"]);
	assert.deepEqual(await createImageLibrary({ imagesDir: join(imagesDir, "missing") }).listImages({}), { images: [], matchCount: 0, totalCount: 0, hasMore: false, timings: [] });
});

test("a slow list that ends in the middle of another one does not lose the details of a newer image", async () => {
	const imagesDir = createFolder(["old.png"]);
	const answers = {};
	const listDetails = async (paths) => {
		if (paths.length > 0) await new Promise((resolve) => (answers[paths.map((path) => basename(path)).join()] = resolve));
		return new Map(paths.map((path) => [path, details]));
	};
	const library = createImageLibrary({ imagesDir, listDetails });
	const startList = async (askedName) => {
		const list = library.listImages({});
		while (!answers[askedName]) await new Promise((resolve) => setImmediate(resolve));
		return {
			finish() {
				answers[askedName]();
				return list;
			},
		};
	};
	const detailsOf = ({ images }) => images.map((image) => [image.name, image.details?.prompt]);

	const slowList = await startList("old.png");
	rmSync(join(imagesDir, "old.png"));
	writeFileSync(join(imagesDir, "newer.png"), icon);
	utimesSync(join(imagesDir, "newer.png"), 1000, 1000);
	await (await startList("newer.png")).finish();
	writeFileSync(join(imagesDir, "newest.png"), icon);
	const thirdList = await startList("newest.png");
	await slowList.finish();
	const expected = [["newest.png", details.prompt], ["newer.png", details.prompt]];
	assert.deepEqual(detailsOf(await thirdList.finish()), expected);
	assert.deepEqual(detailsOf(await library.listImages({})), expected);
});

test("a search finds every word in the description or the name, whatever the case and the diacritics", { skip: !isMac }, async () => {
	const imagesDir = createFolder(["2026-01-01-120000-boat.png", "2026-01-02-120000-rudy-lis.png"]);
	await saveImageDetails(join(imagesDir, "2026-01-01-120000-boat.png"), details);
	const library = createImageLibrary({ imagesDir });
	const find = async (query) => namesOf(await library.listImages({ query })).map((name) => name.slice(18));
	assert.deepEqual(await find("LODZ zolta"), ["boat.png"]);
	assert.deepEqual(await find("rudy"), ["rudy-lis.png"]);
	assert.deepEqual(await find("lodz rudy"), []);
	const { images, timings } = await library.listImages({});
	assert.deepEqual([images[0].details, images[1].details], [details, null]);
	assert.deepEqual(timings, [{ providerId: "omlx", model: "painter", drawnSize: "1920x1088", steps: 12, seconds: 89, isEdit: false }]);
});

test("a file named while ł was still kept in names is found next to a new one, with either letter", async () => {
	const library = createImageLibrary({ imagesDir: createFolder(["2026-01-01-120000-płaski-styl.png", "2026-01-02-120000-plaski-styl.png"]) });
	for (const query of ["płaski", "plaski"]) assert.equal((await library.listImages({ query })).images.length, 2, query);
});

test("one answer stays under Orca's limit when every description is very long", { skip: !isMac }, async () => {
	const names = Array.from({ length: 60 }, (_, index) => `${String(index).padStart(2, "0")}.png`);
	const imagesDir = createFolder(names);
	await Promise.all(names.map((name) => saveImageDetails(join(imagesDir, name), { ...details, prompt: "ż".repeat(10_000) })));
	const page = await createImageLibrary({ imagesDir }).listImages({ limit: 200 });
	assert.ok(Buffer.byteLength(JSON.stringify(page)) < 1024 * 1024);
	assert.ok(page.hasMore && page.images.length > 10);
});

test("an image that cannot be drawn small has no thumbnail and does not stop the others", { skip: !isMac }, async () => {
	const imagesDir = createFolder(["good.png", "broken.png"]);
	writeFileSync(join(imagesDir, "broken.png"), "not an image");
	const files = ["broken.png", "good.png"].map((name) => ({ path: join(imagesDir, name), changedAtMs: 1 }));
	const [broken, good] = await createImageLibrary({ imagesDir }).listThumbnails(files);
	assert.equal(broken.thumbnailUrl, null);
	assert.match(good.thumbnailUrl, /^data:image\/jpeg;base64,/);
});

test("the Trash gets the paths as arguments, never as part of the script", async () => {
	const calls = [];
	const paths = ['/images/a"; doBadThing(); ".png', "/images/b.png"];
	await moveToTrash(paths, { runFile: async (file, args) => calls.push({ file, args }) });
	assert.equal(calls[0].file, "/usr/bin/osascript");
	assert.deepEqual(calls[0].args.slice(-2), paths);
	assert.equal(calls[0].args[3].includes("doBadThing"), false);
});

test("an image made with the provider's own steps gives a page Orca accepts", async () => {
	const imagesDir = createFolder(["a.png"]);
	const { steps, ...detailsWithoutSteps } = details;
	const listDetails = async (paths) => new Map(paths.map((path) => [path, detailsWithoutSteps]));
	const page = await createImageLibrary({ imagesDir, listDetails }).listImages({});
	assertMessageIsJson(page, "the page");
	assert.deepEqual(page.timings, [{ providerId: "omlx", model: "painter", drawnSize: "1920x1088", seconds: 89, isEdit: false }]);
});
