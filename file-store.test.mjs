import assert from "node:assert/strict";
import fs, { chmodSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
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

test("a save through a link changes the file it points at and keeps the link", () => {
	const folder = mkdtempSync(join(tmpdir(), "file-store-"));
	mkdirSync(join(folder, "dotfiles"));
	const targetPath = join(folder, "dotfiles", "settings.json");
	writeFileSync(targetPath, "old", { mode: 0o600 });
	symlinkSync(join("dotfiles", "settings.json"), join(folder, "settings.json"));
	saveFileAtomically(join(folder, "settings.json"), "new");
	assert.equal(lstatSync(join(folder, "settings.json")).isSymbolicLink(), true);
	assert.deepEqual([readFileSync(targetPath, "utf8"), getMode(targetPath)], ["new", 0o600]);
	assert.deepEqual(readdirSync(folder).concat(readdirSync(join(folder, "dotfiles"))).sort(), ["dotfiles", "settings.json", "settings.json"]);
});

test("the temporary file never shows the text under looser rights, whichever step of the save is running", (t) => {
	const folder = mkdtempSync(join(tmpdir(), "file-store-"));
	const seenModes = [];
	const recordTemporaryModes = () => {
		for (const name of readdirSync(folder)) if (name.endsWith(".tmp")) seenModes.push(getMode(join(folder, name)));
	};
	for (const name of ["writeFileSync", "renameSync"]) {
		const runStep = fs[name];
		t.mock.method(fs, name, (...stepArguments) => {
			recordTemporaryModes();
			runStep(...stepArguments);
			recordTemporaryModes();
		});
	}
	syncBuiltinESMExports();
	try {
		withUmask(0o000, () => saveFileAtomically(join(folder, "routes.json"), "{}", { mode: 0o600 }));
	} finally {
		t.mock.restoreAll();
		syncBuiltinESMExports();
	}
	assert.deepEqual(seenModes, [0o600, 0o600]);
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
