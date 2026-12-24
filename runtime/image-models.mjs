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

async function fetchProviderImageModels(provider, { findApiKey, fetch, signal }) {
	const apiKey = findApiKey(provider);
	const response = await fetch(`${provider.baseUrl.replace(/\/$/, "")}/v1/models`, {
		headers: apiKey ? { authorization: `Bearer ${apiKey}` } : {},
		signal: AbortSignal.any([AbortSignal.timeout(requestTimeoutMs), ...(signal ? [signal] : [])]),
	});
	if (!response.ok) throw new Error(`HTTP ${response.status}`);
	const reportedModels = (await response.json())?.data;
	if (!Array.isArray(reportedModels)) throw new Error("no model list");
	return reportedModels.filter((model) => typeof model?.id === "string" && canGenerateImages(model)).map((model) => ({ model: model.id, provider, drawingLimits: findDrawingLimits(model.image_limits) }));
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

/** The model the owner chose or, when nothing is chosen, the only one there is. */
export function findDefaultImageModel(imageModels, { defaultModel }) {
	if (defaultModel === undefined) return imageModels.length === 1 ? imageModels[0] : undefined;
	return imageModels.find(({ model, provider }) => model === defaultModel.model && provider.id === defaultModel.providerId);
}
