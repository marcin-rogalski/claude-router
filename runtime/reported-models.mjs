import { setTimeout as waitMs } from "node:timers/promises";
import { findDrawingLimits } from "./image-size.mjs";
import { unknownTask, withChosenTasks } from "./model-tasks.mjs";

export const modelListTimeoutMs = 5000;
// What marks the helpers comes with the list, so waiting much longer for it would only slow every answer.
const helperListExtraMs = 500;

/** `code` is `noAnswer`, `badStatus` or `noList`. `isTooSlow` marks a provider that is there and did not answer in time. */
export class ModelListError extends Error {
	constructor(code, params, message, { isTooSlow = false } = {}) {
		super(message);
		this.code = code;
		this.params = params;
		this.isTooSlow = isTooSlow;
	}
}

async function fetchList(provider, { path, listName, apiKey, fetch, signal, redirect }) {
	const url = `${provider.baseUrl.replace(/\/$/, "")}${path}`;
	const timeoutSignal = AbortSignal.timeout(modelListTimeoutMs);
	const createNoAnswerError = (reason) => new ModelListError("noAnswer", { reason }, reason, { isTooSlow: timeoutSignal.aborted });
	let response;
	try {
		response = await fetch(url, {
			headers: apiKey ? { authorization: `Bearer ${apiKey}` } : {},
			signal: AbortSignal.any([timeoutSignal, ...(signal ? [signal] : [])]),
			...(redirect && { redirect }),
		});
	} catch (error) {
		throw createNoAnswerError(error.cause?.code ?? error.message);
	}
	if (!response.ok) throw new ModelListError("badStatus", { status: response.status, url }, `HTTP ${response.status}`);
	const body = await response.json().catch(() => undefined);
	if (body === undefined && timeoutSignal.aborted) throw createNoAnswerError(timeoutSignal.reason.message);
	const list = body?.[listName];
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

const listOmlxNames = ({ id, model_alias: alias, additional_aliases: otherAliases }) => [id, alias, ...(Array.isArray(otherAliases) ? otherAliases : [])];

/** The names of the models that only speed up another model. None when the server does not say in time. */
async function listOmlxHelperNames(provider, { modelsAnswer, ...options }) {
	const controller = new AbortController();
	const signal = AbortSignal.any([controller.signal, ...(options.signal ? [options.signal] : [])]);
	const stopWaiting = () => waitMs(helperListExtraMs, undefined, { signal: controller.signal });
	try {
		const statuses = await Promise.race([
			fetchList(provider, { ...options, signal, path: "/v1/models/status", listName: "models", redirect: "error" }),
			modelsAnswer.then(stopWaiting).then(() => []),
		]);
		return new Set(statuses.filter((status) => status?.is_helper === true).flatMap(listOmlxNames));
	} catch {
		return new Set();
	} finally {
		controller.abort();
	}
}

/** Reads the models of an oMLX without what they can do for the ones that only help another model. */
async function fetchOmlxModelsWithHelpers(provider, options) {
	const modelsAnswer = fetchOmlxModels(provider, options);
	const [models, helperNames] = await Promise.all([modelsAnswer, listOmlxHelperNames(provider, { ...options, modelsAnswer })]);
	return models.map((model) => (helperNames.has(model.id) ? { ...model, tasks: [] } : model));
}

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
		.map(({ model, name, capabilities, remote_host: remoteHost }) => ({ id: model || name, tasks: listOllamaTasks(capabilities), ...(remoteHost && { isRemote: true }) }))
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
 * Asks a provider for its models. `canOwnerSetTasks` marks one its provider says nothing about, and `isRemote` one that
 * runs on another computer. With `findsHelpers` an oMLX is also asked which models only help another one, and those have
 * no tasks. Throws a `ModelListError`.
 * @returns {Promise<{ id: string, tasks: string[], drawingLimits?: object, canOwnerSetTasks?: true, isRemote?: true }[]>}
 */
export async function fetchReportedModels(provider, { apiKey, fetch, signal, chosenModelTasks, findsHelpers = false }) {
	const fetchModels = findsHelpers && provider.kind === "omlx" ? fetchOmlxModelsWithHelpers : readersByKind[provider.kind];
	const models = await fetchModels(provider, { apiKey, fetch, signal });
	return models.map((model) => withChosenTasks(model, { providerId: provider.id, chosenModelTasks }));
}
