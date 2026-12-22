import { chmodSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

export function findFileText(path) {
	try {
		return readFileSync(path, "utf8");
	} catch (error) {
		if (error.code === "ENOENT") return undefined;
		throw error;
	}
}

export function saveFileAtomically(path, text, { mode } = {}) {
	mkdirSync(dirname(path), { recursive: true });
	const temporaryPath = `${path}.${process.pid}.tmp`;
	writeFileSync(temporaryPath, text);
	// The mode is set before the rename, so the file never shows its content under looser rights.
	if (mode !== undefined) chmodSync(temporaryPath, mode);
	// A hook starts a new Node process per tool call; a rename never lets one read half a file.
	renameSync(temporaryPath, path);
}
