import { createMediaJob } from "./media-job.mjs";

/** The job of the images. `generate(request, { photos, signal, onStart })` makes and saves the image, and the state keeps only the paths of the photos. */
export function createImageJob({ generate, getNowMs }) {
	const job = createMediaJob({ make: async (request, { input: photos, ...options }) => ({ image: await generate(request, { photos, ...options }) }), getNowMs });
	return {
		...job,
		start: ({ prompt, size, seed, providerId, model, photos = [] }) =>
			job.start({ prompt, size, seed, providerId, model, ...(photos.length > 0 && { photoPaths: photos.map(({ path }) => path) }) }, photos),
	};
}
