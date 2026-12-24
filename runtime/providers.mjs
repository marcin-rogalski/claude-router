import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

const englishMessages = {
	noSuchKind: ({ kind }) => `unknown provider kind: ${kind}`,
	pinIsClaude: ({ model }) => `model ${model} starts with “claude”, so the router would send it to Anthropic`,
	haikuIsClaude: ({ model }) => `model ${model} starts with “claude”, so haiku would stay at Anthropic`,
	noSuchProvider: ({ providerId }) => `there is no provider ${providerId}`,
	modelHasNoProvider: ({ model }) => `model ${model} has no provider, and no default provider is set`,
	invalidAddress: ({ text }) => `“${text}” is not an address, for example http://127.0.0.1:11434`,
	invalidScheme: () => "the address must start with http:// or https://",
	remoteOmlxNeedsKey: () => "oMLX at an address other than this computer needs its own API key: the oMLX settings key does not go there",
	nameTaken: ({ name }) => `a provider named “${name}” already exists`,
	addressMovedKey: ({ name }) => `the address of ${name} changed, so type the API key again: the stored key does not go to a new address`,
	cannotRemoveDefault: () => "the default provider cannot be removed: make another one the default first",
	invalidImageSize: ({ text }) => `“${text}” is not an image size, for example 1024x1024`,
	invalidImageSteps: ({ text }) => `“${text}” is not a number of steps: use a whole number from 1`,
	noOmlxApiKey: ({ path }) => `no auth.api_key in ${path}`,
};

export const providerErrorCodes = Object.keys(englishMessages);

/**
 * A refused provider change. `message` is English for the router's log and its HTTP errors;
 * the plugin worker translates `code` and `params` for the panel.
 */
export class ProviderError extends Error {
	constructor(code, params = {}) {
		super(englishMessages[code](params));
		this.name = "ProviderError";
		this.code = code;
		this.params = params;
	}
}

export const providerKinds = [
	{ kind: "omlx", name: "oMLX", baseUrl: "http://127.0.0.1:8099", apiKeySource: "omlx-settings" },
	{ kind: "lmstudio", name: "LM Studio", baseUrl: "http://127.0.0.1:1234", apiKeySource: "routes" },
	{ kind: "ollama", name: "Ollama", baseUrl: "http://127.0.0.1:11434", apiKeySource: "routes" },
	{ kind: "compatible", name: "Other Anthropic-compatible", baseUrl: "", apiKeySource: "routes" },
];

export function getProviderKind(kind) {
	const providerKind = providerKinds.find((candidate) => candidate.kind === kind);
	if (!providerKind) throw new ProviderError("noSuchKind", { kind });
	return providerKind;
}

export function getOmlxSettingsPath(homeDir) {
	return join(homeDir, ".omlx", "settings.json");
}

// A Mac without oMLX starts with no provider, so nothing points at a server that is not there.
export function createDefaultProviderRoutes(homeDir) {
	const omlx = getProviderKind("omlx");
	const providers = existsSync(getOmlxSettingsPath(homeDir)) ? [{ id: "omlx", name: omlx.name, kind: "omlx", baseUrl: omlx.baseUrl }] : [];
	return { providers, defaultProviderId: providers[0]?.id, providerIdsByModel: {} };
}

function findValidProvider(provider) {
	if (typeof provider?.id !== "string" || typeof provider.baseUrl !== "string") return undefined;
	if (!providerKinds.some((candidate) => candidate.kind === provider.kind)) return undefined;
	const parsed = { id: provider.id, name: String(provider.name ?? provider.id), kind: provider.kind, baseUrl: provider.baseUrl };
	return typeof provider.apiKey === "string" && provider.apiKey ? { ...parsed, apiKey: provider.apiKey } : parsed;
}

function findValidHaikuRoute(haikuRoute, providers) {
	if (typeof haikuRoute?.model !== "string" || !providers.some((provider) => provider.id === haikuRoute.providerId)) return undefined;
	return { providerId: haikuRoute.providerId, model: haikuRoute.model };
}

const imageSizePattern = /^[1-9]\d*x[1-9]\d*$/;

const isImageSize = (size) => typeof size === "string" && imageSizePattern.test(size);

const isImageStepCount = (steps) => Number.isInteger(steps) && steps >= 1;

// The provider knows which sides its model takes, so only the form is checked here.
export function assertImageSizeIsValid(size) {
	if (!isImageSize(size)) throw new ProviderError("invalidImageSize", { text: String(size) });
}

export function assertImageStepsAreValid(steps) {
	if (!isImageStepCount(steps)) throw new ProviderError("invalidImageSteps", { text: String(steps) });
}

