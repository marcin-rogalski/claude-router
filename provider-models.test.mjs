import assert from "node:assert/strict";
import { test } from "node:test";
import { fetchProviderCatalog } from "./provider-models.mjs";
import { createTranslator } from "./runtime/i18n/translator.mjs";

const { translate } = createTranslator("pl");

const server = { id: "compatible", name: "Serwer", kind: "compatible", baseUrl: "http://127.0.0.1:11434/" };

test("model ids come back sorted from the provider's /v1/models", async () => {
	const fetch = async () => Response.json({ data: [{ id: "qwen3" }, { id: "gemma4:31b" }, { object: "model" }] });
	const { models } = await fetchProviderCatalog(server, { fetch, translate });
	assert.deepEqual(models.map(({ id }) => id), ["gemma4:31b", "qwen3"]);
});

test("the request goes to /v1/models and carries the key only when there is one", async () => {
	const requests = [];
	const fetch = async (url, options) => {
		requests.push({ url, headers: options.headers });
		return Response.json({ data: [] });
	};
	await fetchProviderCatalog(server, { fetch, translate });
	await fetchProviderCatalog(server, { fetch, apiKey: "k", translate });
	assert.deepEqual(requests, [
		{ url: "http://127.0.0.1:11434/v1/models", headers: {} },
		{ url: "http://127.0.0.1:11434/v1/models", headers: { authorization: "Bearer k" } },
	]);
});

test("a provider that is not running is named with its address", async () => {
	const fetch = async () => {
		throw Object.assign(new Error("fetch failed"), { cause: { code: "ECONNREFUSED" } });
	};
	await assert.rejects(fetchProviderCatalog(server, { fetch, translate }), /Serwer nie odpowiada pod .*11434.*ECONNREFUSED/);
});

test("an error status and an answer without a model list are refused", async () => {
	await assert.rejects(fetchProviderCatalog(server, { fetch: async () => new Response("", { status: 401 }), translate }), /401/);
	await assert.rejects(fetchProviderCatalog(server, { fetch: async () => Response.json({ models: [] }), translate }), /listy modeli/);
});

const omlx = { id: "omlx", name: "oMLX", kind: "omlx", baseUrl: "http://127.0.0.1:8099" };

function createOmlxFetch({ isAdminUp = true, imageModels = [] } = {}) {
	const requests = [];
	const fetch = async (url, options = {}) => {
		requests.push({ url, cookie: options.headers?.cookie });
		if (url.endsWith("/v1/models")) return Response.json({ data: [{ id: "chat" }, { id: "draft" }, { id: "voice" }, { id: "vectors" }, ...imageModels] });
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

test("oMLX helper, speech and embedding models are left out of the chat models, and size and loaded state come along", async () => {
	const { fetch, requests } = createOmlxFetch();
	const { models } = await fetchProviderCatalog(omlx, { apiKey: "k", fetch, translate });
	assert.deepEqual(models, [
		{ id: "chat", tasks: ["chat"], sizeBytes: 51_000_000_000, isLoaded: true },
	]);
	assert.equal(requests.at(-1).cookie, "session=abc");
});

test("when the oMLX admin API fails the provider fails and no helper model is listed", async () => {
	const { fetch } = createOmlxFetch({ isAdminUp: false });
	await assert.rejects(fetchProviderCatalog(omlx, { apiKey: "k", fetch, translate }), /oMLX: nie da się odfiltrować modeli pomocniczych .*500/);
});

test("when only the oMLX admin API fails, the image models stay and the chat list says why it is missing", async () => {
	const { fetch } = createOmlxFetch({ isAdminUp: false, imageModels: [{ id: "painter", model_type: "image", tasks: ["generation"] }] });
	const { chatModelsError, ...catalog } = await fetchProviderCatalog(omlx, { apiKey: "k", fetch, translate });
	assert.deepEqual(catalog, { models: [{ id: "painter", tasks: ["textToImage"] }] });
	assert.match(chatModelsError, /oMLX: nie da się odfiltrować modeli pomocniczych .*500/);
});

test("an oMLX provider without a key fails before any model is listed", async () => {
	const { fetch } = createOmlxFetch();
	await assert.rejects(fetchProviderCatalog(omlx, { fetch, translate }), /oMLX: brak klucza API/);
});

test("an oMLX model the admin API does not know is left out", async () => {
	const fetch = async (url) => {
		if (url.endsWith("/v1/models")) return Response.json({ data: [{ id: "chat" }, { id: "stranger" }] });
		if (url.endsWith("/admin/api/login")) return new Response("{}", { headers: { "set-cookie": "session=abc" } });
		return Response.json({ models: [{ id: "chat", engine_type: "vlm" }] });
	};
	assert.deepEqual((await fetchProviderCatalog(omlx, { apiKey: "k", fetch, translate })).models.map((model) => model.id), ["chat"]);
});

test("other providers are listed without asking an admin API", async () => {
	const { fetch, requests } = createOmlxFetch();
	await fetchProviderCatalog(server, { fetch, translate });
	assert.deepEqual(requests.map((request) => request.url), ["http://127.0.0.1:11434/v1/models"]);
});

test("oMLX image models come with their tasks, after the chat models", async () => {
	const imageModel = { id: "painter", model_type: "image", engine_type: "image", tasks: ["generation"] };
	const fetch = async (url) => {
		if (url.endsWith("/v1/models")) return Response.json({ data: [{ id: "chat", model_type: "vlm" }, imageModel] });
		if (url.endsWith("/admin/api/login")) return new Response("{}", { headers: { "set-cookie": "session=abc" } });
		return Response.json({ models: [{ id: "chat", engine_type: "vlm" }, imageModel] });
	};
	const catalog = await fetchProviderCatalog(omlx, { apiKey: "k", fetch, translate });
	assert.deepEqual(catalog, { models: [{ id: "chat", tasks: ["chat"] }, { id: "painter", tasks: ["textToImage"] }] });
});

test("an image model that only edits is an image model, and a name alone makes none", async () => {
	const reported = [{ id: "retoucher", model_type: "image", tasks: ["edit"] }, { id: "my-image-model" }];
	const catalog = await fetchProviderCatalog(server, { fetch: async () => Response.json({ data: reported }), translate });
	assert.deepEqual(catalog.models.map(({ id, tasks }) => [id, tasks]), [["my-image-model", ["unknown"]], ["retoucher", ["imageToImage"]]]);
});

test("the sizes a provider reports for an image model reach the panel, and damaged ones do not", async () => {
	const image_limits = { min_side: 256, max_side: 4096, max_pixels: 4_435_968, multiple_of: 16 };
	const reported = [{ id: "a-painter", model_type: "image", image_limits }, { id: "b-sketcher", model_type: "image", image_limits: { max_side: 4096 } }];
	const { models } = await fetchProviderCatalog(server, { fetch: async () => Response.json({ data: reported }), translate });
	assert.deepEqual(models, [{ id: "a-painter", tasks: ["textToImage"], drawingLimits: { minSidePx: 256, maxSidePx: 4096, maxAreaPx: 4_435_968, stepPx: 16 } }, { id: "b-sketcher", tasks: ["textToImage"] }]);
});

test("when the oMLX admin API fails, its speech models stay too", async () => {
	const { fetch } = createOmlxFetch({ isAdminUp: false, imageModels: [{ id: "speaker", model_type: "audio_tts" }] });
	const { models, chatModelsError } = await fetchProviderCatalog(omlx, { apiKey: "k", fetch, translate });
	assert.deepEqual(models, [{ id: "speaker", tasks: ["textToSpeech"] }]);
	assert.match(chatModelsError, /500/);
});
