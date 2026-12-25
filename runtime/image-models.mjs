import { findDrawingLimits } from "./image-size.mjs";

const requestTimeoutMs = 5000;

/** Reads one entry of a provider's /v1/models. An image model cannot chat, whatever it can do with images. */
export function isImageModel(reportedModel) {
	return reportedModel?.model_type === "image" || reportedModel?.engine_type === "image";
}

export function canGenerateImages(reportedModel) {
	if (!isImageModel(reportedModel)) return false;
	const { tasks } = reportedModel;
	return !Array.isArray(tasks) || tasks.length === 0 || tasks.includes("generation");
}

/** Only a model that says so can edit: without the word a provider would get photos it has no use for. */
export function canEditImages(reportedModel) {
	return isImageModel(reportedModel) && Array.isArray(reportedModel.tasks) && reportedModel.tasks.includes("edit");
}

async function fetchProviderImageModels(provider, { findApiKey, fetch, signal }) {
	const apiKey = findApiKey(provider);
	const response = await fetch(`${provider.baseUrl.replace(/\/$/, "")}/v1/models`, {
		headers: apiKey ? { authorization: `Bearer ${apiKey}` } : {},
		signal: AbortSignal.any([AbortSignal.timeout(requestTimeoutMs), ...(signal ? [signal] : [])]),
	});
	if (!response.ok) throw new Error(`HTTP ${response.status}`);
	const reportedModels = (await response.json())?.data;
	if (!Array.isArray(reportedModels)) throw new Error("no model list");
	return reportedModels
		.filter((model) => typeof model?.id === "string")
		.map((model) => ({ model: model.id, provider, drawingLimits: findDrawingLimits(model.image_limits), canGenerate: canGenerateImages(model), canEdit: canEditImages(model) }))
		.filter(({ canGenerate, canEdit }) => canGenerate || canEdit);
}

/** Asks every provider. One that fails is listed in `failures`, so its models are not reported as missing. */
export async function fetchImageCatalog(routes, { findApiKey, fetch, signal }) {
	const isDefault = (provider) => provider.id === routes.defaultProviderId;
	const providers = [...routes.providers].sort((left, right) => Number(isDefault(right)) - Number(isDefault(left)));
	const imageModels = [];
	const failures = [];
	const answers = await Promise.allSettled(providers.map((provider) => fetchProviderImageModels(provider, { findApiKey, fetch, signal })));
	answers.forEach((answer, index) => {
		if (answer.status === "fulfilled") imageModels.push(...answer.value);
		else failures.push({ provider: providers[index], reason: answer.reason?.cause?.code ?? answer.reason?.message ?? String(answer.reason) });
	});
	return { imageModels, failures };
}

const findModel = (imageModels, { providerId, model }) => imageModels.find((candidate) => candidate.model === model && candidate.provider.id === providerId);

/**
 * The model that edits when nobody names one: the default, else the next pinned one that can. `missingModel` is a pinned
 * one that comes first and is not offered now. It has no substitute, because photos would go to another provider.
 */
export function findDefaultEditingModel(imageModels, { defaultModel, pinnedModels }) {
	for (const pinned of defaultModel ? [defaultModel, ...pinnedModels] : pinnedModels) {
		const imageModel = findModel(imageModels, pinned);
		if (!imageModel) return { missingModel: pinned };
		if (imageModel.canEdit) return { imageModel };
	}
	return {};
}

/**
 * The model for a new image when nobody names one: the owner's default. When that one only edits it is the first
 * pinned model that can, and then the only one that can. A default that is not offered now has no substitute.
 */
export function findDefaultGeneratingModel(imageModels, { defaultModel, pinnedModels }) {
	const ableModels = imageModels.filter(({ canGenerate }) => canGenerate);
	const onlyAbleModel = ableModels.length === 1 ? ableModels[0] : undefined;
	if (defaultModel === undefined) return onlyAbleModel;
	if (!findModel(imageModels, defaultModel)) return undefined;
	const chosenModels = [defaultModel, ...pinnedModels].map((chosen) => findModel(ableModels, chosen));
	return chosenModels.find((imageModel) => imageModel !== undefined) ?? onlyAbleModel;
}
