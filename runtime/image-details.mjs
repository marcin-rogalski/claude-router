import { execFile } from "node:child_process";
import { isAbsolute } from "node:path";
import { promisify } from "node:util";
import { isImageSize } from "./image-size.mjs";
import { maxPhotoCount } from "./photo-limits.mjs";

const runFile = promisify(execFile);
// Kept on the file itself, so the details follow it through a rename, into the Trash and back.
const attributeName = "dev.claude-router.image";
const maxPromptLength = 10_000;
const maxFilesPerCall = 200;
const callTimeoutMs = 10 * 1000;
const maxOutputBytes = 64 * 1024 * 1024;

const isText = (value) => typeof value === "string" && value !== "";
const isPathList = (value) => Array.isArray(value) && value.length > 0 && value.length <= maxPhotoCount && value.every((path) => typeof path === "string" && isAbsolute(path));
const isCount = (value) => Number.isInteger(value) && value >= 0;

function parseImageDetails(encoded) {
	let parsed;
	try {
		parsed = JSON.parse(Buffer.from(encoded, "base64").toString("utf8"));
	} catch {
		return undefined;
	}
	if (!isText(parsed?.prompt) || !isText(parsed.providerId) || !isText(parsed.model) || !isImageSize(parsed.size)) return undefined;
	const { prompt, providerId, model, size, drawnSize, seed, steps, seconds, photoPaths } = parsed;
	return {
		prompt,
		providerId,
		model,
		size,
		...(isImageSize(drawnSize) && { drawnSize }),
		...(isCount(seed) && { seed }),
		...(isCount(steps) && { steps }),
		...(isCount(seconds) && { seconds }),
		...(isPathList(photoPaths) && { photoPaths }),
	};
}

/** Writes how an image was made onto its file. */
export async function saveImageDetails(path, details) {
	const text = JSON.stringify({ ...details, prompt: details.prompt.slice(0, maxPromptLength) });
	await runFile("/usr/bin/xattr", ["-w", attributeName, Buffer.from(text).toString("base64"), path], { timeout: callTimeoutMs });
}

async function readAttributes(paths) {
	const options = { timeout: callTimeoutMs, maxBuffer: maxOutputBytes };
	try {
		return (await runFile("/usr/bin/xattr", ["-pv", attributeName, ...paths], options)).stdout;
	} catch (error) {
		// It fails when one file has no details, and still prints those of the others.
		return error.stdout ?? "";
	}
}

/** The details by path. An image made elsewhere, or before details were kept, has none. */
export async function listImageDetails(paths) {
	const detailsByPath = new Map();
	for (let start = 0; start < paths.length; start += maxFilesPerCall) {
		const batch = new Set(paths.slice(start, start + maxFilesPerCall));
		for (const line of (await readAttributes([...batch])).split("\n")) {
			const separatorIndex = line.lastIndexOf(": ");
			const path = line.slice(0, separatorIndex);
			const details = batch.has(path) ? parseImageDetails(line.slice(separatorIndex + 2)) : undefined;
			if (details) detailsByPath.set(path, details);
		}
	}
	return detailsByPath;
}
