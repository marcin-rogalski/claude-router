import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import fsPromises from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { crc32 } from "node:zlib";
import { getPhotoSize, isSavedSideways, readPhotos } from "./photos.mjs";

const iconPath = fileURLToPath(new URL("../assets/icon.png", import.meta.url));

/** The note a camera leaves about how it was held. */
function createTiff(orientation, { isLittleEndian = false } = {}) {
	const tiff = Buffer.alloc(26);
	tiff.write(isLittleEndian ? "II" : "MM", "latin1");
	const writeShort = (value, offset) => (isLittleEndian ? tiff.writeUInt16LE(value, offset) : tiff.writeUInt16BE(value, offset));
	const writeLong = (value, offset) => (isLittleEndian ? tiff.writeUInt32LE(value, offset) : tiff.writeUInt32BE(value, offset));
	writeShort(42, 2);
	writeLong(8, 4);
	writeShort(1, 8);
	writeShort(0x0112, 10);
	writeShort(3, 12);
	writeLong(1, 14);
	writeShort(orientation, 18);
	return tiff;
}

/** The note as the first segment of a JPEG. */
function createExifSegment(orientation, options) {
	const tiff = createTiff(orientation, options);
	const content = Buffer.concat([Buffer.from("Exif\0\0", "latin1"), tiff]);
	const header = Buffer.from([0xff, 0xe1, 0, 0]);
	header.writeUInt16BE(content.length + 2, 2);
	return Buffer.concat([header, content]);
}

const startOfJpeg = Buffer.from([0xff, 0xd8]);
const startOfPicture = Buffer.from([0xff, 0xda, 0, 2]);
const createJpeg = (...segments) => Buffer.concat([startOfJpeg, ...segments, startOfPicture]);

const createPngChunk = (type, content) => {
	const header = Buffer.alloc(8);
	header.writeUInt32BE(content.length);
	header.write(type, 4, "latin1");
	const checksum = Buffer.alloc(4);
	checksum.writeUInt32BE(crc32(Buffer.concat([header.subarray(4), content])));
	return Buffer.concat([header, content, checksum]);
};

/** The icon with chunks added right after its header. */
const createPng = (...chunks) => {
	const icon = readFileSync(iconPath);
	return Buffer.concat([icon.subarray(0, 33), ...chunks, icon.subarray(33)]);
};

const createWebpChunk = (type, content) => {
	const header = Buffer.alloc(8);
	header.write(type, "latin1");
	header.writeUInt32LE(content.length, 4);
	return Buffer.concat([header, content, Buffer.alloc(content.length % 2)]);
};

/** A WebP of one colour. Lossless WebP stores it as its size and five codes of a single symbol. */
function createWebp({ widthPx, heightPx, exif }) {
	const bits = [];
	const push = (value, bitCount) => bits.push(...Array.from({ length: bitCount }, (_, index) => (value >> index) & 1));
	push(0x2f, 8);
	push(widthPx - 1, 14);
	push(heightPx - 1, 14);
	push(0, 1 + 3 + 3);
	for (let code = 0; code < 5; code += 1) push(1, 4);
	const picture = Buffer.alloc(Math.ceil(bits.length / 8));
	bits.forEach((bit, index) => (picture[index >> 3] |= bit << (index & 7)));
	const features = Buffer.alloc(10);
	features[0] = exif ? 0x08 : 0;
	features.writeUIntLE(widthPx - 1, 4, 3);
	features.writeUIntLE(heightPx - 1, 7, 3);
	const content = Buffer.concat([Buffer.from("WEBP"), createWebpChunk("VP8X", features), createWebpChunk("VP8L", picture), ...(exif ? [createWebpChunk("EXIF", exif)] : [])]);
	return createWebpChunk("RIFF", content);
}

