import { createFileReader } from "./bounded-file.mjs";
import { MediaError } from "./media-error.mjs";

const maxAudioMegabytes = 100;
export const maxAudioBytes = maxAudioMegabytes * 1024 ** 2;
/** Together with the time the panel waits for the owner, this stays below the 60 s Orca gives a request. */
export const audioReadTimeoutMs = 20 * 1000;

const hasTextAt = (bytes, start, text) => bytes.toString("latin1", start, start + text.length) === text;
const isMp3Frame = (bytes) => bytes[0] === 0xff && (bytes[1] & 0xe6) === 0xe2;
const isAacFrame = (bytes) => bytes[0] === 0xff && (bytes[1] & 0xf6) === 0xf0;
const isForm = (bytes, name, type) => hasTextAt(bytes, 0, name) && hasTextAt(bytes, 8, type);

const audioFormats = [
	{ extension: "wav", contentType: "audio/wav", matches: (bytes) => isForm(bytes, "RIFF", "WAVE") },
	{ extension: "aiff", contentType: "audio/aiff", matches: (bytes) => isForm(bytes, "FORM", "AIFF") || isForm(bytes, "FORM", "AIFC") },
	{ extension: "mp3", contentType: "audio/mpeg", matches: (bytes) => hasTextAt(bytes, 0, "ID3") || isMp3Frame(bytes) },
	{ extension: "aac", contentType: "audio/aac", matches: isAacFrame },
	{ extension: "m4a", contentType: "audio/mp4", matches: (bytes) => hasTextAt(bytes, 4, "ftyp") },
	{ extension: "flac", contentType: "audio/flac", matches: (bytes) => hasTextAt(bytes, 0, "fLaC") },
	{ extension: "ogg", contentType: "audio/ogg", matches: (bytes) => hasTextAt(bytes, 0, "OggS") },
	{ extension: "webm", contentType: "audio/webm", matches: (bytes) => hasTextAt(bytes, 0, "\x1aE\xdf\xa3") },
	{ extension: "caf", contentType: "audio/x-caf", matches: (bytes) => hasTextAt(bytes, 0, "caff") },
];

/** Reads the format from how the bytes start. @param {Buffer} bytes */
export const findAudioFormat = (bytes) => audioFormats.find(({ matches }) => matches(bytes));

/** @param {{ path: string, bytes: Buffer }} audioFile */
export function assertAudioFileIsValid({ path, bytes }) {
	if (bytes.length > maxAudioBytes) throw new MediaError("audioTooLarge", { path, maxMegabytes: maxAudioMegabytes }, `${path} is over ${maxAudioMegabytes} MB`);
	if (!findAudioFormat(bytes)) throw new MediaError("notAudio", { path }, `${path} is not a sound recording in a known format, so it was not sent`);
}

/**
 * Reads a recording and rejects a file that is not one, so a path cannot send a text file or a key.
 * @returns {Promise<{ path: string, bytes: Buffer }>}
 */
export async function readAudioFile(path, { signal, canFollowLinks = true, timeoutMs = audioReadTimeoutMs } = {}) {
	const audioFile = { path, bytes: await createFileReader({ signal, timeoutMs })(path, { maxBytes: maxAudioBytes, canFollowLinks }) };
	assertAudioFileIsValid(audioFile);
	return audioFile;
}
