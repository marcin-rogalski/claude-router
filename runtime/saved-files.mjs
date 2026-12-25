import { constants } from "node:fs";
import { access, lstat, mkdir, mkdtemp, open, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, extname, isAbsolute, join, normalize, parse } from "node:path";
import { runDiskStep } from "./disk-step.mjs";
import { MediaError } from "./media-error.mjs";

const maxSlugLength = 48;
// The macOS tools that work on the files have 70 s together.
const temporaryDirTimeoutMs = 90 * 1000;

/** Small letters without marks, so "Żółć" and "zolc" are the same text. */
export const toPlainLetters = (text) => text.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().replaceAll("ł", "l");

function toSlug(text, fallbackName) {
	const words = toPlainLetters(text).replace(/[^\p{L}\p{N}]+/gu, "-");
	return [...words].slice(0, maxSlugLength).join("").replace(/^-+|-+$/g, "") || fallbackName;
}

const padTwo = (value) => String(value).padStart(2, "0");

function createTimestamp(at) {
	const date = [at.getFullYear(), at.getMonth() + 1, at.getDate()].map(padTwo).join("-");
	return `${date}-${[at.getHours(), at.getMinutes(), at.getSeconds()].map(padTwo).join("")}`;
}

async function prepareFolder(folder, options) {
	const createFolder = async () => {
		await mkdir(folder, { recursive: true });
		await access(folder, constants.W_OK);
	};
	try {
		await runDiskStep(folder, createFolder, options);
	} catch (error) {
		if (error instanceof MediaError || options.signal?.aborted) throw error;
		const reason = error.code ?? error.message;
		throw new MediaError("folderNotWritable", { folder, reason }, `cannot write to ${folder}: ${reason}`);
	}
}

async function hasAnyEntry(path, options) {
	try {
		await runDiskStep(path, () => lstat(path), options);
		return true;
	} catch (error) {
		if (error.code === "ENOENT") return false;
		throw error;
	}
}

export const hasExtension = (path, extensions) => extensions.includes(extname(path).toLowerCase());

export function assertPathHasExtension(path, extensions) {
	if (!hasExtension(path, extensions)) throw new Error(`output_path must end in ${extensions.join(", ")}: ${path}`);
}

/** Checks a path the agent chose before the long wait, so a path that cannot be written costs no work of a model. */
export async function prepareChosenPath(outputPath, extensions, { signal } = {}) {
	if (!isAbsolute(outputPath)) throw new Error(`output_path must be absolute: ${outputPath}`);
	const path = normalize(outputPath);
	assertPathHasExtension(path, extensions);
	await prepareFolder(dirname(path), { signal, isOutside: true });
	if (await hasAnyEntry(path, { signal, isOutside: true })) throw new Error(`${path} already exists, and an existing file is never overwritten: choose another path`);
	return path;
}

/** A path in `folder` named by the time and the first words of `text`. */
export async function prepareDefaultPath({ folder, text, fallbackName, extension, at, signal }) {
	await prepareFolder(folder, { signal });
	return join(folder, `${createTimestamp(at)}-${toSlug(text, fallbackName)}${extension}`);
}

/** Leaves either a whole new file or none, also when the step was given up long before the disk answers. */
async function writeNewFile(path, bytes, stepSignal) {
	const file = await open(path, "wx");
	let isWhole = false;
	try {
		await file.writeFile(bytes, { signal: stepSignal });
		isWhole = true;
	} finally {
		await file.close();
		if (!isWhole || stepSignal.aborted) await rm(path, { force: true });
	}
}

/**
 * Saves under `path`, or under the next free numbered name when a file took that path meanwhile. Returns the path used.
 * @param {string} path
 * @param {Uint8Array | string} bytes
 * @param {{ signal?: AbortSignal, isOutside?: boolean }} [options] The same as for `runDiskStep`.
 */
export async function saveNewFile(path, bytes, options = {}) {
	const { dir, name, ext } = parse(path);
	for (let number = 1; ; number += 1) {
		const candidatePath = number === 1 ? path : join(dir, `${name}-${number}${ext}`);
		try {
			await runDiskStep(candidatePath, (stepSignal) => writeNewFile(candidatePath, bytes, stepSignal), options);
			return candidatePath;
		} catch (error) {
			if (error.code === "EEXIST") continue;
			if (error instanceof MediaError || options.signal?.aborted) throw error;
			const reason = error.code ?? error.message;
			throw new MediaError("fileNotSaved", { path: candidatePath, reason }, `cannot save ${candidatePath}: ${reason}`);
		}
	}
}

/** The files directly in the folder with one of the extensions, the newest first. A folder that does not exist yet holds none. */
export async function listSavedFiles(folder, extensions) {
	let entries;
	try {
		entries = await readdir(folder, { withFileTypes: true });
	} catch (error) {
		if (error.code === "ENOENT") return [];
		throw error;
	}
	const paths = entries.filter((entry) => entry.isFile() && !entry.name.startsWith(".") && hasExtension(entry.name, extensions)).map((entry) => join(folder, entry.name));
	const files = await Promise.all(paths.map(findSavedFile));
	return files.filter((file) => file !== undefined).sort((left, right) => right.savedAtMs - left.savedAtMs || (left.path < right.path ? 1 : -1));
}

/** A link is not a file of the folder: what it points at may be anywhere. */
export async function findSavedFile(path) {
	try {
		const stats = await lstat(path);
		return stats.isFile() ? { path, savedAtMs: stats.mtimeMs, changedAtMs: stats.ctimeMs, byteCount: stats.size } : undefined;
	} catch (error) {
		if (error.code === "ENOENT") return undefined;
		throw error;
	}
}

export function runInTemporaryDir(run) {
	const runAndClean = async () => {
		const temporaryDir = await mkdtemp(join(tmpdir(), "claude-router-"));
		try {
			return await run(temporaryDir);
		} finally {
			await rm(temporaryDir, { recursive: true, force: true });
		}
	};
	return runDiskStep(tmpdir(), runAndClean, { timeoutMs: temporaryDirTimeoutMs });
}
