import assert from "node:assert/strict";
import { test } from "node:test";
import { inspect } from "node:util";
import { canChat } from "./model-tasks.mjs";
import { fetchReportedModels } from "./reported-models.mjs";

const createProvider = (kind) => ({ id: kind, name: kind, kind, baseUrl: "http://127.0.0.1:1/" });

/** `answers` holds a body by path. A path that is not there answers 404. */
function createFetch(answers) {
	const paths = [];
	const fetch = async (url) => {
		const { pathname } = new URL(url);
		paths.push(pathname);
		return pathname in answers ? Response.json(answers[pathname]) : new Response("", { status: 404 });
	};
	return { fetch, paths };
}

async function listTasks(kind, answers, chosenModelTasks = []) {
	const { fetch, paths } = createFetch(answers);
	const models = await fetchReportedModels(createProvider(kind), { fetch, chosenModelTasks });
	return { tasksById: Object.fromEntries(models.map(({ id, tasks }) => [id, tasks])), models, paths };
}

test("oMLX types become tasks, and a type nobody knows stays unknown", async () => {
	const types = ["llm", "vlm", "embedding", "audio_stt", "audio_tts", "audio_sts", "reranker", "decision", "markitdown", "hologram"];
	const { tasksById } = await listTasks("omlx", { "/v1/models": { data: [...types.map((type) => ({ id: type, model_type: type })), { id: "nameOnly" }, { id: "painter", model_type: "image" }, { id: "both", model_type: "image", tasks: ["generation", "edit"] }] } });
	assert.deepEqual(tasksById, {
		llm: ["chat"],
		vlm: ["chat"],
		embedding: ["embedding"],
		audio_stt: ["speechToText"],
		audio_tts: ["textToSpeech"],
		audio_sts: [],
		reranker: [],
		decision: [],
		markitdown: [],
		hologram: ["unknown"],
		nameOnly: ["unknown"],
		painter: ["textToImage"],
		both: ["textToImage", "imageToImage"],
	});
});

test("Ollama capabilities become tasks, and an image model gets none because the server refuses it", async () => {
	const { tasksById, paths } = await listTasks("ollama", {
		"/api/tags": {
			models: [
				{ name: "chat", capabilities: ["completion", "tools", "vision"] },
				{ name: "listener", capabilities: ["completion", "audio"] },
				{ name: "vectors", capabilities: ["embedding"] },
				{ name: "phonon", capabilities: ["speech"] },
				{ name: "painter", capabilities: ["image"] },
				{ name: "judge", capabilities: ["decision", "audio"] },
				{ name: "shown", model: "asked", capabilities: ["completion"] },
				{ name: "bare" },
			],
		},
	});
	assert.deepEqual(tasksById, { chat: ["chat"], listener: ["chat", "speechToText"], vectors: ["embedding"], phonon: ["textToSpeech"], painter: [], judge: [], asked: ["chat"], bare: ["unknown"] });
	assert.deepEqual(paths, ["/api/tags"]);
});

test("an Ollama that has no /api/tags still lists its models, and each may chat", async () => {
	const { models, paths } = await listTasks("ollama", { "/v1/models": { data: [{ id: "old" }] } });
	assert.deepEqual(models, [{ id: "old", tasks: ["unknown"], canOwnerSetTasks: true }]);
	assert.equal(models.every(canChat), true);
	assert.deepEqual(paths, ["/api/tags", "/v1/models"]);
});

test("LM Studio types reach the names of /v1/models, by key, by variant and by loaded instance", async () => {
	const { tasksById } = await listTasks("lmstudio", {
		"/v1/models": { data: [{ id: "qwen" }, { id: "nomic" }, { id: "judge" }, { id: "my-copy" }, { id: "gemma@q4" }, { id: "stranger" }] },
		"/api/v1/models": {
			models: [
				{ key: "qwen", type: "llm", loaded_instances: [] },
				{ key: "nomic", type: "embedding" },
				{ key: "judge", type: "decision" },
				{ key: "llama", type: "llm", loaded_instances: [{ id: "my-copy" }] },
				{ key: "gemma", type: "llm" },
				null,
			],
		},
	});
	assert.deepEqual(tasksById, { qwen: ["chat"], nomic: ["embedding"], judge: [], "my-copy": ["chat"], "gemma@q4": ["chat"], stranger: ["unknown"] });
});

test("an LM Studio without its own list keeps every model for chat", async () => {
	const { models } = await listTasks("lmstudio", { "/v1/models": { data: [{ id: "qwen" }] } });
	assert.deepEqual(models.map(canChat), [true]);
});

