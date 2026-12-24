import { readBody, sendJson } from "./local-requests.mjs";

async function readImageRequest(request) {
	const body = JSON.parse(await readBody(request));
	if (typeof body !== "object" || body === null) throw new Error("the body is not a JSON object");
	const { prompt, size, seed, providerId, model } = body;
	return { prompt, size, seed, providerId, model };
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
