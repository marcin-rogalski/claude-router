import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, renameSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { listImageDetails, saveImageDetails } from "./image-details.mjs";

const details = { prompt: "Żółty kot: 2 koty\nz „ogonem”", providerId: "omlx", model: "painter", size: "1920x1080", drawnSize: "1920x1088", seed: 7, steps: 12, seconds: 89 };

function createImages(...names) {
	const folder = mkdtempSync(join(tmpdir(), "image-details-"));
	return names.map((name) => {
		writeFileSync(join(folder, name), "x");
		return join(folder, name);
	});
}

const onlyOnMac = { skip: process.platform !== "darwin" && "extended attributes are read with a macOS tool" };

test("the details follow a renamed file, and a file without them does not hide those of others", onlyOnMac, async () => {
	const [fox, plain, dog] = createImages("a: fox.png", "plain.png", "dog.png");
	await saveImageDetails(fox, details);
	await saveImageDetails(dog, { ...details, seed: 8 });
	const renamed = fox.replace("a: fox", "b: fox");
	renameSync(fox, renamed);
	const found = await listImageDetails([plain, renamed, dog, "/nowhere/gone.png"]);
	assert.deepEqual([...found], [[renamed, details], [dog, { ...details, seed: 8 }]]);
	assert.deepEqual([...(await listImageDetails([]))], []);
});

test("details that cannot be read count as none", onlyOnMac, async () => {
	const paths = createImages("text.png", "wrong.png");
	execFileSync("/usr/bin/xattr", ["-w", "dev.claude-router.image", "not base64 json", paths[0]]);
	execFileSync("/usr/bin/xattr", ["-w", "dev.claude-router.image", Buffer.from('{"prompt":5}').toString("base64"), paths[1]]);
	assert.equal((await listImageDetails(paths)).size, 0);
});

test("a very long prompt is cut instead of failing", onlyOnMac, async () => {
	const [path] = createImages("long.png");
	await saveImageDetails(path, { ...details, prompt: "ż".repeat(50_000) });
	assert.equal((await listImageDetails([path])).get(path).prompt.length, 10_000);
});
