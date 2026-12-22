import assert from "node:assert/strict";
import { test } from "node:test";
import { fetchProviderModelIds, fetchProviderModels } from "./provider-models.mjs";

const ollama = { id: "ollama", name: "Ollama", baseUrl: "http://127.0.0.1:11434/" };

test("model ids come back sorted from the provider's /v1/models", async () => {
	const fetch = async () => Response.json({ data: [{ id: "qwen3" }, { id: "gemma4:31b" }, { object: "model" }] });
	assert.deepEqual(await fetchProviderModelIds(ollama, { fetch }), ["gemma4:31b", "qwen3"]);
});

test("the request goes to /v1/models and carries the key only when there is one", async () => {
	const requests = [];
	const fetch = async (url, options) => {
		requests.push({ url, headers: options.headers });
		return Response.json({ data: [] });
	};
	await fetchProviderModelIds(ollama, { fetch });
	await fetchProviderModelIds(ollama, { fetch, apiKey: "k" });
	assert.deepEqual(requests, [
		{ url: "http://127.0.0.1:11434/v1/models", headers: {} },
		{ url: "http://127.0.0.1:11434/v1/models", headers: { authorization: "Bearer k" } },
	]);
});

test("a provider that is not running is named with its address", async () => {
	const fetch = async () => {
		throw Object.assign(new Error("fetch failed"), { cause: { code: "ECONNREFUSED" } });
	};
	await assert.rejects(fetchProviderModelIds(ollama, { fetch }), /Ollama nie odpowiada pod .*11434.*ECONNREFUSED/);
});

test("an error status and an answer without a model list are refused", async () => {
	await assert.rejects(fetchProviderModelIds(ollama, { fetch: async () => new Response("", { status: 401 }) }), /401/);
	await assert.rejects(fetchProviderModelIds(ollama, { fetch: async () => Response.json({ models: [] }) }), /listy modeli/);
});

const omlx = { id: "omlx", name: "oMLX", kind: "omlx", baseUrl: "http://127.0.0.1:8099" };

function createOmlxFetch({ isAdminUp = true } = {}) {
	const requests = [];
	const fetch = async (url, options = {}) => {
		requests.push({ url, cookie: options.headers?.cookie });
		if (url.endsWith("/v1/models")) return Response.json({ data: [{ id: "chat" }, { id: "draft" }, { id: "voice" }, { id: "vectors" }] });
		if (!isAdminUp) return new Response("", { status: 500 });
		if (url.endsWith("/admin/api/login")) return new Response("{}", { headers: { "set-cookie": "session=abc; Path=/; HttpOnly" } });
		return Response.json({
			models: [
				{ id: "chat", engine_type: "vlm", is_helper: false, estimated_size: 51_000_000_000, loaded: true },
				{ id: "draft", engine_type: "batched", is_helper: true },
				{ id: "voice", engine_type: "audio_tts", estimated_size: 2_000_000_000, loaded: false },
				{ id: "vectors", engine_type: "embedding" },
			],
		});
	};
	return { fetch, requests };
}

test("oMLX helper models are left out, speech and embeddings cannot chat, and size and loaded state come along", async () => {
	const { fetch, requests } = createOmlxFetch();
	const models = await fetchProviderModels(omlx, { apiKey: "k", fetch });
	assert.deepEqual(models, [
		{ id: "chat", canChat: true, sizeBytes: 51_000_000_000, isLoaded: true },
		{ id: "vectors", canChat: false, engineType: "embedding" },
		{ id: "voice", canChat: false, engineType: "audio_tts", sizeBytes: 2_000_000_000, isLoaded: false },
	]);
	assert.equal(requests.at(-1).cookie, "session=abc");
});

test("when the oMLX admin API fails every model still shows as a chat model", async () => {
	const models = await fetchProviderModels(omlx, { apiKey: "k", fetch: createOmlxFetch({ isAdminUp: false }).fetch });
	assert.ok(models.every((model) => model.canChat));
});

test("other providers are listed without asking an admin API", async () => {
	const { fetch, requests } = createOmlxFetch();
	await fetchProviderModels({ ...ollama, kind: "ollama" }, { fetch });
	assert.deepEqual(requests.map((request) => request.url), ["http://127.0.0.1:11434/v1/models"]);
});
