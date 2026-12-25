import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, readdirSync } from "node:fs";
import fsPromises from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, mock, test } from "node:test";
import { setImmediate as waitForEvents } from "node:timers/promises";
import { runDiskStep } from "./disk-step.mjs";
import { prepareChosenPath, prepareDefaultPath, runInTemporaryDir, saveNewFile } from "./saved-files.mjs";

const createFolder = () => mkdtempSync(join(tmpdir(), "disk-step-"));

/** Holds every call of a file function until the test ends it, as a disk that is gone does. */
function holdFileCalls(name) {
	const call = fsPromises[name];
	const releases = [];
	mock.method(fsPromises, name, async (...args) => {
		await new Promise((resolve) => releases.push(resolve));
		return call(...args);
	});
	syncBuiltinESMExports();
	return { releaseAll: () => releases.splice(0).forEach((release) => release()) };
}

afterEach(() => {
	mock.timers.reset();
	mock.restoreAll();
	syncBuiltinESMExports();
});

test("every step on a disk that is gone ends with a reason when its time is up", async () => {
	const folder = createFolder();
	const at = new Date();
	const steps = [
		["mkdir", () => prepareChosenPath(join(folder, "a.svg"), [".svg"])],
		["access", () => prepareDefaultPath({ folder, text: "x", fallbackName: "x", extension: ".svg", at })],
		["lstat", () => prepareChosenPath(join(folder, "a.svg"), [".svg"])],
		["open", () => saveNewFile(join(folder, "a.svg"), "x")],
		["mkdtemp", () => runInTemporaryDir(async () => {})],
	];
	for (const [name, runStep] of steps) {
		mock.timers.enable({ apis: ["setTimeout"] });
		const calls = holdFileCalls(name);
		const refused = assert.rejects(runStep(), { code: "diskNotAnswering" }, name);
		// The steps before the held one use the real disk.
		for (let turn = 0; turn < 200; turn += 1) await new Promise((resolve) => setImmediate(resolve));
		mock.timers.tick(90_000);
		await refused;
		calls.releaseAll();
		mock.timers.reset();
		mock.restoreAll();
		syncBuiltinESMExports();
	}
});

test("a write that ends after everyone stopped waiting leaves no file, and the next file keeps its place", async () => {
	const path = join(createFolder(), "a.svg");
	const calls = holdFileCalls("open");
	const controller = new AbortController();
	const stuck = saveNewFile(path, "late", { signal: controller.signal });
	controller.abort(new Error("cancelled"));
	await assert.rejects(stuck, /cancelled/);
	mock.restoreAll();
	syncBuiltinESMExports();
	assert.equal(await saveNewFile(path, "next"), path);
	calls.releaseAll();
	await new Promise((resolve) => setTimeout(resolve, 50));
	assert.equal(readFileSync(path, "utf8"), "next");

	const alonePath = join(createFolder(), "b.svg");
	const lateCalls = holdFileCalls("open");
	const lateController = new AbortController();
	const late = saveNewFile(alonePath, "late", { signal: lateController.signal });
	lateController.abort(new Error("cancelled"));
	await assert.rejects(late, /cancelled/);
	lateCalls.releaseAll();
	await new Promise((resolve) => setTimeout(resolve, 50));
	assert.equal(existsSync(alonePath), false);
	assert.deepEqual(readdirSync(join(alonePath, "..")), []);
});

test("paths on a disk that is gone never take every thread, so the owner's own folders still work", async () => {
	const started = [];
	const ends = [];
	const controller = new AbortController();
	const runStuck = (name) => runDiskStep(name, () => new Promise((resolve) => {
		started.push(name);
		ends.push(resolve);
	}), { signal: controller.signal, isOutside: true });
	const stuck = ["a", "b", "c", "d"].map(runStuck);
	await waitForEvents();
	assert.deepEqual(started, ["a", "b"]);
	assert.equal(await runDiskStep("own", async () => "works"), "works");
	controller.abort(new Error("given up"));
	for (const step of stuck) await assert.rejects(step, /given up/);
	const afterwards = runDiskStep("later", async () => "later works", { isOutside: true });
	await assert.rejects(runDiskStep("still gone", async () => {}, { isOutside: true, timeoutMs: 20 }), { code: "diskNotAnswering", params: { path: "still gone" } });
	ends[0]();
	assert.equal(await afterwards, "later works");
	ends[1]();
	assert.deepEqual(started, ["a", "b"], "a step nobody waits for any more never starts");
});
