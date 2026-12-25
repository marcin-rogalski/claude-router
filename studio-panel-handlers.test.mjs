import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { test } from "node:test";
import { saveProviderRoutes } from "./model-pins.mjs";
import { assertMessageIsJson } from "./orca-json.mjs";
import { getRouterPaths } from "./router-plugin.mjs";
import { createWav } from "./runtime/fixtures/wav.mjs";
import { createTranslator } from "./runtime/i18n/translator.mjs";
import { recordMediaDetails } from "./runtime/media-details.mjs";
import { getLibraryDir } from "./runtime/media-generation.mjs";
import { createDefaultProviderRoutes } from "./runtime/providers.mjs";
import { registerStudioPanelHandlers } from "./studio-panel-handlers.mjs";

const needsMac = { skip: process.platform !== "darwin" && "details are kept with a macOS tool" };
const drawing = '<svg viewBox="0 0 10 10"><circle cx="5" cy="5" r="4"/></svg>';
const soundDetails = { kindId: "speech", text: "Żółta łódź", providerId: "omlx", model: "speaker", voice: "anna", soundSeconds: 1 };

function createWorker() {
	const homeDir = mkdtempSync(join(tmpdir(), "studio-handlers-"));
	const paths = getRouterPaths(homeDir);
	mkdirSync(paths.runtimeDir, { recursive: true });
	saveProviderRoutes(paths, { ...createDefaultProviderRoutes(homeDir), providers: [{ id: "omlx", name: "oMLX", kind: "omlx", baseUrl: "http://127.0.0.1:1", apiKey: "test-key" }], defaultProviderId: "omlx" });
	const [audioDir, vectorsDir] = ["audio", "vectors"].map((id) => getLibraryDir(homeDir, id));
	for (const folder of [audioDir, vectorsDir]) mkdirSync(folder, { recursive: true });
	const handlers = {};
	const worker = { homeDir, audioDir, vectorsDir, chosenPaths: [], fetched: [], status: 200, isRestartPending: false };
	worker.save = (path, bytes) => {
		writeFileSync(path, bytes);
		return path;
	};
	worker.ask = async (name, input) => {
		const answer = await handlers[name](input);
		assertMessageIsJson(answer, name);
		return answer;
	};
	registerStudioPanelHandlers(
		{ panels: { handle: (name, handler) => (handlers[name] = handler) } },
		{
			paths,
			homeDir,
			async fetch(url, { method = "GET", body } = {}) {
				worker.fetched.push({ path: new URL(url).pathname, method, body: body && JSON.parse(body) });
				if (url.includes("/v1/audio/voices")) return Response.json({ voices: ["anna", { id: "marek" }] });
				return Response.json({ phase: "idle" }, { status: worker.status });
			},
			runFile: (file) => Object.assign(Promise.resolve({ stdout: JSON.stringify(worker.chosenPaths) }), { child: { stdin: { end: (text) => (worker.copied = { file, text }) } } }),
			router: { isRestartPending: () => worker.isRestartPending },
			translate: createTranslator("en").translate,
		},
	);
	return worker;
}

const transcribe = (worker, audioPath) => worker.ask("studio.startJob", { kindId: "transcript", audioPath });
const listSentPaths = ({ fetched }) => fetched.filter(({ body }) => body?.audioFile).map(({ body }) => body.audioFile.path);

test("only a recording the owner chose is sent to the router", async () => {
	const worker = createWorker();
	const wav = createWav({ seconds: 1 });
	const chosenPath = worker.save(join(worker.homeDir, "chosen.wav"), wav);
	const otherPath = worker.save(join(worker.homeDir, "other.wav"), wav);
	await assert.rejects(transcribe(worker, chosenPath), /was not chosen here/);
	worker.chosenPaths = [chosenPath];
	assert.deepEqual(await worker.ask("studio.chooseRecording", { isWaiting: false }), { isOpen: false, recording: { path: chosenPath, name: "chosen.wav" } });
	await transcribe(worker, chosenPath);
	await assert.rejects(transcribe(worker, otherPath), /was not chosen here/);
	assert.deepEqual(listSentPaths(worker), [chosenPath]);
	assert.deepEqual(Buffer.from(worker.fetched.at(-2).body.audioFile.base64, "base64"), wav);
});

