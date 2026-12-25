import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { getPhotoSize, isSavedSideways } from "./photos.mjs";

const iconPath = fileURLToPath(new URL("../assets/icon.png", import.meta.url));

/** The note a camera leaves about how it was held, as the first segment of a JPEG. */
function createExifSegment(orientation, { isLittleEndian = false } = {}) {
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
	const content = Buffer.concat([Buffer.from("Exif\0\0", "latin1"), tiff]);
	const header = Buffer.from([0xff, 0xe1, 0, 0]);
	header.writeUInt16BE(content.length + 2, 2);
	return Buffer.concat([header, content]);
}

const startOfJpeg = Buffer.from([0xff, 0xd8]);
const startOfPicture = Buffer.from([0xff, 0xda, 0, 2]);
const createJpeg = (...segments) => Buffer.concat([startOfJpeg, ...segments, startOfPicture]);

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
	await assert.rejects(getPhotoSize({ path, bytes: bytes.subarray(0, 12) }), { code: "photoNotReadable" });
});
