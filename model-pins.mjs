import { findFileText, saveFileAtomically } from "./file-store.mjs";
import { addModelPickerOption, listModelPickerOptions, removeModelPickerOption } from "./model-picker.mjs";
import {
	addModelRoute,
	createDefaultProviderRoutes,
	findProvider,
	getProvider,
	isClaudeModel,
	parseProviderRoutes,
	removeModelRoute,
	serialiseProviderRoutes,
} from "./runtime/providers.mjs";

const defaultIndent = "  ";
// The routes file may hold provider API keys, and only the owner's router reads it.
const providerRoutesMode = 0o600;

export function getProviderRoutes(paths) {
	const text = findFileText(paths.providerRoutesPath);
	return text === undefined ? createDefaultProviderRoutes(paths.homeDir) : parseProviderRoutes(text);
}

export function saveProviderRoutes(paths, routes) {
	saveFileAtomically(paths.providerRoutesPath, serialiseProviderRoutes(routes), { mode: providerRoutesMode });
}

export function getClaudeSettings(paths) {
	const text = findFileText(paths.claudeSettingsPath);
	if (text === undefined) return { settings: {}, indent: defaultIndent, hasTrailingNewline: true };
	return {
		settings: JSON.parse(text),
		indent: text.match(/\n([ \t]+)"/)?.[1] ?? defaultIndent,
		hasTrailingNewline: text.endsWith("\n"),
	};
}

function saveClaudeSettings(paths, { settings, indent, hasTrailingNewline }) {
	saveFileAtomically(paths.claudeSettingsPath, `${JSON.stringify(settings, null, indent)}${hasTrailingNewline ? "\n" : ""}`);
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

export function pinModel(paths, { providerId, model }) {
	if (isClaudeModel(model)) throw new Error(`model ${model} zaczyna się od „claude”, więc router wysłałby go do Anthropic`);
	const routes = getProviderRoutes(paths);
	const provider = getProvider(routes, providerId);
	// The route goes first: a picker entry without a route would send the model to the default provider.
	saveProviderRoutes(paths, addModelRoute(routes, { providerId, model }));
	const claudeSettings = getClaudeSettings(paths);
	const settings = addModelPickerOption(claudeSettings.settings, {
		model,
		label: `${model} (${provider.name})`,
		description: `Model lokalny z ${provider.name}, przez claude-router.`,
	});
	if (settings !== claudeSettings.settings) saveClaudeSettings(paths, { ...claudeSettings, settings });
}

export function unpinModels(paths, models) {
	const claudeSettings = getClaudeSettings(paths);
	const settings = models.reduce(removeModelPickerOption, claudeSettings.settings);
	if (settings !== claudeSettings.settings) saveClaudeSettings(paths, { ...claudeSettings, settings });
	saveProviderRoutes(paths, models.reduce(removeModelRoute, getProviderRoutes(paths)));
}
