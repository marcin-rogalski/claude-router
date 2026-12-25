import { readBody, sendJson } from "./local-requests.mjs";
import { assertPhotosAreValid, maxTotalPhotoBytes } from "./photos.mjs";

// Base64 takes a third more than the photos in it, and the rest of a request is small.
const maxRequestBytes = Math.ceil((maxTotalPhotoBytes * 4) / 3) + 1024 ** 2;

function parsePhotos(sentPhotos = []) {
	if (!Array.isArray(sentPhotos)) throw new Error("photos is not a list");
	const photos = sentPhotos.map((photo) => {
		if (typeof photo?.path !== "string" || typeof photo.base64 !== "string") throw new Error("a photo needs a path and base64");
		return { path: photo.path, bytes: Buffer.from(photo.base64, "base64") };
	});
	assertPhotosAreValid(photos);
	return photos;
}

async function readImageRequest(request) {
	const body = JSON.parse(await readBody(request, { maxBytes: maxRequestBytes }));
	if (typeof body !== "object" || body === null) throw new Error("the body is not a JSON object");
	const { prompt, size, seed, providerId, model, photos } = body;
	return { prompt, size, seed, providerId, model, photos: parsePhotos(photos) };
}

/** Serves the image job: GET tells its state, POST starts one, DELETE cancels it. Each answers with the state. */
export function createImageJobEndpoint({ imageJob, isFromThisMac }) {
	return async function handleImageJobRequest(request, response) {
		if (!isFromThisMac(request)) return sendJson(response, 403, { error: "only programs on this Mac may connect" });
		if (request.method === "GET") return sendJson(response, 200, imageJob.getState());
		if (request.method === "DELETE") return sendJson(response, 200, await imageJob.cancel());
		if (request.method !== "POST") return response.writeHead(405, { allow: "GET, POST, DELETE" }).end();
		let imageRequest;
		try {
			imageRequest = await readImageRequest(request);
		} catch (error) {
			return sendJson(response, 400, { error: error.message });
		}
		if (imageJob.isRunning()) return sendJson(response, 409, { error: "another image is being made" });
		console.log(`${new Date().toISOString()} POST /images/job`);
		return sendJson(response, 202, imageJob.start(imageRequest));
	};
}
