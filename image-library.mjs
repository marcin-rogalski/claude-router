import { basename } from "node:path";
import { omitUndefinedKeys } from "./json-message.mjs";
import { createPreview, imageExtensions } from "./runtime/image-files.mjs";
import { listImageDetails } from "./runtime/image-details.mjs";
import { listSavedFiles } from "./runtime/saved-files.mjs";

// Orca refuses an answer to the panel over 1 MiB.
const maxAnswerLength = 600 * 1024;
const maxPageLength = 200;
const maxThumbnailsPerAnswer = 24;
const maxCachedThumbnails = 1000;
const maxTimings = 200;
// Twice the size they are shown at, for sharp pictures on a Retina display.
const thumbnailSidePx = 240;

const createFileKey = ({ path, changedAtMs }) => `${changedAtMs}:${path}`;

/** Case and diacritics do not matter, and ł has no decomposed form. */
const normaliseText = (text) => text.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().replaceAll("ł", "l");

const isAfter = (file, cursor) => file.savedAtMs < cursor.savedAtMs || (file.savedAtMs === cursor.savedAtMs && file.path < cursor.path);

function takeWhileShort(items, maxCount) {
	const taken = [];
	let length = 0;
	for (const item of items.slice(0, maxCount)) {
		length += Buffer.byteLength(JSON.stringify(item));
		if (taken.length > 0 && length > maxAnswerLength) break;
		taken.push(item);
	}
	return taken;
}

export async function createPreviewUrl(path, sidePx) {
	const { data, mimeType } = await createPreview(path, { sidePx });
	return `data:${mimeType};base64,${data}`;
}

/** The images directly inside `imagesDir`, read anew on every call, so a file changed in Finder counts at once. */
export function createImageLibrary({ imagesDir, listDetails = listImageDetails }) {
	let detailsByKey = new Map();
	const thumbnailsByKey = new Map();

	async function listFiles() {
		const files = await listSavedFiles(imagesDir, imageExtensions);
		// Another list may replace `detailsByKey` during the wait below, and drop what this one relies on.
		const knownDetailsByKey = detailsByKey;
		const newFiles = files.filter((file) => !knownDetailsByKey.has(createFileKey(file)));
		const newDetails = await listDetails(newFiles.map(({ path }) => path));
		const listed = files.map((file) => ({ ...file, details: knownDetailsByKey.get(createFileKey(file)) ?? newDetails.get(file.path) ?? null }));
		detailsByKey = new Map(listed.map((file) => [createFileKey(file), file.details]));
		return listed;
	}

	const toLibraryImage = ({ path, savedAtMs, details }) => ({ path, name: basename(path), savedAtMs, details });

	async function findThumbnailUrl(file) {
		const key = createFileKey(file);
		const thumbnailUrl = thumbnailsByKey.get(key) ?? (await createPreviewUrl(file.path, thumbnailSidePx).catch(() => null));
		if (thumbnailUrl === null) return null;
		thumbnailsByKey.delete(key);
		thumbnailsByKey.set(key, thumbnailUrl);
		if (thumbnailsByKey.size > maxCachedThumbnails) thumbnailsByKey.delete(thumbnailsByKey.keys().next().value);
		return thumbnailUrl;
	}

	return {
		/** One page, the newest first, after the image `after`. `timings` tell how long recent images took. */
		async listImages({ query = "", after, limit = maxPageLength }) {
			const files = await listFiles();
			const words = normaliseText(String(query)).split(/\s+/).filter(Boolean);
			const matching = files.filter(({ path, details }) => {
				const text = normaliseText(`${details?.prompt ?? ""} ${basename(path)}`);
				return words.every((word) => text.includes(word));
			});
			const following = after ? matching.filter((file) => isAfter(file, after)) : matching;
			const images = takeWhileShort(following.map(toLibraryImage), Math.min(limit, maxPageLength));
			const timings = files
				.filter(({ details }) => details?.seconds !== undefined)
				.slice(0, maxTimings)
				.map(({ details }) => omitUndefinedKeys({ providerId: details.providerId, model: details.model, drawnSize: details.drawnSize ?? details.size, steps: details.steps, seconds: details.seconds, isEdit: details.photoPaths !== undefined }));
			return { images, matchCount: matching.length, totalCount: files.length, hasMore: images.length < following.length, timings };
		},
		/** Whether an image of the library was made from this file. */
		async hasImageMadeFrom(path) {
			return (await listFiles()).some(({ details }) => details?.photoPaths?.includes(path));
		},
		/** The thumbnails that fit in one answer. The caller asks again for the paths that are missing in it. */
		async listThumbnails(files) {
			const thumbnails = [];
			for (const file of files.slice(0, maxThumbnailsPerAnswer)) thumbnails.push(findThumbnailUrl(file).then((thumbnailUrl) => ({ path: file.path, thumbnailUrl })));
			return takeWhileShort(await Promise.all(thumbnails), maxThumbnailsPerAnswer);
		},
	};
}