test("the note is found in a PNG and in a WebP too", () => {
	const text = createPngChunk("tEXt", Buffer.from("a"));
	const size = { widthPx: 100, heightPx: 60 };
	for (const [orientation, isSideways] of [[1, false], [6, true]]) {
		const tiff = createTiff(orientation);
		assert.equal(isSavedSideways(createPng(text, createPngChunk("eXIf", tiff))), isSideways);
		assert.equal(isSavedSideways(createWebp({ ...size, exif: tiff })), isSideways);
		assert.equal(isSavedSideways(createWebp({ ...size, exif: Buffer.concat([Buffer.from("Exif\0\0", "latin1"), tiff]) })), isSideways);
	}
	for (const bytes of [createWebp(size), createWebp({ ...size, exif: createTiff(6) }).subarray(0, -20), createPng(createPngChunk("eXIf", Buffer.alloc(3)))]) assert.equal(isSavedSideways(bytes), false);
});

test("a photo from a camera held upright is recognised in either byte order", () => {
	const otherSegment = Buffer.from([0xff, 0xe0, 0, 4, 1, 2]);
	for (const isLittleEndian of [false, true]) {
		const answers = [1, 3, 5, 6, 8, 9].map((orientation) => isSavedSideways(createJpeg(otherSegment, createExifSegment(orientation, { isLittleEndian }))));
		assert.deepEqual(answers, [false, false, true, true, true, false]);
	}
});

test("a damaged or missing note counts as none", () => {
	const segment = createExifSegment(6);
	const farDirectory = Buffer.from(segment);
	farDirectory.writeUInt32BE(0xfffffff0, 14);
	for (const bytes of [createJpeg(), createJpeg(farDirectory), Buffer.concat([startOfJpeg, segment.subarray(0, 20)]), Buffer.concat([startOfJpeg, Buffer.from([0xff, 0xe1, 0xff])]), readFileSync(iconPath)]) {
		assert.equal(isSavedSideways(bytes), false);
	}
});

test("the size of a photo is the one it is shown with", { skip: process.platform !== "darwin" && "sizes are read with a macOS tool" }, async () => {
	const path = join(mkdtempSync(join(tmpdir(), "photos-")), "wide.jpg");
	execFileSync("/usr/bin/sips", ["-s", "format", "jpeg", "--cropToHeightWidth", "60", "100", iconPath, "--out", path]);
	const bytes = readFileSync(path);
	assert.deepEqual(await getPhotoSize({ path, bytes }), { widthPx: 100, heightPx: 60 });
	const turned = Buffer.concat([startOfJpeg, createExifSegment(6), bytes.subarray(2)]);
	assert.deepEqual(await getPhotoSize({ path, bytes: turned }), { widthPx: 60, heightPx: 100 });
	const webp = createWebp({ widthPx: 100, heightPx: 60 });
	assert.deepEqual(await getPhotoSize({ path, bytes: webp }), { widthPx: 100, heightPx: 60 });
	assert.deepEqual(await getPhotoSize({ path, bytes: createWebp({ widthPx: 100, heightPx: 60, exif: createTiff(6) }) }), { widthPx: 60, heightPx: 100 });
	await assert.rejects(getPhotoSize({ path, bytes: bytes.subarray(0, 12) }), { code: "photoDamaged" });
});

test("a file that never opens ends in an error after the time limit, and at once when the caller cancels", async (context) => {
	const path = join(mkdtempSync(join(tmpdir(), "photos-")), "slow.png");
	writeFileSync(path, readFileSync(iconPath));
	context.mock.method(fsPromises, "open", () => new Promise(() => {}));
	syncBuiltinESMExports();
	// The time limit alone does not keep the process running.
	const keepAlive = setTimeout(() => {}, 5000);
	try {
		await assert.rejects(readPhotos([path], { timeoutMs: 20 }), { code: "photoTooSlow", params: { path, seconds: 0.02 } });
		const controller = new AbortController();
		const reading = readPhotos([path], { signal: controller.signal });
		controller.abort(new Error("cancelled"));
		await assert.rejects(reading, /cancelled/);
		await assert.rejects(readPhotos([path], { signal: controller.signal }), /cancelled/);
	} finally {
		clearTimeout(keepAlive);
		context.mock.restoreAll();
		syncBuiltinESMExports();
	}
});
