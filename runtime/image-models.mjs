import { hasTask, canMakeOrEditImages } from "./model-tasks.mjs";
import { fetchReportedModels } from "./reported-models.mjs";

/** Asks every provider, the default one first. One that fails is listed in `failures`, so its models are not reported as missing. */
export async function fetchModelCatalog(routes, { findApiKey, fetch, signal }) {
	const isDefault = (provider) => provider.id === routes.defaultProviderId;
	const providers = [...routes.providers].sort((left, right) => Number(isDefault(right)) - Number(isDefault(left)));
	const { chosenModelTasks } = routes.studioSettings;
	const answers = await Promise.allSettled(providers.map(async (provider) => fetchReportedModels(provider, { apiKey: findApiKey(provider), fetch, signal, chosenModelTasks })));
	const models = [];
	const failures = [];
	answers.forEach((answer, index) => {
		const provider = providers[index];
		if (answer.status === "fulfilled") models.push(...answer.value.map(({ id, tasks, drawingLimits }) => ({ model: id, provider, tasks, drawingLimits })));
		else failures.push({ provider, reason: answer.reason?.message ?? String(answer.reason) });
	});
	return { models, failures };
}

export async function fetchImageCatalog(routes, options) {
	const { models, failures } = await fetchModelCatalog(routes, options);
	const imageModels = models
		.filter(canMakeOrEditImages)
		.map(({ tasks, ...model }) => ({ ...model, canGenerate: hasTask({ tasks }, "textToImage"), canEdit: hasTask({ tasks }, "imageToImage") }));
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
