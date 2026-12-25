import { writeFile } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { createFileReader } from "./bounded-file.mjs";
import { MediaError } from "./media-error.mjs";
import { findImageFormat, getImageSize } from "./image-files.mjs";
import { maxPhotoCount } from "./photo-limits.mjs";
import { runInTemporaryDir } from "./saved-files.mjs";

/** @typedef {{ path: string, bytes: Buffer }} Photo An image given to a model to edit. */

const maxPhotoBytes = 25 * 1024 ** 2;
export const maxTotalPhotoBytes = 100 * 1024 ** 2;
/** Together with the time the panel waits for the owner, this stays below the 60 s Orca gives a request. */
export const photoReadTimeoutMs = 20 * 1000;
const orientationTag = 0x0112;
const firstSidewaysOrientation = 5;
const lastSidewaysOrientation = 8;

const toMegabytes = (byteCount) => byteCount / 1024 ** 2;

export function assertPhotoPathsAreValid(paths) {
	if (!Array.isArray(paths) || paths.length === 0 || !paths.every((path) => typeof path === "string" && isAbsolute(path))) {
		throw new Error(`image_paths must be a list of 1 to ${maxPhotoCount} absolute paths`);
	}
	assertPhotoCountIsAllowed(paths.length);
}

function assertPhotoCountIsAllowed(count) {
	if (count > maxPhotoCount) throw new MediaError("tooManyPhotos", { max: maxPhotoCount }, `at most ${maxPhotoCount} images can be edited at once`);
}

function assertPhotoIsValid({ path, bytes }) {
	const maxMegabytes = toMegabytes(maxPhotoBytes);
	if (bytes.length > maxPhotoBytes) throw new MediaError("photoTooLarge", { path, maxMegabytes }, `${path} is over ${maxMegabytes} MB`);
	if (!findImageFormat(bytes)) throw new MediaError("photoNotAnImage", { path }, `${path} is not a PNG, JPEG or WebP image, so it was not sent`);
}

/** @param {Photo[]} photos */
export function assertPhotosAreValid(photos) {
	assertPhotoCountIsAllowed(photos.length);
	for (const photo of photos) assertPhotoIsValid(photo);
	const maxMegabytes = toMegabytes(maxTotalPhotoBytes);
	const byteCount = photos.reduce((sum, { bytes }) => sum + bytes.length, 0);
	if (byteCount > maxTotalPhotoBytes) throw new MediaError("photosTooLarge", { maxMegabytes }, `the images together are over ${maxMegabytes} MB`);
}

/**
 * Reads the files and rejects unless each one is a real image within the limits. All of them together get `timeoutMs`.
 * @param {string[]} paths
 * @param {{ signal?: AbortSignal, canFollowLinks?: boolean, timeoutMs?: number }} [options]
 * @returns {Promise<Photo[]>}
 */
export async function readPhotos(paths, { signal, canFollowLinks = true, timeoutMs = photoReadTimeoutMs } = {}) {
	assertPhotoCountIsAllowed(paths.length);
	const readFile = createFileReader({ signal, timeoutMs });
	const photos = [];
	for (const path of paths) {
		photos.push({ path, bytes: await readFile(path, { maxBytes: maxPhotoBytes, canFollowLinks }) });
		assertPhotosAreValid(photos);
	}
	return photos;
}

function findOrientation(tiff) {
	const isLittleEndian = tiff.toString("latin1", 0, 2) === "II";
	const readShort = (offset) => (isLittleEndian ? tiff.readUInt16LE(offset) : tiff.readUInt16BE(offset));
	const directoryOffset = isLittleEndian ? tiff.readUInt32LE(4) : tiff.readUInt32BE(4);
	const entryCount = readShort(directoryOffset);
	for (let index = 0; index < entryCount; index += 1) {
		const entryOffset = directoryOffset + 2 + index * 12;
		if (readShort(entryOffset) === orientationTag) return readShort(entryOffset + 8);
	}
	return undefined;
}

const exifMarker = "Exif\0\0";
const hasExifMarkerAt = (bytes, offset) => bytes.toString("latin1", offset, offset + exifMarker.length) === exifMarker;

function findJpegTiff(bytes) {
	for (let offset = 2; bytes[offset] === 0xff && bytes[offset + 1] !== 0xda; offset += 2 + bytes.readUInt16BE(offset + 2)) {
		if (bytes[offset + 1] === 0xe1 && hasExifMarkerAt(bytes, offset + 4)) return bytes.subarray(offset + 10, offset + 2 + bytes.readUInt16BE(offset + 2));
	}
	return undefined;
}

function findPngTiff(bytes) {
	for (let offset = 8; offset < bytes.length; offset += 12 + bytes.readUInt32BE(offset)) {
		if (bytes.toString("latin1", offset + 4, offset + 8) === "eXIf") return bytes.subarray(offset + 8, offset + 8 + bytes.readUInt32BE(offset));
	}
	return undefined;
}

function findWebpTiff(bytes) {
	for (let offset = 12; offset < bytes.length; ) {
		const length = bytes.readUInt32LE(offset + 4);
		const contentOffset = offset + 8;
		if (bytes.toString("latin1", offset, offset + 4) === "EXIF") {
			return bytes.subarray(contentOffset + (hasExifMarkerAt(bytes, contentOffset) ? exifMarker.length : 0), contentOffset + length);
		}
		offset = contentOffset + length + (length % 2);
	}
	return undefined;
}

const tiffFinders = { jpeg: findJpegTiff, png: findPngTiff, webp: findWebpTiff };

/** Whether a file holds the picture lying on its side, with a note to turn it when it is shown. */
export function isSavedSideways(bytes) {
	try {
		const tiff = tiffFinders[findImageFormat(bytes)]?.(bytes);
		const orientation = tiff && findOrientation(tiff);
		return orientation >= firstSidewaysOrientation && orientation <= lastSidewaysOrientation;
	} catch (error) {
		if (!(error instanceof RangeError)) throw error;
		return false;
	}
}

/**
 * Runs a macOS tool on what was read, not on what the path leads to now.
 * @template Result
 * @param {Photo} photo
 * @param {(copyPath: string) => Promise<Result>} run
 * @returns {Promise<Result>}
 */
export async function runWithPhotoCopy({ path, bytes }, run) {
	try {
		return await runInTemporaryDir(async (temporaryDir) => {
			const copyPath = join(temporaryDir, `photo.${findImageFormat(bytes)}`);
			await writeFile(copyPath, bytes);
			return run(copyPath);
		});
	} catch (error) {
		if (error instanceof MediaError) throw error;
		throw new MediaError("photoDamaged", { path }, `${path} cannot be opened as an image, so it may be damaged: ${error.message}`);
	}
}

/**
 * The size of the picture as it is shown, not as a camera saved it.
 * @param {Photo} photo
 * @returns {Promise<{ widthPx: number, heightPx: number }>}
 */
export async function getPhotoSize(photo) {
	const [widthPx, heightPx] = (await runWithPhotoCopy(photo, getImageSize)).split("x").map(Number);
	return isSavedSideways(photo.bytes) ? { widthPx: heightPx, heightPx: widthPx } : { widthPx, heightPx };
}
