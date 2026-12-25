import { createFileKey, createFileLibrary, takeWhileShort } from "./file-library.mjs";
import { omitUndefinedKeys } from "./json-message.mjs";
import { createPreview, imageExtensions } from "./runtime/image-files.mjs";
import { listImageDetails } from "./runtime/image-details.mjs";

const maxThumbnailsPerAnswer = 24;
const maxCachedThumbnails = 1000;
const maxTimings = 200;
// Twice the size they are shown at, for sharp pictures on a Retina display.
const thumbnailSidePx = 240;

export async function createPreviewUrl(path, sidePx) {
	const { data, mimeType } = await createPreview(path, { sidePx });
	return `data:${mimeType};base64,${data}`;
}

/** The images directly inside `imagesDir`, read anew on every call, so a file changed in Finder counts at once. */
export function createImageLibrary({ imagesDir, listDetails = listImageDetails }) {
	const library = createFileLibrary({ folder: imagesDir, extensions: imageExtensions, listDetails, getSearchText: ({ prompt }) => prompt });
	const thumbnailsByKey = new Map();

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
		async listImages(request) {
			const files = await library.listFiles();
			const { items, ...page } = library.createPage(files, request);
			const timings = files
				.filter(({ details }) => details?.seconds !== undefined)
				.slice(0, maxTimings)
				.map(({ details }) => omitUndefinedKeys({ providerId: details.providerId, model: details.model, drawnSize: details.drawnSize ?? details.size, steps: details.steps, seconds: details.seconds, isEdit: details.photoPaths !== undefined }));
			return { images: items, ...page, timings };
		},
		/** Whether an image of the library was made from this file. */
		async hasImageMadeFrom(path) {
			return (await library.listFiles()).some(({ details }) => details?.photoPaths?.includes(path));
		},
		/** The thumbnails that fit in one answer. The caller asks again for the paths that are missing in it. */
		async listThumbnails(files) {
			const thumbnails = [];
			for (const file of files.slice(0, maxThumbnailsPerAnswer)) thumbnails.push(findThumbnailUrl(file).then((thumbnailUrl) => ({ path: file.path, thumbnailUrl })));
			return takeWhileShort(await Promise.all(thumbnails), maxThumbnailsPerAnswer);
		},
	};
}
