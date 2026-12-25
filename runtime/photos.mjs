import { constants } from "node:fs";
import { open, writeFile } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { ImageError } from "./image-error.mjs";
import { findImageFormat, getImageSize, runInTemporaryDir } from "./image-files.mjs";
import { maxPhotoCount } from "./photo-limits.mjs";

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
	if (count > maxPhotoCount) throw new ImageError("tooManyPhotos", { max: maxPhotoCount }, `at most ${maxPhotoCount} images can be edited at once`);
}

function assertPhotoIsValid({ path, bytes }) {
	const maxMegabytes = toMegabytes(maxPhotoBytes);
	if (bytes.length > maxPhotoBytes) throw new ImageError("photoTooLarge", { path, maxMegabytes }, `${path} is over ${maxMegabytes} MB`);
	if (!findImageFormat(bytes)) throw new ImageError("photoNotAnImage", { path }, `${path} is not a PNG, JPEG or WebP image, so it was not sent`);
}

/** @param {Photo[]} photos */
export function assertPhotosAreValid(photos) {
	assertPhotoCountIsAllowed(photos.length);
	for (const photo of photos) assertPhotoIsValid(photo);
	const maxMegabytes = toMegabytes(maxTotalPhotoBytes);
	const byteCount = photos.reduce((sum, { bytes }) => sum + bytes.length, 0);
	if (byteCount > maxTotalPhotoBytes) throw new ImageError("photosTooLarge", { maxMegabytes }, `the images together are over ${maxMegabytes} MB`);
}

async function readPhoto(path, { canFollowLinks }) {
	let file;
	try {
		// Every check reads this open file, so replacing it meanwhile changes nothing. Without O_NONBLOCK a named pipe would never open.
		file = await open(path, constants.O_RDONLY | constants.O_NONBLOCK | (canFollowLinks ? 0 : constants.O_NOFOLLOW));
		if (!(await file.stat()).isFile()) throw new ImageError("photoNotAnImage", { path }, `${path} is not a file`);
		const chunks = [];
		for await (const chunk of file.createReadStream({ end: maxPhotoBytes, autoClose: false })) chunks.push(chunk);
		return { path, bytes: Buffer.concat(chunks) };
	} catch (error) {
		if (error instanceof ImageError) throw error;
		if (error.code === "ENOENT") throw new ImageError("photoGone", { path }, `there is no file ${path}`);
		if (error.code === "ELOOP") throw new ImageError("photoIsLink", { path }, `${path} is a link to another file now`);
		const reason = error.code ?? error.message;
		throw new ImageError("photoNotReadable", { path, reason }, `cannot read ${path} (${reason})`);
	} finally {
		await file?.close();
	}
}

/**
 * Reads the files and rejects unless each one is a real image within the limits. All of them together get `timeoutMs`:
 * a file on a disk that is gone, or one iCloud has to fetch, may never open.
 * @param {string[]} paths
 * @param {{ signal?: AbortSignal, canFollowLinks?: boolean, timeoutMs?: number }} [options]
 * @returns {Promise<Photo[]>}
 */
export async function readPhotos(paths, { signal, canFollowLinks = true, timeoutMs = photoReadTimeoutMs } = {}) {
	assertPhotoCountIsAllowed(paths.length);
	signal?.throwIfAborted();
	const timeoutSignal = AbortSignal.timeout(timeoutMs);
	const givingUp = AbortSignal.any([timeoutSignal, ...(signal ? [signal] : [])]);
	const givenUp = new Promise((_resolve, reject) => givingUp.addEventListener("abort", () => reject(givingUp.reason), { once: true }));
	// The time limit also runs out after everything was read.
	givenUp.catch(() => {});
	const photos = [];
	for (const path of paths) {
		try {
			photos.push(await Promise.race([readPhoto(path, { canFollowLinks }), givenUp]));
		} catch (error) {
			if (error !== timeoutSignal.reason) throw error;
			const seconds = timeoutMs / 1000;
			throw new ImageError("photoTooSlow", { path, seconds }, `${path} could not be read in ${seconds} s, so nothing was sent`);
		}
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
		throw new ImageError("photoDamaged", { path }, `${path} cannot be opened as an image, so it may be damaged: ${error.message}`);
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
