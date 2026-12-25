import { findDrawingLimits } from "./image-size.mjs";
import { unknownTask, withChosenTasks } from "./model-tasks.mjs";

const requestTimeoutMs = 5000;

/** `code` is `noAnswer`, `badStatus` or `noList`. */
export class ModelListError extends Error {
	constructor(code, params, message) {
		super(message);
		this.code = code;
		this.params = params;
	}
}

async function fetchList(provider, { path, listName, apiKey, fetch, signal }) {
	const url = `${provider.baseUrl.replace(/\/$/, "")}${path}`;
	let response;
	try {
		response = await fetch(url, {
			headers: apiKey ? { authorization: `Bearer ${apiKey}` } : {},
			signal: AbortSignal.any([AbortSignal.timeout(requestTimeoutMs), ...(signal ? [signal] : [])]),
		});
	} catch (error) {
		const reason = error.cause?.code ?? error.message;
		throw new ModelListError("noAnswer", { reason }, reason);
	}
	if (!response.ok) throw new ModelListError("badStatus", { status: response.status, url }, `HTTP ${response.status}`);
	const list = (await response.json().catch(() => undefined))?.[listName];
	if (!Array.isArray(list)) throw new ModelListError("noList", {}, "no model list");
	return list;
}

const fetchOpenAiList = async (provider, options) =>
	(await fetchList(provider, { ...options, path: "/v1/models", listName: "data" })).filter((model) => typeof model?.id === "string" && model.id !== "");

const omlxTasksByType = {
	llm: ["chat"],
	vlm: ["chat"],
	embedding: ["embedding"],
	audio_stt: ["speechToText"],
	audio_tts: ["textToSpeech"],
	audio_sts: [],
	reranker: [],
	decision: [],
	markitdown: [],
};

// Only a model that says so can edit: without the word a provider would get photos it has no use for.
function listOmlxImageTasks(tasks) {
	const names = Array.isArray(tasks) && tasks.length > 0 ? tasks : ["generation"];
	return [...(names.includes("generation") ? ["textToImage"] : []), ...(names.includes("edit") ? ["imageToImage"] : [])];
}

function describeOmlxModel({ id, model_type: modelType, engine_type: engineType, tasks, image_limits: imageLimits }) {
	if (modelType === "image" || engineType === "image") {
		const drawingLimits = findDrawingLimits(imageLimits);
		return { id, tasks: listOmlxImageTasks(tasks), ...(drawingLimits && { drawingLimits }) };
	}
	return { id, tasks: Object.hasOwn(omlxTasksByType, modelType) ? omlxTasksByType[modelType] : [unknownTask] };
}

const fetchOmlxModels = async (provider, options) => (await fetchOpenAiList(provider, options)).map(describeOmlxModel);

function listOllamaTasks(capabilities) {
	if (!Array.isArray(capabilities) || capabilities.length === 0) return [unknownTask];
	// Ollama lists image models and answers 400 when one is asked for anything.
	if (capabilities.includes("image")) return [];
	const canComplete = capabilities.includes("completion");
	return [
		...(canComplete ? ["chat"] : []),
		...(canComplete && capabilities.includes("audio") ? ["speechToText"] : []),
		...(capabilities.includes("speech") ? ["textToSpeech"] : []),
		...(capabilities.includes("embedding") ? ["embedding"] : []),
	];
}

async function fetchOllamaModels(provider, options) {
	let models;
	try {
		models = await fetchList(provider, { ...options, path: "/api/tags", listName: "models" });
	} catch (error) {
		if (error.code === "noAnswer") throw error;
		return fetchOmlxModels(provider, options);
	}
	return models
		.map(({ model, name, capabilities }) => ({ id: model || name, tasks: listOllamaTasks(capabilities) }))
		.filter(({ id }) => typeof id === "string" && id !== "");
}

const lmStudioTasksByType = { llm: ["chat"], embedding: ["embedding"], decision: [] };

const isSameLmStudioModel = ({ key, loaded_instances: instances }, id) =>
	key === id || (typeof key === "string" && id.startsWith(`${key}@`)) || (Array.isArray(instances) && instances.some((instance) => instance?.id === id));

// The names come from /v1/models, which the requests go by, and an older server has no other list.
async function fetchLmStudioModels(provider, options) {
	const [models, describedModels] = await Promise.all([
		fetchOmlxModels(provider, options),
		fetchList(provider, { ...options, path: "/api/v1/models", listName: "models" }).catch(() => []),
	]);
	return models.map((model) => {
		const type = describedModels.filter(Boolean).find((candidate) => isSameLmStudioModel(candidate, model.id))?.type;
		return Object.hasOwn(lmStudioTasksByType, type) ? { ...model, tasks: lmStudioTasksByType[type] } : model;
	});
}

// Another server can be an oMLX under an address of its own, so its answer is read for the same fields.
const readersByKind = { omlx: fetchOmlxModels, ollama: fetchOllamaModels, lmstudio: fetchLmStudioModels, compatible: fetchOmlxModels };

/**
 * Asks a provider for its models, each as `{ id, tasks, drawingLimits?, canOwnerSetTasks? }`. `canOwnerSetTasks`
 * marks a model its provider says nothing about. Throws a `ModelListError`.
 */
export async function fetchReportedModels(provider, { apiKey, fetch, signal, chosenModelTasks }) {
	const models = await readersByKind[provider.kind](provider, { apiKey, fetch, signal });
	return models.map((model) => withChosenTasks(model, { providerId: provider.id, chosenModelTasks }));
}
