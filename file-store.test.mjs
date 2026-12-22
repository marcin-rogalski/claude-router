import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { deleteFile, findFileText, saveFileAtomically } from "./file-store.mjs";

const getMode = (path) => statSync(path).mode & 0o777;

function withUmask(umask, body) {
	const previous = process.umask(umask);
	try {
		return body();
	} finally {
		process.umask(previous);
	}
}

test("a file saved with a mode has that mode even when the umask would have allowed more", () => {
	const path = join(mkdtempSync(join(tmpdir(), "file-store-")), "routes.json");
	withUmask(0o000, () => saveFileAtomically(path, "{}", { mode: 0o600 }));
	assert.equal(getMode(path), 0o600);
});

test("the temporary file never shows the text under looser rights while a large text is being written", async () => {
	const folder = mkdtempSync(join(tmpdir(), "file-store-"));
	const modulePath = fileURLToPath(new URL("./file-store.mjs", import.meta.url));
	const script = `import { saveFileAtomically } from ${JSON.stringify(modulePath)}; process.umask(0); saveFileAtomically(process.argv[1], "x".repeat(96e6), { mode: 0o600 });`;
	const child = spawn(process.execPath, ["--input-type=module", "-e", script, join(folder, "routes.json")], { stdio: "ignore" });
	const isDone = new Promise((resolve) => child.on("exit", resolve));
	let hasExited = false;
	isDone.then(() => (hasExited = true));
	const seenModes = new Set();
	while (!hasExited) {
		for (const name of readdirSync(folder).filter((entry) => entry.endsWith(".tmp"))) {
			try {
				seenModes.add(getMode(join(folder, name)));
			} catch {}
		}
		await new Promise((resolve) => setImmediate(resolve));
	}
	assert.deepEqual([...seenModes], [0o600]);
});

test("a leftover temporary file with looser rights does not leak the new text", () => {
	const folder = mkdtempSync(join(tmpdir(), "file-store-"));
	const path = join(folder, "routes.json");
	const leftoverPath = `${path}.${process.pid}.tmp`;
	writeFileSync(leftoverPath, "old");
	chmodSync(leftoverPath, 0o644);
	saveFileAtomically(path, "{}", { mode: 0o600 });
	assert.equal(getMode(path), 0o600);
});

test("a rewrite without a mode keeps the mode of the file it replaces", () => {
	const path = join(mkdtempSync(join(tmpdir(), "file-store-")), "settings.json");
	writeFileSync(path, "{}");
	chmodSync(path, 0o600);
	withUmask(0o022, () => saveFileAtomically(path, '{"a":1}'));
	assert.deepEqual([getMode(path), readFileSync(path, "utf8")], [0o600, '{"a":1}']);
});

test("deleting a file that is not there is no error", () => {
	const path = join(mkdtempSync(join(tmpdir(), "file-store-")), "gone");
	writeFileSync(path, "x");
	deleteFile(path);
	deleteFile(path);
	assert.equal(findFileText(path), undefined);
});
