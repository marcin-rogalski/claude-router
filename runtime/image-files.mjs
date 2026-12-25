import { execFile } from "node:child_process";
import { constants } from "node:fs";
import { access, lstat, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, extname, isAbsolute, join, normalize, parse } from "node:path";
import { promisify } from "node:util";
import { ImageError } from "./image-error.mjs";
import { calculateEnlargement, parseImageSize } from "./image-size.mjs";

const runFile = promisify(execFile);
const imageFormatsByExtension = { ".png": "png", ".jpg": "jpeg", ".jpeg": "jpeg", ".webp": "webp" };
const maxSlugLength = 48;
const agentPreviewSidePx = 512;
const previewQualityPercent = 70;
const previewTimeoutMs = 10 * 1000;
const fittedJpegQualityPercent = 92;
const fitTimeoutMs = 60 * 1000;

/**
 * Reads the format from how the bytes start. Undefined for a format the router does not save.
 * @returns {"png" | "jpeg" | "webp" | undefined}
 */
export function findImageFormat(bytes) {
	const hasTextAt = (start, text) => bytes.subarray(start, start + text.length).toString("latin1") === text;
	if (hasTextAt(0, "\x89PNG\r\n\x1a\n")) return "png";
	if (hasTextAt(0, "\xff\xd8\xff")) return "jpeg";
	return hasTextAt(0, "RIFF") && hasTextAt(8, "WEBP") ? "webp" : undefined;
}

export function getImagesDir(homeDir) {
	return join(homeDir, "Pictures", "claude-router");
}

export function isImagePath(path) {
	return Object.hasOwn(imageFormatsByExtension, extname(path).toLowerCase());
}

export function getImageFormatFromPath(path) {
	const format = imageFormatsByExtension[extname(path).toLowerCase()];
	if (!format) throw new Error(`output_path must end in ${Object.keys(imageFormatsByExtension).join(", ")}: ${path}`);
	return format;
}

function toSlug(prompt) {
	const words = prompt.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "-");
	return [...words].slice(0, maxSlugLength).join("").replace(/^-+|-+$/g, "") || "image";
}

const padTwo = (value) => String(value).padStart(2, "0");

function createTimestamp(at) {
	const date = [at.getFullYear(), at.getMonth() + 1, at.getDate()].map(padTwo).join("-");
	return `${date}-${[at.getHours(), at.getMinutes(), at.getSeconds()].map(padTwo).join("")}`;
}

async function prepareFolder(folder) {
	try {
		await mkdir(folder, { recursive: true });
		await access(folder, constants.W_OK);
	} catch (error) {
		const reason = error.code ?? error.message;
		throw new ImageError("folderNotWritable", { folder, reason }, `cannot write to ${folder}: ${reason}`);
	}
}

async function hasAnyEntry(path) {
	try {
		await lstat(path);
		return true;
	} catch (error) {
		if (error.code === "ENOENT") return false;
		throw error;
	}
}

/** Checks a path the agent chose before the long wait, so a path that cannot be written costs no image. */
export async function prepareChosenPath(outputPath) {
	if (!isAbsolute(outputPath)) throw new Error(`output_path must be absolute: ${outputPath}`);
	const path = normalize(outputPath);
	getImageFormatFromPath(path);
	await prepareFolder(dirname(path));
	if (await hasAnyEntry(path)) throw new Error(`${path} already exists, and an existing file is never overwritten: choose another path`);
	return path;
}

export async function prepareDefaultPath({ homeDir, prompt, at }) {
	const imagesDir = getImagesDir(homeDir);
	await prepareFolder(imagesDir);
	return join(imagesDir, `${createTimestamp(at)}-${toSlug(prompt)}.png`);
}

/** Saves under `path`, or under the next free numbered name when a file took that path meanwhile. Returns the path used. */
export async function saveNewImage(path, bytes) {
	const { dir, name, ext } = parse(path);
	for (let number = 1; ; number += 1) {
		const candidatePath = number === 1 ? path : join(dir, `${name}-${number}${ext}`);
		try {
			await writeFile(candidatePath, bytes, { flag: "wx" });
			return candidatePath;
		} catch (error) {
			if (error.code === "EEXIST") continue;
			const reason = error.code ?? error.message;
			throw new ImageError("imageNotSaved", { path: candidatePath, reason }, `cannot save ${candidatePath}: ${reason}`);
		}
	}
}

