import { isAbsolute } from "node:path";
import { readAudioFile } from "./audio-files.mjs";
import { assertMediaInputIsValid, getLibraryDir, listMediaModels, makeMedia } from "./media-generation.mjs";
import { getMediaKind, maxMediaTextLength } from "./media-kinds.mjs";

const maxReturnedTextLength = 50_000;
const annotations = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false };

const createTextContent = (value) => ({ type: "text", text: typeof value === "string" ? value : JSON.stringify(value, null, 2) });

function createResultContent({ text, ...result }) {
	if (text === undefined) return [createTextContent(result)];
	const isCut = text.length > maxReturnedTextLength;
	const shownText = isCut ? `${text.slice(0, maxReturnedTextLength)}\n\n(The rest is only in the file ${result.path}.)` : text;
	return [createTextContent(result), createTextContent(shownText)];
}

function assertInputNamesAreKnown(input, properties) {
	const names = Object.keys(properties);
	const unknownName = Object.keys(input).find((name) => !names.includes(name));
	if (unknownName) throw new Error(`there is no input ${unknownName}; use ${names.join(", ")}`);
}

/** The MCP tools for speech, transcripts and vectors. `createOptions` runs on every call, so a provider changed in the panel counts at once. */
export function createStudioTools({ homeDir, createOptions, queue }) {
	const createModelInput = (kindId) => ({ type: "string", description: `A model from list_media_models under ${kindId}. Leave it out for the default.` });
	const createOutputPathInput = (kindId) => {
		const { extension, libraryId } = getMediaKind(kindId);
		return {
			type: "string",
			description: `Absolute path of the new file, ending in ${extension}. Missing folders are created. An existing file is never overwritten. Without a path the file is saved in ${getLibraryDir(homeDir, libraryId)}.`,
		};
	};

	/** `toInput` turns what an agent sends into the input of the kind, and runs before the wait in the queue as well as in it. */
	function createMakingTool(kindId, { name, title, description, properties, required, toInput }) {
		const allProperties = { ...properties, model: createModelInput(kindId), output_path: createOutputPathInput(kindId) };
		return {
			definition: { name, title, description, inputSchema: { type: "object", properties: allProperties, required, additionalProperties: false }, annotations },
			async call(input, { signal }) {
				assertInputNamesAreKnown(input, allProperties);
				const readInput = async () => ({ ...(await toInput(input, { signal })), model: input.model, outputPath: input.output_path });
				assertMediaInputIsValid(kindId, await readInput());
				return createResultContent(await queue.runInTurn(async () => makeMedia(kindId, await readInput(), { ...createOptions(), signal }), { signal }));
			},
		};
	}

	return [
		createMakingTool("speech", {
			name: "generate_speech",
			title: "Generate speech",
			description:
				"Reads a text aloud with a speech model on the user's own machine and saves the sound as a new WAV file. Returns the file path, model, length and time. It waits in the same queue as images.",
			properties: {
				text: { type: "string", maxLength: maxMediaTextLength, description: `The text to read, up to ${maxMediaTextLength} characters, in the language it should be spoken in. Ollama takes up to 4096.` },
				voice: { type: "string", description: "A voice from list_media_models. Leave it out for the model's own." },
			},
			required: ["text"],
			toInput: ({ text, voice }) => ({ text, voice }),
		}),
		createMakingTool("transcript", {
			name: "transcribe_audio",
			title: "Transcribe a recording",
			description:
				"Writes down what is said in a sound recording with a model on the user's own machine. Returns the text, and saves it as a new text file. The recording stays as it is. It takes WAV, MP3, M4A, MP4, AAC, FLAC, OGG, WebM, AIFF and CAF files up to 100 MB, and waits in the same queue as images. The recording is sent to the provider of the model. When list_media_models says that a model is not on this computer, the recording leaves it. Such a call is refused until the owner allows files from agents for that provider in the Claude Router panel, and list_media_models says so in canAgentsSendFiles. Ask the user before you send a recording to another computer, also when it is allowed.",
			properties: { audio_path: { type: "string", description: "Absolute path of the recording." } },
			required: ["audio_path"],
			async toInput({ audio_path: audioPath }, { signal }) {
				if (typeof audioPath !== "string" || !isAbsolute(audioPath)) throw new Error("audio_path must be an absolute path");
				return { audioFile: await readAudioFile(audioPath, { signal }) };
			},
		}),
		createMakingTool("vector", {
			name: "generate_vector",
			title: "Generate a vector drawing",
			description:
				"Has a chat model on the user's own machine write an SVG drawing from a text, and saves it as a new file. Scripts, event handlers and links to other files are removed, and the answer says so. Good for icons, logos and simple figures; for a photo or a painting use generate_image. Returns the file path, model and time. It waits in the same queue as images.",
			properties: { prompt: { type: "string", maxLength: maxMediaTextLength, description: "What the drawing shows, with its style, colours and proportions." } },
			required: ["prompt"],
			toInput: ({ prompt }) => ({ text: prompt }),
		}),
		{
			definition: {
				name: "list_media_models",
				title: "List models for speech, transcripts and vectors",
				description:
					"Lists the models for generate_speech (speech), transcribe_audio (transcript) and generate_vector (vector): which one is the default, whether it runs on this computer, the voices of each speech model, and whether the owner lets agents send recordings to it. Also lists the providers that do not answer. For images use list_image_models.",
				inputSchema: { type: "object", properties: {}, additionalProperties: false },
				annotations: { readOnlyHint: true, openWorldHint: false },
			},
			call: async (_input, { signal }) => [createTextContent(await listMediaModels({ ...createOptions(), signal }))],
		},
	];
}
