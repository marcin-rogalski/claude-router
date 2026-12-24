import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { prepareDefaultPath, saveNewImage } from "./image-files.mjs";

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
