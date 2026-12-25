import { basename, extname } from "node:path";
import { findAudioFormat } from "./audio-files.mjs";
import { maxMediaTextLength } from "./media-kinds.mjs";
import { MediaError } from "./media-error.mjs";
import { createJsonBody, createMultipartBody, findJson } from "./provider-request.mjs";
import { cleanSvg } from "./svg-cleaner.mjs";
import { findPlayableWav } from "./wav.mjs";

const ollamaMaxSpeechLength = 4096;
const maxVoiceLength = 200;
const maxVectorTokens = 16_000;

const vectorInstructions = `You draw vector pictures. Answer with one complete SVG document and nothing else.
Start with <svg and end with </svg>. Set xmlns="http://www.w3.org/2000/svg" and a viewBox.
Write well-formed XML: close every element and quote every attribute.
Use only shapes, paths, text, groups, gradients, patterns, masks, clip paths and filters.
Use no script, no event attributes, no animation, no foreignObject, no image, no links and nothing from the network.
Set colours as attributes of the elements, not in a style element.`;

function assertTextIsValid({ text }, maxLength) {
	if (typeof text !== "string" || text.trim() === "") throw new MediaError("emptyText", {}, "the text must not be empty");
	if (text.length > maxLength) throw new MediaError("textTooLong", { max: maxLength }, `the text is over ${maxLength} characters, so split it`);
}

const speechMaker = {
	assertInputIsValid(input) {
		assertTextIsValid(input, maxMediaTextLength);
		if (input.voice !== undefined && (typeof input.voice !== "string" || input.voice === "" || input.voice.length > maxVoiceLength)) throw new Error("voice must be a name from the list of voices");
	},
	createRequest({ text, voice }, { model, provider }) {
		if (provider.kind === "ollama") assertTextIsValid({ text }, ollamaMaxSpeechLength);
		return { path: "/v1/audio/speech", body: createJsonBody({ model, input: text, voice, response_format: "wav" }) };
	},
	readResult(bytes, { provider }) {
		const wav = findPlayableWav(bytes);
		if (!wav) throw new MediaError("noSoundInAnswer", { provider: provider.name }, `${provider.name} sent something that is not a WAV sound, so nothing was saved`);
		return { bytes: wav.bytes, soundSeconds: Math.round(wav.soundSeconds * 10) / 10 };
	},
	getTitle: ({ text }) => text,
};

const transcriptMaker = {
	assertInputIsValid({ audioFile, audioPath }) {
		if (audioFile === undefined && audioPath === undefined) throw new MediaError("noAudioFile", {}, "a sound recording is needed");
	},
	createRequest({ audioFile }, { model }) {
		const { extension, contentType } = findAudioFormat(audioFile.bytes);
		// The provider reads the format from the end of the name, and the name itself stays on this computer.
		const file = { field: "file", name: `audio.${extension}`, contentType, bytes: audioFile.bytes };
		return { path: "/v1/audio/transcriptions", body: createMultipartBody({ model, response_format: "json" }, [file]) };
	},
	readResult(bytes, { provider }) {
		const text = findJson(bytes)?.text;
		if (typeof text !== "string") throw new MediaError("noTextInAnswer", { provider: provider.name }, `${provider.name} answered without a text`);
		if (text.trim() === "") throw new MediaError("noSpeechHeard", {}, "the model heard no speech in the recording, so nothing was saved");
		return { bytes: Buffer.from(`${text.trim()}\n`), text: text.trim() };
	},
	getTitle: ({ audioFile }) => basename(audioFile.path, extname(audioFile.path)),
};

// In a drawing a tag follows, and in a sentence about one a word does.
const svgTagPattern = /<svg(?:\s(?:"[^"<]*"|'[^'<]*'|[^"'<>])*)?>(?=\s*<)|<\/svg\s*>/g;
const maxTriedDrawings = 5;

/**
 * The whole drawings in the answer, the last one first: a model may think aloud, write a draft first, or go on to talk
 * about the tags. `unfinished` is a drawing that breaks off.
 */
function listSvgTexts(answerText) {
	const text = answerText.replace(/<think>[\s\S]*?<\/think>/g, "");
	const openStarts = [];
	const drawings = [];
	for (const { 0: tag, index } of text.matchAll(svgTagPattern)) {
		if (!tag.startsWith("</")) {
			openStarts.push(index);
			continue;
		}
		const start = openStarts.pop();
		if (start !== undefined && openStarts.length === 0) drawings.push(text.slice(start, index + tag.length));
	}
	return { drawings: drawings.reverse().slice(0, maxTriedDrawings), unfinished: openStarts.length > 0 ? text.slice(openStarts[0]) : undefined };
}

/** Cleans the last drawing that is valid. Undefined when there is none at all, and the last damaged one tells what is wrong. */
function cleanLastDrawing(svgTexts) {
	let lastDrawingError;
	for (const svgText of svgTexts) {
		try {
			return cleanSvg(svgText);
		} catch (error) {
			if (error.code !== "vectorDamaged") throw error;
			lastDrawingError ??= error;
		}
	}
	if (lastDrawingError) throw lastDrawingError;
	return undefined;
}

const vectorMaker = {
	assertInputIsValid: (input) => assertTextIsValid(input, maxMediaTextLength),
	createRequest: ({ text }, { model }) => ({
		path: "/v1/messages",
		headers: { "anthropic-version": "2023-06-01" },
		body: createJsonBody({ model, max_tokens: maxVectorTokens, stream: false, system: vectorInstructions, messages: [{ role: "user", content: text }] }),
	}),
	readResult(bytes, { provider }) {
		const answer = findJson(bytes);
		const parts = Array.isArray(answer?.content) ? answer.content : [];
		const answerText = parts.map((part) => (part?.type === "text" && typeof part.text === "string" ? part.text : "")).join("");
		const { drawings, unfinished } = listSvgTexts(answerText);
		if (drawings.length === 0 && answer?.stop_reason === "max_tokens") {
			throw new MediaError("vectorCutOff", { max: maxVectorTokens }, `the model wrote ${maxVectorTokens} tokens without finishing the drawing: ask for a simpler one`);
		}
		const cleaned = cleanLastDrawing(unfinished === undefined ? drawings : [...drawings, unfinished]);
		if (!cleaned) throw new MediaError("noVectorInAnswer", { provider: provider.name }, `the model of ${provider.name} answered without an SVG drawing`);
		const { svg, note } = cleaned;
		return { bytes: Buffer.from(svg), note };
	},
	getTitle: ({ text }) => text,
};

/**
 * How each kind is made: `createRequest(input, { model, provider })` is what a provider gets, and
 * `readResult(bytes, { provider })` turns its answer into the bytes of a file.
 */
export const makersByKind = { speech: speechMaker, transcript: transcriptMaker, vector: vectorMaker };