test("a chosen recording that a link replaced is not sent", async () => {
	const worker = createWorker();
	const chosenPath = worker.save(join(worker.homeDir, "chosen.wav"), createWav({ seconds: 1 }));
	const privatePath = worker.save(join(worker.homeDir, "private.wav"), createWav({ seconds: 1 }));
	worker.chosenPaths = [chosenPath];
	await worker.ask("studio.chooseRecording", { isWaiting: false });
	rmSync(chosenPath);
	symlinkSync(privatePath, chosenPath);
	await assert.rejects(transcribe(worker, chosenPath), /is a link to another file now/);
	assert.deepEqual(listSentPaths(worker), []);
});

test("a chosen file that is no recording is refused at once, and a cancelled window chooses nothing", async () => {
	const worker = createWorker();
	worker.chosenPaths = [worker.save(join(worker.homeDir, "key.wav"), "secret")];
	await assert.rejects(worker.ask("studio.chooseRecording", { isWaiting: false }), /is not a sound recording in a known format/);
	worker.chosenPaths = [];
	assert.deepEqual(await worker.ask("studio.chooseRecording", { isWaiting: false }), { isOpen: false, recording: null });
});

test("the recording of a listed transcript can be sent again after the worker started anew", needsMac, async () => {
	const worker = createWorker();
	const sourcePath = worker.save(join(worker.homeDir, "talk.wav"), createWav({ seconds: 1 }));
	const transcriptPath = worker.save(join(worker.audioDir, "talk.txt"), "Good morning");
	await recordMediaDetails(transcriptPath, { kindId: "transcript", text: "Good morning", providerId: "omlx", model: "listener", sourcePath });
	await transcribe(worker, sourcePath);
	assert.deepEqual(listSentPaths(worker), [sourcePath]);
});

test("a job goes to the address of its kind, and an unknown kind goes nowhere", async () => {
	const worker = createWorker();
	await worker.ask("studio.startJob", { kindId: "speech", text: "Hello", voice: "anna", providerId: "omlx", model: "speaker" });
	await worker.ask("studio.cancelJob", { kindId: "vector" });
	assert.deepEqual(worker.fetched, [
		{ path: "/studio/jobs/speech", method: "GET", body: undefined },
		{ path: "/studio/jobs/speech", method: "POST", body: { text: "Hello", voice: "anna", providerId: "omlx", model: "speaker" } },
		{ path: "/studio/jobs/vector", method: "DELETE", body: undefined },
	]);
	await assert.rejects(worker.ask("studio.getJob", { kindId: "../images/job" }), /no media kind/);
	assert.equal(worker.fetched.length, 3);
});

test("a router that waits for a restart gets no text, and a busy one is named", async () => {
	const worker = createWorker();
	worker.status = 409;
	await assert.rejects(worker.ask("studio.getJob", { kindId: "speech" }), /another job of this kind is running/);
	worker.isRestartPending = true;
	await assert.rejects(worker.ask("studio.startJob", { kindId: "speech", text: "private" }), /Restart the router first/);
	assert.equal(worker.fetched.length, 1);
});

test("a library lists the files of its kinds and finds them by what they say", needsMac, async () => {
	const worker = createWorker();
	const soundPath = worker.save(join(worker.audioDir, "a.wav"), createWav({ seconds: 1 }));
	worker.save(join(worker.audioDir, "b.txt"), "notes");
	worker.save(join(worker.audioDir, "song.mp3"), "ID3");
	worker.save(join(worker.vectorsDir, "c.svg"), drawing);
	await recordMediaDetails(soundPath, soundDetails);
	const all = await worker.ask("studio.list", { libraryId: "audio" });
	assert.deepEqual(all.files.map(({ name, kindId }) => [name, kindId]).sort(), [["a.wav", "speech"], ["b.txt", "transcript"]]);
	assert.deepEqual([all.matchCount, all.totalCount, all.hasMore], [2, 2, false]);
	const found = await worker.ask("studio.list", { libraryId: "audio", query: "zolta lodz" });
	assert.deepEqual(found.files.map(({ path, details }) => [path, details]), [[soundPath, soundDetails]]);
	assert.deepEqual((await worker.ask("studio.list", { libraryId: "vectors" })).files.map(({ name }) => name), ["c.svg"]);
	await assert.rejects(worker.ask("studio.list", { libraryId: "images" }), /no media library/);
});

