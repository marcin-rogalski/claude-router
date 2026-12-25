import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { basename, dirname } from "node:path";
import { createFileChoice } from "./file-choice.mjs";
import { createFileLibrary } from "./file-library.mjs";
import { chooseAudioFile, copyText } from "./mac-desktop.mjs";
import { getProviderRoutes } from "./model-pins.mjs";
import { createPanelFiles, resolveLink, translateMediaErrors } from "./panel-files.mjs";
import { fetchRouterJob } from "./router-jobs.mjs";
import { audioReadTimeoutMs, readAudioFile } from "./runtime/audio-files.mjs";
import { createFileReader } from "./runtime/bounded-file.mjs";
import { listMediaDetails } from "./runtime/media-details.mjs";
import { MediaError } from "./runtime/media-error.mjs";
import { getLibraryDir } from "./runtime/media-generation.mjs";
import { getMediaKind, listKindsInLibrary, mediaLibraries } from "./runtime/media-kinds.mjs";
import { findProviderApiKey, getProvider } from "./runtime/providers.mjs";
import { hasExtension } from "./runtime/saved-files.mjs";
import { cleanSvg } from "./runtime/svg-cleaner.mjs";
import { listVoices } from "./runtime/voices.mjs";

// Orca ends a request from the panel after 60 s at the latest.
const fileChoiceAnswerMs = 20 * 1000;
const previewReadTimeoutMs = 10 * 1000;
const maxPreviewBytes = 512 * 1024;
// Orca refuses an answer to the panel over 1 MiB, and base64 takes a third more than the sound in it.
const soundPartBytes = 512 * 1024;

async function readPreviewText(path) {
	const bytes = await createFileReader({ timeoutMs: previewReadTimeoutMs })(path, { maxBytes: maxPreviewBytes, canFollowLinks: false });
	return bytes.toString("utf8");
}

async function readSoundPart(path, start) {
	const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
	try {
		const { size } = await file.stat();
		const { buffer, bytesRead } = await file.read({ buffer: Buffer.alloc(soundPartBytes), position: start });
		return { base64: buffer.subarray(0, bytesRead).toString("base64"), byteCount: size };
	} finally {
		await file.close();
	}
}

/** A drawing in the folder may come from anywhere, and an endless one would freeze the panel even as an image. */
function createDrawingUrl(text) {
	const { svg } = cleanSvg(text.slice(text.indexOf("<svg"), text.lastIndexOf("</svg>") + "</svg>".length));
	return `data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}`;
}

