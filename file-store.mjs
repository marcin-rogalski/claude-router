import { mkdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

export function findFileText(path) {
	try {
		return readFileSync(path, "utf8");
	} catch (error) {
		if (error.code === "ENOENT") return undefined;
		throw error;
	}
}

export function deleteFile(path) {
	rmSync(path, { force: true });
}

function findFileMode(path) {
	try {
		return statSync(path).mode & 0o777;
	} catch (error) {
		if (error.code === "ENOENT") return undefined;
		throw error;
	}
}

// A rename over a link would replace the link and leave its target with the old text.
function getLinkTarget(path) {
	try {
		return realpathSync(path);
	} catch (error) {
		if (error.code === "ENOENT") return path;
		throw error;
	}
}

// Without a mode, a rewrite keeps the mode of the file it replaces.
export function saveFileAtomically(path, text, { mode = findFileMode(path) } = {}) {
	mkdirSync(dirname(path), { recursive: true });
	const targetPath = getLinkTarget(path);
	const temporaryPath = `${targetPath}.${process.pid}.tmp`;
	// A leftover temporary file would keep its old mode; a new one is created with the mode, so it never holds the text under looser rights.
	deleteFile(temporaryPath);
	writeFileSync(temporaryPath, text, { mode });
	// A hook starts a new Node process per tool call; a rename never lets one read half a file.
	renameSync(temporaryPath, targetPath);
}