test("a drawing put in the folder by hand is cleaned before the panel sees it", async () => {
	const worker = createWorker();
	const hostilePath = worker.save(join(worker.vectorsDir, "hostile.svg"), `<?xml version="1.0"?>${drawing.replace("<circle", '<script>alert(1)</script><image href="https://example.com/x.png"/><circle onload="alert(1)"')}`);
	const { previewUrl } = await worker.ask("studio.findPreview", { path: hostilePath });
	const [prefix, base64] = previewUrl.split(",");
	const svg = Buffer.from(base64, "base64").toString("utf8");
	assert.equal(prefix, "data:image/svg+xml;base64");
	assert.match(svg, /<circle/);
	assert.doesNotMatch(svg, /script|onload|example/);
	const brokenPath = worker.save(join(worker.vectorsDir, "broken.svg"), "no drawing");
	await assert.rejects(worker.ask("studio.findPreview", { path: brokenPath }), /damaged, too large or not safe/);
});

test("a transcript is shown as text, and a file that is gone as none", async () => {
	const worker = createWorker();
	const path = worker.save(join(worker.audioDir, "talk.txt"), "Dzień dobry");
	assert.deepEqual(await worker.ask("studio.findPreview", { path }), { text: "Dzień dobry" });
	assert.equal(await worker.ask("studio.findPreview", { path: join(worker.audioDir, "gone.txt") }), null);
});

test("the text of a transcript is copied, and a sound has none", async () => {
	const worker = createWorker();
	await worker.ask("studio.copyTranscript", { path: worker.save(join(worker.audioDir, "talk.txt"), "Dzień dobry") });
	assert.deepEqual(worker.copied, { file: "/usr/bin/pbcopy", text: "Dzień dobry" });
	await assert.rejects(worker.ask("studio.copyTranscript", { path: worker.save(join(worker.audioDir, "a.wav"), "x") }), /no longer in the folder/);
});

test("a long sound arrives in parts that each fit in an answer", async () => {
	const worker = createWorker();
	const wav = createWav({ seconds: 30 });
	wav.write("end", wav.length - 3, "latin1");
	const path = worker.save(join(worker.audioDir, "long.wav"), wav);
	const parts = [];
	for (let start = 0, byteCount = 1; start < byteCount; start += parts.at(-1).length) {
		const answer = await worker.ask("studio.readSoundPart", { path, start });
		assert.ok(JSON.stringify(answer).length < 1024 ** 2);
		parts.push(Buffer.from(answer.base64, "base64"));
		({ byteCount } = answer);
	}
	assert.equal(parts.length, 3);
	assert.deepEqual(Buffer.concat(parts), wav);
	await assert.rejects(worker.ask("studio.readSoundPart", { path, start: -1 }), /whole number/);
});

test("files outside the folders of the Studio cannot be read, shown, copied or moved", async () => {
	const worker = createWorker();
	const outsidePaths = [
		worker.save(join(worker.homeDir, "private.txt"), "secret"),
		worker.save(join(dirname(worker.audioDir), "private.wav"), "secret"),
		`${worker.audioDir}/../../${basename(worker.homeDir)}/private.txt`,
		worker.save(join(worker.audioDir, "key.pem"), "secret"),
		worker.save(join(worker.vectorsDir, "note.txt"), "secret"),
		["a"],
	];
	for (const path of outsidePaths) {
		for (const name of ["studio.findPreview", "studio.showInFinder", "studio.copyPath"]) await assert.rejects(worker.ask(name, { path }), /not in a folder of the Studio/);
		await assert.rejects(worker.ask("studio.readSoundPart", { path, start: 0 }), /not in a folder of the Studio/);
		await assert.rejects(worker.ask("studio.moveToTrash", { paths: [path] }), /not in a folder of the Studio/);
	}
	const linkPath = join(worker.audioDir, "link.txt");
	symlinkSync(outsidePaths[0], linkPath);
	assert.equal(await worker.ask("studio.findPreview", { path: linkPath }), null);
});

test("the voices of a model come from its provider", async () => {
	const worker = createWorker();
	assert.deepEqual(await worker.ask("studio.listVoices", { providerId: "omlx", model: "speaker" }), ["anna", "marek"]);
	await assert.rejects(worker.ask("studio.listVoices", { providerId: "gone", model: "speaker" }));
});