test("the owner's choice describes a model its provider does not, and never one that it does", async () => {
	const answers = { "/v1/models": { data: [{ id: "named" }, { id: "typed", model_type: "llm" }] } };
	const chosen = [
		{ providerId: "compatible", model: "named", tasks: ["textToSpeech"] },
		{ providerId: "compatible", model: "typed", tasks: ["textToSpeech"] },
	];
	const { models } = await listTasks("compatible", answers, chosen);
	assert.deepEqual(models, [
		{ id: "named", tasks: ["textToSpeech"], canOwnerSetTasks: true },
		{ id: "typed", tasks: ["chat"] },
	]);
	const { tasksById } = await listTasks("compatible", answers, chosen.map((choice) => ({ ...choice, providerId: "another" })));
	assert.deepEqual(tasksById.named, ["unknown"]);
});

test("a provider that is down says so once, without a second question", async () => {
	let callCount = 0;
	const fetch = async () => {
		callCount += 1;
		throw Object.assign(new Error("fetch failed"), { cause: { code: "ECONNREFUSED" } });
	};
	await assert.rejects(fetchReportedModels(createProvider("ollama"), { fetch, chosenModelTasks: [] }), { code: "noAnswer", message: "ECONNREFUSED" });
	assert.equal(callCount, 1);
});

test("only an oMLX is asked which models are helpers, and only on request", async () => {
	const answers = { "/v1/models": { data: [{ id: "a" }] }, "/api/tags": { models: [{ name: "a" }] }, "/api/v1/models": { models: [] }, "/v1/models/status": { models: [{ id: "a", is_helper: true }] } };
	for (const kind of ["omlx", "ollama", "lmstudio", "compatible"]) {
		for (const findsHelpers of [true, false]) {
			const { fetch, paths } = createFetch(answers);
			const [model] = await fetchReportedModels(createProvider(kind), { fetch, chosenModelTasks: [], findsHelpers });
			const isAsked = kind === "omlx" && findsHelpers;
			assert.deepEqual([paths.includes("/v1/models/status"), model.tasks], [isAsked, isAsked ? [] : ["unknown"]], kind);
		}
	}
});

test("without a usable answer about helpers the list stays as it is, comes soon, and the key is not told", async (t) => {
	const written = [];
	for (const name of ["log", "warn", "error"]) t.mock.method(console, name, (...values) => written.push(...values));
	const refusals = {
		missing: () => new Response("", { status: 404 }),
		refused: () => Response.json({ detail: "bad key sk-secret" }, { status: 401 }),
		"not JSON": () => new Response("<html>"),
		"another shape": () => Response.json({ models: { a: 1 } }),
		odd: () => Response.json({ models: [null, 7, { is_helper: "yes", id: "a" }, { is_helper: true }] }),
		broken: () => Promise.reject(new Error("sk-secret")),
		silent: (signal) => new Promise((_resolve, reject) => signal.addEventListener("abort", () => reject(signal.reason))),
	};
	for (const [name, answer] of Object.entries(refusals)) {
		const fetch = async (url, { signal }) => (url.endsWith("/status") ? answer(signal) : Response.json({ data: [{ id: "a", model_type: "llm" }] }));
		const startedAtMs = Date.now();
		assert.deepEqual(await fetchReportedModels(createProvider("omlx"), { apiKey: "sk-secret", fetch, chosenModelTasks: [], findsHelpers: true }), [{ id: "a", tasks: ["chat"] }], name);
		assert.ok(Date.now() - startedAtMs < 2000, name);
	}
	const fetch = async (url) => (url.endsWith("/status") ? Response.json({ models: [] }) : new Response("", { status: 500 }));
	await assert.rejects(fetchReportedModels(createProvider("omlx"), { apiKey: "sk-secret", fetch, chosenModelTasks: [], findsHelpers: true }), (error) => error.code === "badStatus" && !inspect(error).includes("sk-secret"));
	assert.ok(!inspect(written, { depth: null, maxStringLength: null }).includes("sk-secret"));
});

test("a server that sends the start of its list and then nothing is too slow, not without a list", async (t) => {
	t.mock.method(AbortSignal, "timeout", () => AbortSignal.abort(new Error("too late")));
	const fetch = async () => ({ ok: true, json: () => Promise.reject(new Error("aborted")) });
	await assert.rejects(fetchReportedModels(createProvider("omlx"), { fetch, chosenModelTasks: [] }), { code: "noAnswer", isTooSlow: true });
});