function findValidImageDefaults(imageDefaults, providers) {
	const { providerId, model, size, steps } = imageDefaults ?? {};
	const hasModel = typeof model === "string" && model !== "";
	// Size and steps belong to the chosen model, so they go with it when its provider is gone.
	if (hasModel && !providers.some((provider) => provider.id === providerId)) return undefined;
	const valid = {
		...(hasModel && { providerId, model }),
		...(isImageSize(size) && { size }),
		...(isImageStepCount(steps) && { steps }),
	};
	return Object.keys(valid).length > 0 ? valid : undefined;
}

export function parseProviderRoutes(text) {
	const parsed = JSON.parse(text);
	const providers = Array.isArray(parsed?.providers) ? parsed.providers.map(findValidProvider).filter(Boolean) : [];
	const isDefaultKnown = providers.some((provider) => provider.id === parsed?.defaultProviderId);
	const routes = {
		providers,
		defaultProviderId: isDefaultKnown ? parsed.defaultProviderId : providers[0]?.id,
		providerIdsByModel: { ...parsed?.providerIdsByModel },
	};
	const haikuRoute = findValidHaikuRoute(parsed?.haikuRoute, providers);
	const imageDefaults = findValidImageDefaults(parsed?.imageDefaults, providers);
	return { ...routes, ...(haikuRoute && { haikuRoute }), ...(imageDefaults && { imageDefaults }) };
}

export function serialiseProviderRoutes(routes) {
	return `${JSON.stringify(routes, null, "\t")}\n`;
}

export function isClaudeModel(model) {
	return model === undefined || model.startsWith("claude");
}

// Claude Code asks for its small model by a Claude Haiku name when no haiku override is set.
export function isClaudeHaikuModel(model) {
	return typeof model === "string" && model.startsWith("claude") && model.includes("haiku");
}

export function findLocalTarget(routes, model) {
	if (isClaudeHaikuModel(model) && routes.haikuRoute) {
		return { provider: getProvider(routes, routes.haikuRoute.providerId), model: routes.haikuRoute.model };
	}
	if (isClaudeModel(model)) return undefined;
	return { provider: getProviderForModel(routes, model), model };
}

export function setHaikuRoute(routes, haikuRoute) {
	const rest = { ...routes };
	delete rest.haikuRoute;
	if (!haikuRoute) return rest;
	if (isClaudeModel(haikuRoute.model)) throw new ProviderError("haikuIsClaude", { model: haikuRoute.model });
	getProvider(routes, haikuRoute.providerId);
	return { ...rest, haikuRoute: { providerId: haikuRoute.providerId, model: haikuRoute.model } };
}

/** Without a model the only image model is the default. Size and steps apply to the default model alone. */
export function setImageDefaults(routes, { providerId, model, size, steps } = {}) {
	if (model) getProvider(routes, providerId);
	if (size !== undefined) assertImageSizeIsValid(size);
	if (steps !== undefined) assertImageStepsAreValid(steps);
	const rest = { ...routes };
	delete rest.imageDefaults;
	const imageDefaults = findValidImageDefaults({ providerId, model, size, steps }, routes.providers);
	return imageDefaults ? { ...rest, imageDefaults } : rest;
}

export function findProvider(routes, providerId) {
	return routes.providers.find((provider) => provider.id === providerId);
}

export function getProvider(routes, providerId) {
	const provider = findProvider(routes, providerId);
	if (!provider) throw new ProviderError("noSuchProvider", { providerId });
	return provider;
}

export function getProviderForModel(routes, model) {
	const provider = findProvider(routes, routes.providerIdsByModel[model]) ?? findProvider(routes, routes.defaultProviderId);
	if (!provider) throw new ProviderError("modelHasNoProvider", { model });
	return provider;
}

export function listRoutedProviders(routes) {
	const providerIds = new Set([routes.defaultProviderId, routes.haikuRoute?.providerId, ...Object.values(routes.providerIdsByModel)]);
	return routes.providers.filter((provider) => providerIds.has(provider.id));
}

export function addModelRoute(routes, { providerId, model }) {
	getProvider(routes, providerId);
	return { ...routes, providerIdsByModel: { ...routes.providerIdsByModel, [model]: providerId } };
}

export function removeModelRoute(routes, model) {
	const providerIdsByModel = { ...routes.providerIdsByModel };
	delete providerIdsByModel[model];
	return { ...routes, providerIdsByModel };
}

export function parseProviderBaseUrl(text) {
	let url;
	try {
		url = new URL(text.trim());
	} catch {
		throw new ProviderError("invalidAddress", { text });
	}
	if (url.protocol !== "http:" && url.protocol !== "https:") throw new ProviderError("invalidScheme");
	return url.href.replace(/\/$/, "");
}

