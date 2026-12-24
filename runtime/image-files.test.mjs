import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { listImageFiles, prepareDefaultPath, saveNewImage } from "./image-files.mjs";

const createFolder = () => mkdtempSync(join(tmpdir(), "image-files-"));

test("a path taken during the wait gets a number instead of losing either file", async () => {
	const path = join(createFolder(), "fox.png");
	assert.equal(await saveNewImage(path, "first"), path);
	assert.equal(await saveNewImage(path, "second"), path.replace(".png", "-2.png"));
	assert.equal(await saveNewImage(path, "third"), path.replace(".png", "-3.png"));
	assert.equal(readFileSync(path, "utf8"), "first");
});

test("a prompt without letters or digits still gives a file name, and a long one is cut", async () => {
	const homeDir = createFolder();
	const at = new Date(2026, 0, 2, 3, 4, 5);
	assert.match(await prepareDefaultPath({ homeDir, prompt: "../../!", at }), /claude-router\/2026-01-02-030405-image\.png$/);
	const longPath = await prepareDefaultPath({ homeDir, prompt: "very ".repeat(100), at });
	assert.ok(longPath.split("/").at(-1).length < 80);
});

test("the image list has only images, the newest first, and a missing folder gives an empty one", async () => {
	const folder = createFolder();
	for (const [name, savedAtSeconds] of [["old.png", 100], ["new.JPG", 300], ["middle.webp", 200], ["notes.txt", 400], [".hidden.png", 500]]) {
		writeFileSync(join(folder, name), "x");
		utimesSync(join(folder, name), savedAtSeconds, savedAtSeconds);
	}
	mkdirSync(join(folder, "folder.png"));
	assert.deepEqual(await listImageFiles(folder), [
		{ path: join(folder, "new.JPG"), savedAtMs: 300_000 },
		{ path: join(folder, "middle.webp"), savedAtMs: 200_000 },
		{ path: join(folder, "old.png"), savedAtMs: 100_000 },
	]);
	assert.deepEqual(await listImageFiles(join(folder, "missing")), []);
});
