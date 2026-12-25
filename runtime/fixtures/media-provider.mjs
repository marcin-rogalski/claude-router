import http from "node:http";
import { createWav } from "./wav.mjs";

export const drawing = '<svg viewBox="0 0 10 10"><circle cx="5" cy="5" r="4"/></svg>';

const defaultModels = [
	{ id: "speaker", model_type: "audio_tts" },
	{ id: "listener", model_type: "audio_stt" },
	{ id: "writer", model_type: "llm" },
];

async function readBody(headers, bytes) {
	if (bytes.length === 0) return undefined;
	if (!headers["content-type"]?.startsWith("multipart/form-data")) return JSON.parse(bytes.toString("utf8"));
	const form = await new Response(bytes, { headers: { "content-type": headers["content-type"] } }).formData();
	const file = form.get("file");
	form.delete("file");
	return { ...Object.fromEntries(form), file: { name: file.name, type: file.type, bytes: Buffer.from(await file.arrayBuffer()) } };
}

/**
 * Starts a provider on this Mac that serves every media kind. `answers` replaces the answer of a path with a function
 * of the response, a path no answer is known for answers 404, and a path in `waitingPaths` is held in `held` until the test calls it.
 */
export async function startMediaProvider() {
	const provider = { requests: [] };
	provider.reset = () => {
		provider.requests.length = 0;
		Object.assign(provider, { models: defaultModels, answers: {}, waitingPaths: [], held: [], closedCount: 0 });
	};
	provider.reset();
	const sendJson = (response, body, status = 200) => {
		response.writeHead(status, { "content-type": "application/json" });
		response.end(JSON.stringify(body));
	};
	const answersByPath = {
		"/v1/models": (response) => sendJson(response, { data: provider.models }),
		"/v1/audio/voices": (response) => sendJson(response, { voices: ["anna", { id: "marek" }, 7] }),
		"/v1/audio/speech": (response) => response.writeHead(200, { "content-type": "audio/wav" }).end(createWav({ seconds: 2 })),
		"/v1/audio/transcriptions": (response) => sendJson(response, { text: " Dzień dobry. ", duration: 2 }),
		"/v1/messages": (response) => sendJson(response, { content: [{ type: "thinking", thinking: "<svg></svg>" }, { type: "text", text: `Here:\n\`\`\`svg\n${drawing}\n\`\`\`` }], stop_reason: "end_turn" }),
	};
	provider.server = http.createServer((request, response) => {
		const chunks = [];
		request.on("data", (chunk) => chunks.push(chunk));
		request.on("end", async () => {
			const { pathname, search } = new URL(request.url, "http://stub");
			provider.requests.push({ path: pathname, search, headers: request.headers, body: await readBody(request.headers, Buffer.concat(chunks)) });
			const sendNotFound = () => sendJson(response, { error: { message: "Not Found" } }, 404);
			const answer = () => (provider.answers[pathname] ?? answersByPath[pathname] ?? sendNotFound)(response, sendJson);
			if (!provider.waitingPaths.includes(pathname)) return answer();
			provider.held.push(answer);
			response.on("close", () => (provider.closedCount += 1));
		});
	});
	await new Promise((resolve) => provider.server.listen(0, "127.0.0.1", resolve));
	provider.port = provider.server.address().port;
	provider.listRequests = (path) => provider.requests.filter((request) => request.path === path);
	provider.createRoutes = (changes) => ({
		providers: [{ id: "omlx", name: "oMLX", kind: "omlx", baseUrl: `http://127.0.0.1:${provider.port}` }],
		defaultProviderId: "omlx",
		providerIdsByModel: {},
		...changes,
	});
	return provider;
}

export async function waitFor(find) {
	for (let attempt = 0; attempt < 300; attempt += 1) {
		const found = await find();
		if (found) return found;
		await new Promise((resolve) => setTimeout(resolve, 10));
	}
	throw new Error("the condition never became true");
}
