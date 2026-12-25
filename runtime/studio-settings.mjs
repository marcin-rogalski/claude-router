import { mediaKinds } from "./media-kinds.mjs";
import { modelTasks } from "./model-tasks.mjs";
import { ProviderError } from "./provider-error.mjs";

/**
 * What the owner chose for the Studio, apart from the image settings. It has a file of its own, because a version
 * that does not know a field drops it from the other files.
 * @typedef {{ providerId: string, model: string }} ModelRef
 * @typedef {{
 *   chosenModelTasks: import("./model-tasks.mjs").ChosenModelTasks[],
 *   defaultModels: Partial<Record<import("./media-kinds.mjs").MediaKindId, ModelRef>>,
 * }} StudioSettings
 */

/** @returns {StudioSettings} */
export function createDefaultStudioSettings() {
	return { chosenModelTasks: [], defaultModels: {} };
}

const isSameModel = (left, right) => left.providerId === right.providerId && left.model === right.model;

const areModelTasks = (tasks) => Array.isArray(tasks) && tasks.length > 0 && tasks.every((task) => modelTasks.includes(task));

const isModelOf = (providers, { providerId, model }) => typeof model === "string" && model !== "" && providers.some((provider) => provider.id === providerId);

function listValidModelTasks(saved, providers) {
	const valid = [];
	for (const { providerId, model, tasks } of Array.isArray(saved) ? saved.filter(Boolean) : []) {
		if (!isModelOf(providers, { providerId, model }) || !areModelTasks(tasks) || valid.some((chosen) => isSameModel(chosen, { providerId, model }))) continue;
		valid.push({ providerId, model, tasks: [...new Set(tasks)] });
	}
	return valid;
}

function findValidDefaultModels(saved, providers) {
	const valid = mediaKinds.map(({ id }) => [id, saved?.[id]]).filter(([, chosen]) => chosen && isModelOf(providers, chosen));
	return Object.fromEntries(valid.map(([id, { providerId, model }]) => [id, { providerId, model }]));
}

/** @returns {StudioSettings} */
export function findValidStudioSettings(saved, providers) {
	return { chosenModelTasks: listValidModelTasks(saved?.chosenModelTasks, providers), defaultModels: findValidDefaultModels(saved?.defaultModels, providers) };
}

/** Without `tasks` the model goes back to being unknown. */
export function setModelTasks(settings, { providerId, model, tasks }) {
	if (tasks !== undefined && !areModelTasks(tasks)) throw new ProviderError("invalidModelTasks", { model });
	const others = settings.chosenModelTasks.filter((chosen) => !isSameModel(chosen, { providerId, model }));
	return { ...settings, chosenModelTasks: tasks === undefined ? others : [...others, { providerId, model, tasks }] };
}

/** The model that makes this kind when nobody names one. */
export function setDefaultMediaModel(settings, { kindId, providerId, model }) {
	return { ...settings, defaultModels: { ...settings.defaultModels, [kindId]: { providerId, model } } };
}

export function removeProviderStudioSettings(settings, providerId) {
	return {
		chosenModelTasks: settings.chosenModelTasks.filter((chosen) => chosen.providerId !== providerId),
		defaultModels: Object.fromEntries(Object.entries(settings.defaultModels).filter(([, chosen]) => chosen.providerId !== providerId)),
	};
}
