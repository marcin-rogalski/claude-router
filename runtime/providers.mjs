import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { createDefaultImageSettings, findImageDefaults, findValidImageSettings, unpinProviderImageModels } from "./image-settings.mjs";
import { parseJsonFile } from "./json-file.mjs";
import { isLoopbackBaseUrl, isRemoteAddress } from "./provider-address.mjs";
import { ProviderError } from "./provider-error.mjs";
import { createDefaultStudioSettings, findValidStudioSettings, removeProviderStudioSettings } from "./studio-settings.mjs";

export const providerRoutesFileName = "provider-routes.json";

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
	return { providers, defaultProviderId: providers[0]?.id, providerIdsByModel: {}, imageSettings: createDefaultImageSettings(), studioSettings: createDefaultStudioSettings() };
}

// No request ever used a login in the address, and the address is shown in the panel and in /health.
function removeLogin(baseUrl) {
	if (!URL.canParse(baseUrl)) return baseUrl;
	const url = new URL(baseUrl);
	if (!url.username && !url.password) return baseUrl;
	url.username = "";
	url.password = "";
	return url.href.replace(/\/$/, "");
}

function findValidProvider(provider) {
	if (typeof provider?.id !== "string" || typeof provider.baseUrl !== "string") return undefined;
	if (!providerKinds.some((candidate) => candidate.kind === provider.kind)) return undefined;
	const parsed = { id: provider.id, name: String(provider.name ?? provider.id), kind: provider.kind, baseUrl: removeLogin(provider.baseUrl) };
	if (typeof provider.apiKey === "string" && provider.apiKey) parsed.apiKey = provider.apiKey;
	return withPhotoConsent(parsed, provider.photoConsentBaseUrl === parsed.baseUrl);
}

/** Whether the owner lets agents send photos to this provider, at the address it has now. */
export function hasPhotoConsent(provider) {
	return provider.photoConsentBaseUrl === provider.baseUrl;
}

// The consent holds the address it was given for, so an address changed by hand or by an older version ends it.
function withPhotoConsent({ photoConsentBaseUrl: _previousConsent, ...provider }, isAllowed) {
	return isAllowed && isRemoteAddress(provider.baseUrl) ? { ...provider, photoConsentBaseUrl: provider.baseUrl } : provider;
}

function findValidHaikuRoute(haikuRoute, providers) {
	if (typeof haikuRoute?.model !== "string" || !providers.some((provider) => provider.id === haikuRoute.providerId)) return undefined;
	return { providerId: haikuRoute.providerId, model: haikuRoute.model };
}

/** The saved settings are the parsed content of their own files, undefined before the first save. */
export function parseProviderRoutes(text, savedImageSettings, savedStudioSettings) {
	const parsed = parseJsonFile(text, providerRoutesFileName);
	if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) throw new ProviderError("damagedFile", { path: providerRoutesFileName });
	const providers = Array.isArray(parsed.providers) ? parsed.providers.map(findValidProvider).filter(Boolean) : [];
	const { defaultProviderId = providers[0]?.id } = parsed;
	const routes = {
		providers,
		// Another provider in its place would get conversations meant for the missing one.
		defaultProviderId: providers.some((provider) => provider.id === defaultProviderId) ? defaultProviderId : undefined,
		providerIdsByModel: { ...parsed.providerIdsByModel },
		imageSettings: findValidImageSettings({ saved: savedImageSettings, imageDefaults: parsed.imageDefaults }, providers),
		studioSettings: findValidStudioSettings(savedStudioSettings, providers),
	};
	const haikuRoute = findValidHaikuRoute(parsed.haikuRoute, providers);
	return { ...routes, ...(haikuRoute && { haikuRoute }) };
}

const serialise = (value) => `${JSON.stringify(value, null, "\t")}\n`;

export function serialiseProviderRoutes({ imageSettings, studioSettings: _studioSettings, ...routes }) {
	return serialise({ ...routes, imageDefaults: findImageDefaults(imageSettings) });
}

export function serialiseImageSettings(imageSettings) {
	return serialise(imageSettings);
}

