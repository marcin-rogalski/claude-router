import { execFile } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import { extname, join } from "node:path";
import { promisify } from "node:util";
import { calculateEnlargement, parseImageSize } from "./image-size.mjs";
import { assertPathHasExtension, hasExtension, runInTemporaryDir } from "./saved-files.mjs";

const runFile = promisify(execFile);
const imageFormatsByExtension = { ".png": "png", ".jpg": "jpeg", ".jpeg": "jpeg", ".webp": "webp" };
export const imageExtensions = Object.keys(imageFormatsByExtension);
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

export const isImagePath = (path) => hasExtension(path, imageExtensions);

export function getImageFormatFromPath(path) {
	assertPathHasExtension(path, imageExtensions);
	return imageFormatsByExtension[extname(path).toLowerCase()];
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