function createProviderId(routes, kind) {
	const takenIds = new Set(routes.providers.map((provider) => provider.id));
	if (!takenIds.has(kind)) return kind;
	let suffix = 2;
	while (takenIds.has(`${kind}-${suffix}`)) suffix += 1;
	return `${kind}-${suffix}`;
}

const loopbackHostnames = new Set(["127.0.0.1", "localhost", "[::1]"]);

const isLoopbackBaseUrl = (baseUrl) => loopbackHostnames.has(new URL(baseUrl).hostname);

// The oMLX settings key is sent to the address as it is, so a new oMLX provider away from this Mac needs its own key.
export function assertNewProviderKeyIsTyped({ kind, baseUrl, apiKey }) {
	if (getProviderKind(kind).apiKeySource !== "omlx-settings" || apiKey?.trim()) return;
	if (isLoopbackBaseUrl(parseProviderBaseUrl(baseUrl ?? ""))) return;
	throw new ProviderError("remoteOmlxNeedsKey");
}

export function addProvider(routes, { kind, name, baseUrl, apiKey }) {
	assertNewProviderKeyIsTyped({ kind, baseUrl, apiKey });
	const providerKind = getProviderKind(kind);
	const trimmedName = name?.trim() || providerKind.name;
	if (routes.providers.some((provider) => provider.name === trimmedName)) throw new ProviderError("nameTaken", { name: trimmedName });
	const provider = { id: createProviderId(routes, kind), name: trimmedName, kind, baseUrl: parseProviderBaseUrl(baseUrl ?? "") };
	if (apiKey?.trim()) provider.apiKey = apiKey.trim();
	return {
		...routes,
		providers: [...routes.providers, provider],
		defaultProviderId: routes.defaultProviderId ?? provider.id,
	};
}

// A key the provider holds follows no new address: typing a key again is the owner's confirmation.
export function assertStoredKeyStaysAtAddress(provider, { baseUrl, apiKey }) {
	const newBaseUrl = parseProviderBaseUrl(baseUrl ?? "");
	if (newBaseUrl === provider.baseUrl || apiKey?.trim()) return;
	const isSettingsKey = !provider.apiKey && getProviderKind(provider.kind).apiKeySource === "omlx-settings";
	if (!provider.apiKey && !isSettingsKey) return;
	if (isSettingsKey && isLoopbackBaseUrl(newBaseUrl)) return;
	throw new ProviderError("addressMovedKey", { name: provider.name });
}

export function updateProvider(routes, { providerId, name, baseUrl, apiKey }) {
	const existing = getProvider(routes, providerId);
	const providerKind = getProviderKind(existing.kind);
	const trimmedName = name?.trim() || providerKind.name;
	if (routes.providers.some((provider) => provider.id !== providerId && provider.name === trimmedName)) {
		throw new ProviderError("nameTaken", { name: trimmedName });
	}
	assertStoredKeyStaysAtAddress(existing, { baseUrl, apiKey });
	const updated = { ...existing, name: trimmedName, baseUrl: parseProviderBaseUrl(baseUrl ?? "") };
	if (apiKey?.trim()) updated.apiKey = apiKey.trim();
	return { ...routes, providers: routes.providers.map((provider) => (provider.id === providerId ? updated : provider)) };
}

export function listModelsRoutedTo(routes, providerId) {
	return Object.entries(routes.providerIdsByModel)
		.filter(([, routedProviderId]) => routedProviderId === providerId)
		.map(([model]) => model);
}

export function removeProvider(routes, providerId) {
	getProvider(routes, providerId);
	if (providerId === routes.defaultProviderId) throw new ProviderError("cannotRemoveDefault");
	const providerIdsByModel = Object.fromEntries(
		Object.entries(routes.providerIdsByModel).filter(([, routedProviderId]) => routedProviderId !== providerId),
	);
	const remaining = { ...routes, providers: routes.providers.filter((provider) => provider.id !== providerId), providerIdsByModel };
	const withoutHaiku = routes.haikuRoute?.providerId === providerId ? setHaikuRoute(remaining, undefined) : remaining;
	return routes.imageDefaults?.providerId === providerId ? setImageDefaults(withoutHaiku) : withoutHaiku;
}

export function setDefaultProvider(routes, providerId) {
	getProvider(routes, providerId);
	return { ...routes, defaultProviderId: providerId };
}

export function findProviderApiKey(provider, homeDir) {
	if (provider.apiKey) return provider.apiKey;
	if (getProviderKind(provider.kind).apiKeySource !== "omlx-settings") return undefined;
	const settingsPath = getOmlxSettingsPath(homeDir);
	const apiKey = JSON.parse(readFileSync(settingsPath, "utf8"))?.auth?.api_key;
	if (!apiKey) throw new ProviderError("noOmlxApiKey", { path: settingsPath });
	return apiKey;
}
