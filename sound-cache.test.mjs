import assert from "node:assert/strict";
import { test } from "node:test";
import { createSoundCache } from "./src/sound-cache.ts";

const createReader = (bytes, partBytes) => {
	const asked = [];
	return {
		asked,
		async readPart(path, start) {
			asked.push([path, start]);
			return { base64: Buffer.from(bytes.subarray(start, start + partBytes)).toString("base64"), byteCount: bytes.length };
		},
	};
};
const readUrl = async (url) => Buffer.from(await (await fetch(url)).arrayBuffer());

test("a sound longer than one answer comes whole, and is asked for once", async () => {
	const bytes = Buffer.from("abcdefgh");
	const { asked, readPart } = createReader(bytes, 3);
	const sounds = createSoundCache(readPart);
	const [first, second] = await Promise.all([sounds.getUrl("/a.wav"), sounds.getUrl("/a.wav")]);
	assert.equal(first, second);
	assert.deepEqual(await readUrl(first), bytes);
	assert.deepEqual(asked, [["/a.wav", 0], ["/a.wav", 3], ["/a.wav", 6]]);
});

test("a file cut short while it is read ends instead of asking for ever", async () => {
	const sounds = createSoundCache(async (_path, start) => ({ base64: start === 0 ? btoa("ab") : "", byteCount: 9 }));
	assert.equal((await readUrl(await sounds.getUrl("/a.wav"))).toString(), "ab");
});

test("a failed sound is asked for again, and the oldest of five is let go", async () => {
	let hasFailed = false;
	const { readPart } = createReader(Buffer.from("abc"), 9);
	const sounds = createSoundCache((path, start) => {
		if (hasFailed) return readPart(path, start);
		hasFailed = true;
		return Promise.reject(new Error("no answer"));
	});
	await assert.rejects(sounds.getUrl("/1.wav"), /no answer/);
	const url = await sounds.getUrl("/1.wav");
	for (const name of ["2", "3", "4"]) await sounds.getUrl(`/${name}.wav`);
	assert.equal(await sounds.getUrl("/1.wav"), url);
	const second = await sounds.getUrl("/2.wav");
	for (const name of ["5", "6", "7"]) await sounds.getUrl(`/${name}.wav`);
	await assert.rejects(readUrl(url));
	assert.equal((await readUrl(second)).toString(), "abc");
});
