import { assertAudioFileIsValid, maxAudioBytes } from "./audio-files.mjs";
import { readBody, sendJson } from "./local-requests.mjs";
import { findMediaKind } from "./media-kinds.mjs";

export const studioJobsPath = "/studio/jobs/";
const maxTextRequestBytes = 1024 ** 2;
// Base64 takes a third more than the recording in it.
const maxAudioRequestBytes = Math.ceil((maxAudioBytes * 4) / 3) + maxTextRequestBytes;

function parseAudioFile({ path, base64 }) {
	if (typeof path !== "string" || typeof base64 !== "string") throw new Error("audioFile needs a path and base64");
	const audioFile = { path, bytes: Buffer.from(base64, "base64") };
	assertAudioFileIsValid(audioFile);
	return audioFile;
}

async function readJobRequest(request, kind) {
	const hasAudioFile = kind.fields.includes("audioFile");
	const body = JSON.parse(await readBody(request, { maxBytes: hasAudioFile ? maxAudioRequestBytes : maxTextRequestBytes }));
	if (typeof body !== "object" || body === null) throw new Error("the body is not a JSON object");
	const { text, voice, providerId, model, audioFile } = body;
	return { text, voice, providerId, model, ...(hasAudioFile && audioFile && { audioFile: parseAudioFile(audioFile) }) };
}

/** Serves one job for each media kind at `/studio/jobs/<kind>`: GET tells its state, POST starts one, DELETE cancels it. */
export function createStudioJobsEndpoint({ jobsByKind, isFromThisMac }) {
	return async function handleStudioJobRequest(request, response) {
		if (!isFromThisMac(request)) return sendJson(response, 403, { error: "only programs on this Mac may connect" });
		const kind = findMediaKind(request.url.slice(studioJobsPath.length));
		if (!kind) return sendJson(response, 404, { error: "there is no such media kind" });
		const job = jobsByKind[kind.id];
		if (request.method === "GET") return sendJson(response, 200, job.getState());
		if (request.method === "DELETE") return sendJson(response, 200, await job.cancel());
		if (request.method !== "POST") return response.writeHead(405, { allow: "GET, POST, DELETE" }).end();
		let input;
		try {
			input = await readJobRequest(request, kind);
		} catch (error) {
			return sendJson(response, 400, { error: error.message });
		}
		if (job.isRunning()) return sendJson(response, 409, { error: "another job of this kind is running" });
		console.log(`${new Date().toISOString()} POST ${studioJobsPath}${kind.id}`);
		const { audioFile, ...state } = input;
		return sendJson(response, 202, job.start({ ...state, ...(audioFile && { sourcePath: audioFile.path }) }, input));
	};
}
