import { canEditImages, canGenerateImages, isImageModel } from "./runtime/image-models.mjs";
import { findDrawingLimits } from "./runtime/image-size.mjs";

const requestTimeoutMs = 5000;
const nonChatEngineTypes = new Set(["audio_stt", "audio_tts", "embedding", "reranker", "image"]);

function trimBaseUrl(provider) {
	return provider.baseUrl.replace(/\/$/, "");
}

async function fetchReportedModels(provider, { apiKey, fetch, translate }) {
	const url = `${trimBaseUrl(provider)}/v1/models`;
	let response;
	try {
		response = await fetch(url, {
			headers: apiKey ? { authorization: `Bearer ${apiKey}` } : {},
			signal: AbortSignal.timeout(requestTimeoutMs),
		});
	} catch (error) {
		throw new Error(translate("catalog.noAnswer", { provider: provider.name, address: provider.baseUrl, reason: error.cause?.code ?? error.message }));
	}
	if (!response.ok) throw new Error(translate("catalog.badStatus", { provider: provider.name, status: response.status, url }));
	const body = await response.json();
	if (!Array.isArray(body?.data)) throw new Error(translate("catalog.noList", { provider: provider.name }));
	return body.data
		.filter((model) => typeof model?.id === "string" && model.id.length > 0)
		.sort((left, right) => left.id.localeCompare(right.id));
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

// Only the oMLX admin API tells helper, draft, speech and embedding models from chat models, and gives size and load state.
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

async function fetchOmlxModels(provider, { ids, apiKey, fetch, translate }) {
	if (!apiKey) throw new Error(translate("catalog.omlxNoKey", { provider: provider.name }));
	let details;
	try {
		details = await fetchOmlxModelDetails(provider, { apiKey, fetch, translate });
	} catch (error) {
		throw new Error(translate("catalog.omlxFilterFailed", { provider: provider.name, reason: error.cause?.code ?? error.message }));
	}
	return ids
		.filter((id) => details.detailsById.has(id) && !details.helperIds.has(id))
		.map((id) => ({ id, ...details.detailsById.get(id) }));
}

/**
 * What one provider can do: the models that chat, and the models that make images and cannot chat.
 * `chatModelsError` says why the chat models are missing while the image models are there.
 */
export async function fetchProviderCatalog(provider, { apiKey, fetch, translate }) {
	const reportedModels = await fetchReportedModels(provider, { apiKey, fetch, translate });
	const ids = reportedModels.filter((model) => !isImageModel(model)).map((model) => model.id);
	const imageModels = reportedModels
		.map((model) => {
			const drawingLimits = findDrawingLimits(model.image_limits);
			return { id: model.id, canGenerate: canGenerateImages(model), canEdit: canEditImages(model), ...(drawingLimits && { drawingLimits }) };
		})
		.filter(({ canGenerate, canEdit }) => canGenerate || canEdit);
	const canGenerate = imageModels.length > 0;
	let models;
	try {
		models = provider.kind === "omlx" ? await fetchOmlxModels(provider, { ids, apiKey, fetch, translate }) : ids.map((id) => ({ id }));
	} catch (error) {
		if (!canGenerate) throw error;
		return { capabilities: { canChat: false, canGenerateImages: true }, models: [], imageModels, chatModelsError: error.message };
	}
	return { capabilities: { canChat: models.length > 0, canGenerateImages: canGenerate }, models, imageModels };
}
