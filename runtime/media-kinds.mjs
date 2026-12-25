import { canChat, hasTask } from "./model-tasks.mjs";

/**
 * Everything the Studio makes besides images, each kind described once for the router, the worker and the panel.
 * `fields` are the inputs of the form, `preview` says how a file is shown, and `libraryId` says where it is kept.
 * @typedef {"speech" | "transcript" | "vector"} MediaKindId
 * @typedef {"audio" | "vectors"} MediaLibraryId
 * @typedef {{
 *   id: MediaKindId, task: import("./model-tasks.mjs").ModelTask, fields: ("text" | "voice" | "audioFile")[],
 *   extension: string, preview: "sound" | "text" | "picture", libraryId: MediaLibraryId,
 * }} MediaKind
 * @type {MediaKind[]}
 */
export const mediaKinds = [
	{ id: "speech", task: "textToSpeech", fields: ["text", "voice"], extension: ".wav", preview: "sound", libraryId: "audio" },
	{ id: "transcript", task: "speechToText", fields: ["audioFile"], extension: ".txt", preview: "text", libraryId: "audio" },
	{ id: "vector", task: "chat", fields: ["text"], extension: ".svg", preview: "picture", libraryId: "vectors" },
];

/** Each one is a tab of the Studio. `folderNames` lead from the home folder to where the files of a library are. @type {{ id: MediaLibraryId, folderNames: string[] }[]} */
export const mediaLibraries = [
	{ id: "vectors", folderNames: ["Pictures", "claude-router", "vectors"] },
	{ id: "audio", folderNames: ["Music", "claude-router"] },
];

export const maxMediaTextLength = 10_000;

/** @param {unknown} kindId @returns {MediaKind | undefined} */
export const findMediaKind = (kindId) => mediaKinds.find(({ id }) => id === kindId);

/** @param {unknown} kindId */
export function getMediaKind(kindId) {
	const kind = findMediaKind(kindId);
	if (!kind) throw new Error(`there is no media kind ${kindId}`);
	return kind;
}

/** @param {unknown} libraryId */
export function getMediaLibrary(libraryId) {
	const library = mediaLibraries.find(({ id }) => id === libraryId);
	if (!library) throw new Error(`there is no media library ${libraryId}`);
	return library;
}

/** @param {MediaLibraryId} libraryId */
export const listKindsInLibrary = (libraryId) => mediaKinds.filter((kind) => kind.libraryId === libraryId);

/** @param {MediaKind} kind @param {{ tasks: import("./model-tasks.mjs").ModelTask[] }} model */
export const canModelMake = ({ task }, model) => (task === "chat" ? canChat(model) : hasTask(model, task));
