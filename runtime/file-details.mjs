import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { runDiskStep } from "./disk-step.mjs";

const runFile = promisify(execFile);
const maxFilesPerCall = 200;
const callTimeoutMs = 10 * 1000;
const maxOutputBytes = 64 * 1024 * 1024;

/** Keeps `details` on the file itself, so they follow it through a rename, into the Trash and back. */
export async function saveFileDetails(path, attributeName, details) {
	const encoded = Buffer.from(JSON.stringify(details)).toString("base64");
	// The time limit of the call only asks the tool to end, and one that waits for a disk cannot.
	await runDiskStep(path, () => runFile("/usr/bin/xattr", ["-w", attributeName, encoded, path], { timeout: callTimeoutMs }));
}

/** For a file whose work took minutes: without its details it is still worth keeping. */
export async function recordFileDetails(path, attributeName, details) {
	try {
		await saveFileDetails(path, attributeName, details);
	} catch (error) {
		console.error(`cannot save the details of ${path}: ${error.message}`);
	}
}

async function readAttributes(paths, attributeName) {
	const options = { timeout: callTimeoutMs, maxBuffer: maxOutputBytes };
	try {
		return (await runFile("/usr/bin/xattr", ["-pv", attributeName, ...paths], options)).stdout;
	} catch (error) {
		// It fails when one file has no details, and still prints those of the others.
		return error.stdout ?? "";
	}
}

function findDetails(encoded, findValidDetails) {
	try {
		return findValidDetails(JSON.parse(Buffer.from(encoded, "base64").toString("utf8")) ?? {});
	} catch {
		return undefined;
	}
}

/** The details by path. A file without them, or with ones `findValidDetails` does not accept, is left out. */
export async function listFileDetails(paths, attributeName, findValidDetails) {
	const detailsByPath = new Map();
	for (let start = 0; start < paths.length; start += maxFilesPerCall) {
		const batch = new Set(paths.slice(start, start + maxFilesPerCall));
		for (const line of (await readAttributes([...batch], attributeName)).split("\n")) {
			const separatorIndex = line.lastIndexOf(": ");
			const path = line.slice(0, separatorIndex);
			const details = batch.has(path) ? findDetails(line.slice(separatorIndex + 2), findValidDetails) : undefined;
			if (details) detailsByPath.set(path, details);
		}
	}
	return detailsByPath;
}
