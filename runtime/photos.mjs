import { constants } from "node:fs";
import { open, writeFile } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { ImageError } from "./image-error.mjs";
import { findImageFormat, getImageSize, runInTemporaryDir } from "./image-files.mjs";
import { maxPhotoCount } from "./photo-limits.mjs";

/** @typedef {{ path: string, bytes: Buffer }} Photo An image given to a model to edit. */

const maxPhotoBytes = 25 * 1024 ** 2;
export const maxTotalPhotoBytes = 100 * 1024 ** 2;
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

async function readPhoto(path) {
	let file;
	try {
		// Links are followed here, and every check reads this open file. Without O_NONBLOCK a named pipe would never open.
		file = await open(path, constants.O_RDONLY | constants.O_NONBLOCK);
		if (!(await file.stat()).isFile()) throw new ImageError("photoNotAnImage", { path }, `${path} is not a file`);
		const chunks = [];
		for await (const chunk of file.createReadStream({ end: maxPhotoBytes, autoClose: false })) chunks.push(chunk);
		return { path, bytes: Buffer.concat(chunks) };
	} catch (error) {
		if (error instanceof ImageError) throw error;
		if (error.code === "ENOENT") throw new ImageError("photoGone", { path }, `there is no file ${path}`);
		const reason = error.code ?? error.message;
		throw new ImageError("photoNotReadable", { path, reason }, `cannot read ${path} (${reason})`);
	} finally {
		await file?.close();
	}
}

/**
 * Reads the files and rejects unless each one is a real image within the limits.
 * @param {string[]} paths
 * @returns {Promise<Photo[]>}
 */
export async function readPhotos(paths) {
	assertPhotoCountIsAllowed(paths.length);
	const photos = [];
	for (const path of paths) {
		photos.push(await readPhoto(path));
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

/** Whether a JPEG holds the picture lying on its side, with a note to turn it when it is shown. */
export function isSavedSideways(bytes) {
	if (findImageFormat(bytes) !== "jpeg") return false;
	try {
		for (let offset = 2; bytes[offset] === 0xff && bytes[offset + 1] !== 0xda; offset += 2 + bytes.readUInt16BE(offset + 2)) {
			if (bytes[offset + 1] !== 0xe1 || bytes.toString("latin1", offset + 4, offset + 10) !== "Exif\0\0") continue;
			const orientation = findOrientation(bytes.subarray(offset + 10, offset + 2 + bytes.readUInt16BE(offset + 2)));
			return orientation >= firstSidewaysOrientation && orientation <= lastSidewaysOrientation;
		}
	} catch (error) {
		if (!(error instanceof RangeError)) throw error;
	}
	return false;
}

/**
 * The size of the picture as it is shown, not as a camera saved it.
 * @param {Photo} photo
 * @returns {Promise<{ widthPx: number, heightPx: number }>}
 */
export async function getPhotoSize({ path, bytes }) {
	let size;
	try {
		size = await runInTemporaryDir(async (temporaryDir) => {
			const copyPath = join(temporaryDir, `photo.${findImageFormat(bytes)}`);
			await writeFile(copyPath, bytes);
			return getImageSize(copyPath);
		});
	} catch (error) {
		throw new ImageError("photoNotReadable", { path, reason: "sips" }, `cannot read the size of ${path}: ${error.message}`);
	}
	const [widthPx, heightPx] = size.split("x").map(Number);
	return isSavedSideways(bytes) ? { widthPx: heightPx, heightPx: widthPx } : { widthPx, heightPx };
}