export function serialiseStudioSettings(studioSettings) {
	return serialise(studioSettings);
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

export function findProvider(routes, providerId) {
	return routes.providers.find((provider) => provider.id === providerId);
}

export function getProvider(routes, providerId) {
	const provider = findProvider(routes, providerId);
	if (!provider) throw new ProviderError("noSuchProvider", { providerId });
	return provider;
}

export function getProviderForModel(routes, model) {
	if (Object.hasOwn(routes.providerIdsByModel, model)) return getProvider(routes, routes.providerIdsByModel[model]);
	const provider = findProvider(routes, routes.defaultProviderId);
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
	if (url.username || url.password) throw new ProviderError("addressHasLogin");
	return url.href.replace(/\/$/, "");
}

function createProviderId(routes, kind) {
	const takenIds = new Set(routes.providers.map((provider) => provider.id));
	if (!takenIds.has(kind)) return kind;
	let suffix = 2;
	while (takenIds.has(`${kind}-${suffix}`)) suffix += 1;
	return `${kind}-${suffix}`;
}

// The oMLX settings key is sent to the address as it is, so a new oMLX provider away from this Mac needs its own key.
export function assertNewProviderKeyIsTyped({ kind, baseUrl, apiKey }) {
	if (getProviderKind(kind).apiKeySource !== "omlx-settings" || apiKey?.trim()) return;
	if (isLoopbackBaseUrl(parseProviderBaseUrl(baseUrl ?? ""))) return;
	throw new ProviderError("remoteOmlxNeedsKey");
}

export function addProvider(routes, { kind, name, baseUrl, apiKey, canAgentsSendPhotos }) {
	assertNewProviderKeyIsTyped({ kind, baseUrl, apiKey });
	const providerKind = getProviderKind(kind);
	const trimmedName = name?.trim() || providerKind.name;
	if (routes.providers.some((provider) => provider.name === trimmedName)) throw new ProviderError("nameTaken", { name: trimmedName });
	const provider = { id: createProviderId(routes, kind), name: trimmedName, kind, baseUrl: parseProviderBaseUrl(baseUrl ?? "") };
	if (apiKey?.trim()) provider.apiKey = apiKey.trim();
	return {
		...routes,
		providers: [...routes.providers, withPhotoConsent(provider, canAgentsSendPhotos === true)],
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

export function updateProvider(routes, { providerId, name, baseUrl, apiKey, canAgentsSendPhotos }) {
	const existing = getProvider(routes, providerId);
	const providerKind = getProviderKind(existing.kind);
	const trimmedName = name?.trim() || providerKind.name;
	if (routes.providers.some((provider) => provider.id !== providerId && provider.name === trimmedName)) {
		throw new ProviderError("nameTaken", { name: trimmedName });
	}
	assertStoredKeyStaysAtAddress(existing, { baseUrl, apiKey });
	const moved = { ...existing, name: trimmedName, baseUrl: parseProviderBaseUrl(baseUrl ?? "") };
	const updated = withPhotoConsent(moved, canAgentsSendPhotos === undefined ? hasPhotoConsent(moved) : canAgentsSendPhotos === true);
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
	const remaining = {
		...routes,
		providers: routes.providers.filter((provider) => provider.id !== providerId),
		providerIdsByModel,
		imageSettings: unpinProviderImageModels(routes.imageSettings, providerId),
		studioSettings: removeProviderStudioSettings(routes.studioSettings, providerId),
	};
	return routes.haikuRoute?.providerId === providerId ? setHaikuRoute(remaining, undefined) : remaining;
}

export function setDefaultProvider(routes, providerId) {
	getProvider(routes, providerId);
	return { ...routes, defaultProviderId: providerId };
}

export function findProviderApiKey(provider, homeDir) {
	if (provider.apiKey) return provider.apiKey;
	if (getProviderKind(provider.kind).apiKeySource !== "omlx-settings") return undefined;
	const settingsPath = getOmlxSettingsPath(homeDir);
	const apiKey = parseJsonFile(readFileSync(settingsPath, "utf8"), settingsPath)?.auth?.api_key;
	if (!apiKey) throw new ProviderError("noOmlxApiKey", { path: settingsPath });
	return apiKey;
}