/** The images in the folder, the newest first. A folder that does not exist yet holds none. */
export async function listImageFiles(folder) {
	let entries;
	try {
		entries = await readdir(folder, { withFileTypes: true });
	} catch (error) {
		if (error.code === "ENOENT") return [];
		throw error;
	}
	const paths = entries.filter((entry) => entry.isFile() && !entry.name.startsWith(".") && isImagePath(entry.name)).map((entry) => join(folder, entry.name));
	const files = await Promise.all(paths.map(findImageFile));
	return files.filter((file) => file !== undefined).sort((left, right) => right.savedAtMs - left.savedAtMs || (left.path < right.path ? 1 : -1));
}

/** A link is not an image of the folder: what it points at may be anywhere. */
export async function findImageFile(path) {
	try {
		const stats = await lstat(path);
		return stats.isFile() ? { path, savedAtMs: stats.mtimeMs, changedAtMs: stats.ctimeMs } : undefined;
	} catch (error) {
		if (error.code === "ENOENT") return undefined;
		throw error;
	}
}

export async function runInTemporaryDir(run) {
	const temporaryDir = await mkdtemp(join(tmpdir(), "claude-router-"));
	try {
		return await run(temporaryDir);
	} finally {
		await rm(temporaryDir, { recursive: true, force: true });
	}
}

/** The size of an image as `1920x1080`, read with the macOS tool sips. */
export async function getImageSize(imagePath) {
	const { stdout } = await runFile("/usr/bin/sips", ["-g", "pixelWidth", "-g", "pixelHeight", imagePath], { timeout: previewTimeoutMs });
	const [widthPx, heightPx] = ["pixelWidth", "pixelHeight"].map((name) => stdout.match(new RegExp(`${name}: (\\d+)`))?.[1]);
	if (!widthPx || !heightPx) throw new Error(`sips gave no size for ${imagePath}`);
	return `${widthPx}x${heightPx}`;
}

/** Cuts the image around its centre to exactly `size`, enlarging or shrinking it first when it has to cover it. */
export function fitImage(bytes, { format, size }) {
	return runInTemporaryDir(async (temporaryDir) => {
		const drawnPath = join(temporaryDir, `drawn.${format}`);
		await writeFile(drawnPath, bytes);
		const drawnSize = await getImageSize(drawnPath);
		if (drawnSize === size) return { bytes, drawnSize };
		// sips reads WebP and cannot write it.
		if (format === "webp") throw new Error("macOS cannot write WebP files");
		const drawn = parseImageSize(drawnSize);
		const wanted = parseImageSize(size);
		const enlargement = calculateEnlargement(drawnSize, size);
		const coveringSides = [drawn.heightPx, drawn.widthPx].map((sidePx) => String(Math.ceil(sidePx * enlargement - 1e-6)));
		const resizeArgs = enlargement === 1 ? [] : ["--resampleHeightWidth", ...coveringSides];
		const qualityArgs = format === "jpeg" ? ["-s", "formatOptions", String(fittedJpegQualityPercent)] : [];
		const fittedPath = join(temporaryDir, `fitted.${format}`);
		await runFile("/usr/bin/sips", [...resizeArgs, "--cropToHeightWidth", String(wanted.heightPx), String(wanted.widthPx), ...qualityArgs, drawnPath, "--out", fittedPath], { timeout: fitTimeoutMs });
		return { bytes: await readFile(fittedPath), drawnSize };
	});
}

/** A small JPEG of an image, made with the macOS tool sips. By default small enough for an agent's context. */
export function createPreview(imagePath, { sidePx = agentPreviewSidePx } = {}) {
	return runInTemporaryDir(async (temporaryDir) => {
		const previewPath = join(temporaryDir, "preview.jpg");
		const args = ["-Z", String(sidePx), "-s", "format", "jpeg", "-s", "formatOptions", String(previewQualityPercent), imagePath, "--out", previewPath];
		await runFile("/usr/bin/sips", args, { timeout: previewTimeoutMs });
		return { data: (await readFile(previewPath)).toString("base64"), mimeType: "image/jpeg" };
	});
}
