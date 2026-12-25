import { canChat, canMakeOrEditImages, hasTask } from "./runtime/model-tasks.mjs";
import { ModelListError, fetchReportedModels } from "./runtime/reported-models.mjs";

const requestTimeoutMs = 5000;
const nonChatEngineTypes = new Set(["audio_stt", "audio_tts", "embedding", "audio_sts", "reranker", "decision", "image"]);

function trimBaseUrl(provider) {
	return provider.baseUrl.replace(/\/$/, "");
}

async function fetchModels(provider, { apiKey, fetch, translate, chosenModelTasks }) {
	try {
		const models = await fetchReportedModels(provider, { apiKey, fetch, chosenModelTasks });
		return models.sort((left, right) => left.id.localeCompare(right.id));
	} catch (error) {
		if (!(error instanceof ModelListError)) throw error;
		throw new Error(translate(`catalog.${error.code}`, { provider: provider.name, address: provider.baseUrl, ...error.params }));
	}
}

function isOmlxHelper(model) {
	return model?.is_helper === true || model?.is_dflash_draft === true;
}

function isOmlxChatModel(model) {
	return !nonChatEngineTypes.has(model?.engine_type);
}

function describeOmlxModel(model) {
	const details = {};
	if (Number.isFinite(model?.estimated_size)) details.sizeBytes = model.estimated_size;
	if (typeof model?.loaded === "boolean") details.isLoaded = model.loaded;
	return details;
}

// Only the oMLX admin API tells helper and draft models from chat models, and gives size and load state.
async function fetchOmlxModelDetails(provider, { apiKey, fetch, translate }) {
	const login = await fetch(`${trimBaseUrl(provider)}/admin/api/login`, {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({ api_key: apiKey }),
		signal: AbortSignal.timeout(requestTimeoutMs),
	});
	if (!login.ok) throw new Error(translate("catalog.omlxLogin", { status: login.status }));
	const cookie = login.headers.getSetCookie().map((header) => header.split(";")[0]).join("; ");
	const response = await fetch(`${trimBaseUrl(provider)}/admin/api/models`, {
		headers: { cookie },
		signal: AbortSignal.timeout(requestTimeoutMs),
	});
	if (!response.ok) throw new Error(translate("catalog.omlxModels", { status: response.status }));
	const models = (await response.json())?.models ?? [];
	return {
		helperIds: new Set(models.filter(isOmlxHelper).map((model) => model.id)),
		detailsById: new Map(models.filter(isOmlxChatModel).map((model) => [model.id, describeOmlxModel(model)])),
	};
}

async function filterOmlxChatModels(provider, { chatModels, apiKey, fetch, translate }) {
	if (!apiKey) throw new Error(translate("catalog.omlxNoKey", { provider: provider.name }));
	let details;
	try {
		details = await fetchOmlxModelDetails(provider, { apiKey, fetch, translate });
	} catch (error) {
		throw new Error(translate("catalog.omlxFilterFailed", { provider: provider.name, reason: error.cause?.code ?? error.message }));
	}
	return chatModels.filter(({ id }) => details.detailsById.has(id) && !details.helperIds.has(id)).map(({ id }) => ({ id, tasks: ["chat"], ...details.detailsById.get(id) }));
}

const canMakeMedia = (model) => canMakeOrEditImages(model) || hasTask(model, "textToSpeech") || hasTask(model, "speechToText");

/**
 * The models of one provider with what each can do, by name. `chatModelsError` says why the chat models are missing
 * while the models for images and audio are there.
 */
export async function fetchProviderCatalog(provider, { apiKey, fetch, translate, chosenModelTasks = [] }) {
	const models = await fetchModels(provider, { apiKey, fetch, translate, chosenModelTasks });
	if (provider.kind !== "omlx") return { models };
	const otherModels = models.filter((model) => !canChat(model));
	try {
		const chatModels = await filterOmlxChatModels(provider, { chatModels: models.filter(canChat), apiKey, fetch, translate });
		return { models: [...chatModels, ...otherModels] };
	} catch (error) {
		if (!otherModels.some(canMakeMedia)) throw error;
		return { models: otherModels, chatModelsError: error.message };
	}
}
