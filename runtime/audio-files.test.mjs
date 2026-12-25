import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { findAudioFormat, readAudioFile } from "./audio-files.mjs";
import { findPlayableWav } from "./wav.mjs";
import { createWav } from "./fixtures/wav.mjs";

const folder = mkdtempSync(join(tmpdir(), "audio-files-"));
const save = (name, bytes) => {
	const path = join(folder, name);
	writeFileSync(path, bytes);
	return path;
};
const pad = (text) => Buffer.concat([Buffer.from(text, "latin1"), Buffer.alloc(16)]);

test("each format is known by its first bytes, whatever the name", () => {
	const cases = [
		[createWav({ seconds: 1 }), "wav"],
		[pad("ID3\x04"), "mp3"],
		[pad("\xff\xfb\x90"), "mp3"],
		[pad("\xff\xf1\x50"), "aac"],
		[pad("\0\0\0\x20ftypM4A "), "m4a"],
		[pad("fLaC"), "flac"],
		[pad("OggS"), "ogg"],
		[pad("\x1aE\xdf\xa3"), "webm"],
		[pad("FORM\0\0\0\0AIFF"), "aiff"],
		[pad("caff"), "caf"],
	];
	for (const [bytes, extension] of cases) assert.equal(findAudioFormat(bytes)?.extension, extension);
});

test("a file that is not a recording is refused, whatever its name and whatever link leads to it", async () => {
	const keyPath = save("key.wav", "sk-secret");
	const linkPath = join(folder, "link.wav");
	symlinkSync(keyPath, linkPath);
	for (const path of [keyPath, linkPath, save("empty.wav", ""), save("utf16.txt", Buffer.from("\ufefftext", "utf16le"))]) await assert.rejects(readAudioFile(path), { code: "notAudio" });
	await assert.rejects(readAudioFile(linkPath, { canFollowLinks: false }), { code: "fileIsLink" });
	await assert.rejects(readAudioFile(join(folder, "gone.wav")), { code: "fileGone" });
	await assert.rejects(readAudioFile(folder), { code: "notAFile" });
});

test("a named pipe is refused and never waited for", async () => {
	const pipePath = join(folder, "pipe.wav");
	execFileSync("mkfifo", [pipePath]);
	await assert.rejects(readAudioFile(pipePath), { code: "notAFile" });
});

test("a header written before the length was known gets the real sizes", () => {
	const wav = createWav({ seconds: 2 });
	for (const size of [0xffffffff, 0x7fffffff, 0]) {
		const streamed = Buffer.from(wav);
		streamed.writeUInt32LE(0xffffffff, 4);
		streamed.writeUInt32LE(size, 40);
		const { bytes, soundSeconds } = findPlayableWav(streamed);
		assert.ok(bytes.equals(wav));
		assert.equal(soundSeconds, 2);
	}
});

test("bytes without sound in them are not a playable WAV", () => {
	for (const bytes of [Buffer.alloc(0), Buffer.from("RIFF"), pad("ID3"), createWav({ seconds: 0 }), createWav({ seconds: 1 }).subarray(0, 30)]) assert.equal(findPlayableWav(bytes), undefined);
});