export function registerStudioPanelHandlers(orca, { paths, homeDir, fetch, runFile, router, translate }) {
	const libraries = mediaLibraries.map(({ id }) => {
		const folder = getLibraryDir(homeDir, id);
		const kinds = listKindsInLibrary(id);
		const extensions = kinds.map(({ extension }) => extension);
		return { id, folder, kinds, files: createFileLibrary({ folder, extensions, listDetails: listMediaDetails, getSearchText: ({ text }) => text }) };
	});
	const audioChoice = createFileChoice({ chooseFiles: chooseRecording, answerWithinMs: fileChoiceAnswerMs });

	async function chooseRecording() {
		const chosenPaths = await chooseAudioFile(translate("studio.audioWindowPrompt"), { runFile });
		return Promise.all(chosenPaths.map(resolveLink));
	}

	function findKindFromPath(path) {
		const library = libraries.find(({ folder }) => dirname(path) === folder);
		return library?.kinds.find(({ extension }) => hasExtension(path, [extension]));
	}

	const libraryFiles = createPanelFiles({ isAllowedPath: (path) => findKindFromPath(path) !== undefined, getOutsideText: () => translate("studio.outsideFolder"), runFile, translate });

	/** The panel is a web page, so it can only repeat a recording the owner chose, now or for a transcript of the library. */
	async function canSendRecording(path) {
		if (typeof path !== "string") return false;
		if (audioChoice.hasChosen(path)) return true;
		const listed = await Promise.all(libraries.map(({ files }) => files.listFiles()));
		return listed.flat().some(({ details }) => details?.sourcePath === path);
	}

	async function readAllowedRecording(path) {
		if (!(await canSendRecording(path))) throw new Error(translate("studio.recordingNotChosen", { path }));
		return translateMediaErrors(translate, () => readAudioFile(path, { canFollowLinks: false, timeoutMs: audioReadTimeoutMs }));
	}

	const fetchJob = (kindId, method, body) =>
		fetchRouterJob(`/studio/jobs/${getMediaKind(kindId).id}`, { method, body, hasFiles: body?.audioFile !== undefined, busyText: translate("studio.routerBusy"), fetch, router, translate });

	orca.panels.handle("studio.getJob", ({ kindId }) => fetchJob(kindId, "GET"));

	orca.panels.handle("studio.startJob", async ({ kindId, text, voice, providerId, model, audioPath }) => {
		await fetchJob(kindId, "GET");
		const recording = audioPath === undefined ? undefined : await readAllowedRecording(audioPath);
		const audioFile = recording && { path: recording.path, base64: recording.bytes.toString("base64") };
		return fetchJob(kindId, "POST", { text, voice, providerId, model, ...(audioFile && { audioFile }) });
	});

	orca.panels.handle("studio.cancelJob", ({ kindId }) => fetchJob(kindId, "DELETE"));

	orca.panels.handle("studio.chooseRecording", async ({ isWaiting }) => {
		const chosenPaths = await audioChoice.findChoice({ isWaiting: isWaiting === true });
		if (chosenPaths === undefined) return { isOpen: true };
		const [path] = chosenPaths;
		if (path === undefined) return { isOpen: false, recording: null };
		await readAllowedRecording(path);
		return { isOpen: false, recording: { path, name: basename(path) } };
	});

	orca.panels.handle("studio.listVoices", async ({ providerId, model }) => {
		const provider = getProvider(getProviderRoutes(paths), providerId);
		return listVoices(provider, { model, apiKey: findProviderApiKey(provider, homeDir), fetch });
	});

	orca.panels.handle("studio.list", async ({ libraryId, ...request }) => {
		const library = libraries.find(({ id }) => id === libraryId);
		if (!library) throw new Error(`there is no media library ${libraryId}`);
		const { items, ...page } = library.files.createPage(await library.files.listFiles(), request);
		return { files: items.map((item) => ({ ...item, kindId: findKindFromPath(item.path).id })), ...page };
	});

	orca.panels.handle("studio.findPreview", async ({ path }) => {
		if (!(await libraryFiles.findFile(path))) return null;
		const { preview } = findKindFromPath(path);
		if (preview === "sound") return {};
		const text = await translateMediaErrors(translate, () => readPreviewText(path));
		if (preview === "text") return { text };
		try {
			return { previewUrl: createDrawingUrl(text) };
		} catch (error) {
			throw error instanceof MediaError ? new Error(translate("studio.drawingNotSafe"), { cause: error }) : error;
		}
	});

	orca.panels.handle("studio.readSoundPart", async ({ path, start }) => {
		if (!(await libraryFiles.findFile(path))) throw new Error(translate("images.fileGone"));
		if (!Number.isSafeInteger(start) || start < 0) throw new Error("start must be a whole number of bytes");
		return readSoundPart(path, start);
	});

	orca.panels.handle("studio.moveToTrash", ({ paths: trashedPaths }) => libraryFiles.moveToTrash(trashedPaths));

	orca.panels.handle("studio.showInFinder", ({ path }) => libraryFiles.showInFinder(path));

	orca.panels.handle("studio.copyPath", ({ path }) => libraryFiles.copyPath(path));

	orca.panels.handle("studio.copyTranscript", async ({ path }) => {
		if (!(await libraryFiles.findFile(path)) || findKindFromPath(path).preview !== "text") throw new Error(translate("images.fileGone"));
		await copyText(await translateMediaErrors(translate, () => readPreviewText(path)), { runFile });
	});
}
