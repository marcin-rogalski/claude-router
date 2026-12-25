import { findFileText, saveFileAtomically } from "./file-store.mjs";
import { addModelPickerOption, listModelPickerOptions, removeModelPickerOption, setModelPickerLabel } from "./model-picker.mjs";
import { getModelName } from "./model-names.mjs";
import { parseJsonFile } from "./runtime/json-file.mjs";
import { ProviderError } from "./runtime/provider-error.mjs";
import {
	addModelRoute,
	createDefaultProviderRoutes,
	findProvider,
	getProvider,
	isClaudeModel,
	parseProviderRoutes,
	removeModelRoute,
	serialiseImageSettings,
	serialiseProviderRoutes,
	serialiseStudioSettings,
} from "./runtime/providers.mjs";

const defaultIndent = "  ";
// The routes file may hold provider API keys, and only the owner's router reads it.
const ownerOnlyMode = 0o600;

function findSavedJson(path) {
	const text = findFileText(path);
	return text === undefined ? undefined : parseJsonFile(text, path);
}

export function getProviderRoutes(paths) {
	const text = findFileText(paths.providerRoutesPath);
	if (text === undefined) return createDefaultProviderRoutes(paths.homeDir);
	return parseProviderRoutes(text, findSavedJson(paths.imageSettingsPath), findSavedJson(paths.studioSettingsPath));
}

export function saveProviderRoutes(paths, routes) {
	saveFileAtomically(paths.providerRoutesPath, serialiseProviderRoutes(routes), { mode: ownerOnlyMode });
	// The routes go first: read with older image settings, their default model still wins.
	saveFileAtomically(paths.imageSettingsPath, serialiseImageSettings(routes.imageSettings), { mode: ownerOnlyMode });
	saveFileAtomically(paths.studioSettingsPath, serialiseStudioSettings(routes.studioSettings), { mode: ownerOnlyMode });
}

export function getClaudeSettings(paths) {
	const text = findFileText(paths.claudeSettingsPath);
	if (text === undefined) return { settings: {}, indent: defaultIndent, hasTrailingNewline: true };
	return {
		settings: parseJsonFile(text, paths.claudeSettingsPath),
		indent: text.match(/\n([ \t]+)"/)?.[1] ?? defaultIndent,
		hasTrailingNewline: text.endsWith("\n"),
	};
}

export function saveClaudeSettings(paths, { settings, indent, hasTrailingNewline }) {
	saveFileAtomically(paths.claudeSettingsPath, `${JSON.stringify(settings, null, indent)}${hasTrailingNewline ? "\n" : ""}`);
}

const createPickerLabel = (modelName, providerName) => `${modelName} (${providerName})`;

/**
 * Gives the picker entries the plugin wrote the label of the model's current name. An entry is the plugin's
 * when its label is exactly what the plugin wrote: the ID or the previous name, then the provider in brackets.
 * Any other label is the owner's and stays.
 */
export function relabelPinnedModels(paths, { previousNames, modelNames }) {
	const claudeSettings = getClaudeSettings(paths);
	const settings = listPinnedModels(paths)
		.filter((pinned) => pinned.providerId !== undefined)
		.reduce((current, pinned) => {
			const writtenLabels = [pinned.model, getModelName(previousNames, pinned.providerId, pinned.model)].map((name) => createPickerLabel(name, pinned.providerName));
			if (!writtenLabels.includes(pinned.label)) return current;
			return setModelPickerLabel(current, pinned.model, createPickerLabel(getModelName(modelNames, pinned.providerId, pinned.model), pinned.providerName));
		}, claudeSettings.settings);
	if (settings !== claudeSettings.settings) saveClaudeSettings(paths, { ...claudeSettings, settings });
}

export function listPinnedModels(paths) {
	const routes = getProviderRoutes(paths);
	return listModelPickerOptions(getClaudeSettings(paths).settings)
		.filter((option) => !isClaudeModel(option.model))
		.map((option) => {
			const provider = findProvider(routes, routes.providerIdsByModel[option.model] ?? routes.defaultProviderId);
			return { model: option.model, label: option.label ?? option.model, providerId: provider?.id, providerName: provider?.name };
		});
}

export function pinModel(paths, { providerId, model, modelName, translate }) {
	if (isClaudeModel(model)) throw new ProviderError("pinIsClaude", { model });
	const routes = getProviderRoutes(paths);
	const provider = getProvider(routes, providerId);
	// The route goes first: a picker entry without a route would send the model to the default provider.
	saveProviderRoutes(paths, addModelRoute(routes, { providerId, model }));
	const claudeSettings = getClaudeSettings(paths);
	const settings = addModelPickerOption(claudeSettings.settings, {
		model,
		label: createPickerLabel(modelName, provider.name),
		description: translate("pin.description", { provider: provider.name }),
	});
	if (settings !== claudeSettings.settings) saveClaudeSettings(paths, { ...claudeSettings, settings });
}

export function unpinModels(paths, models) {
	const claudeSettings = getClaudeSettings(paths);
	const settings = models.reduce(removeModelPickerOption, claudeSettings.settings);
	if (settings !== claudeSettings.settings) saveClaudeSettings(paths, { ...claudeSettings, settings });
	saveProviderRoutes(paths, models.reduce(removeModelRoute, getProviderRoutes(paths)));
}
