import { isAbsolute } from "node:path";
import { listFileDetails, recordFileDetails } from "./file-details.mjs";
import { findMediaKind } from "./media-kinds.mjs";

const attributeName = "dev.claude-router.studio";
const maxTextLength = 10_000;

const isText = (value) => typeof value === "string" && value !== "";
const isAmount = (value) => typeof value === "number" && Number.isFinite(value) && value >= 0;

function findValidDetails({ kindId, text, providerId, model, seconds, voice, soundSeconds, sourcePath }) {
	if (!findMediaKind(kindId) || !isText(text) || !isText(providerId) || !isText(model)) return undefined;
	return {
		kindId,
		text,
		providerId,
		model,
		...(isAmount(seconds) && { seconds }),
		...(isText(voice) && { voice }),
		...(isAmount(soundSeconds) && { soundSeconds }),
		...(isText(sourcePath) && isAbsolute(sourcePath) && { sourcePath }),
	};
}

/** Writes how a file of the Studio was made onto the file. `text` is what was asked for, or how a transcript begins. */
export const recordMediaDetails = (path, details) => recordFileDetails(path, attributeName, { ...details, text: details.text.slice(0, maxTextLength) });

/** The details by path. A file made elsewhere has none. */
export const listMediaDetails = (paths) => listFileDetails(paths, attributeName, findValidDetails);
