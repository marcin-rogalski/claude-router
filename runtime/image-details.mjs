import { isAbsolute } from "node:path";
import { listFileDetails, recordFileDetails, saveFileDetails } from "./file-details.mjs";
import { isImageSize } from "./image-size.mjs";
import { maxPhotoCount } from "./photo-limits.mjs";

const attributeName = "dev.claude-router.image";
const maxPromptLength = 10_000;

const isText = (value) => typeof value === "string" && value !== "";
const isPathList = (value) => Array.isArray(value) && value.length > 0 && value.length <= maxPhotoCount && value.every((path) => typeof path === "string" && isAbsolute(path));
const isCount = (value) => Number.isInteger(value) && value >= 0;

function findValidDetails({ prompt, providerId, model, size, drawnSize, seed, steps, seconds, photoPaths }) {
	if (!isText(prompt) || !isText(providerId) || !isText(model) || !isImageSize(size)) return undefined;
	return {
		prompt,
		providerId,
		model,
		size,
		...(isImageSize(drawnSize) && { drawnSize }),
		...(isCount(seed) && { seed }),
		...(isCount(steps) && { steps }),
		...(isCount(seconds) && { seconds }),
		...(isPathList(photoPaths) && { photoPaths }),
	};
}

const withShortPrompt = (details) => ({ ...details, prompt: details.prompt.slice(0, maxPromptLength) });

/** Writes how an image was made onto its file. */
export const saveImageDetails = (path, details) => saveFileDetails(path, attributeName, withShortPrompt(details));

export const recordImageDetails = (path, details) => recordFileDetails(path, attributeName, withShortPrompt(details));

/** The details by path. An image made elsewhere, or before details were kept, has none. */
export const listImageDetails = (paths) => listFileDetails(paths, attributeName, findValidDetails);
