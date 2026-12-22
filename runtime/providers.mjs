import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

export const providerKinds = [
	{ kind: "omlx", name: "oMLX", baseUrl: "http://127.0.0.1:8099", apiKeySource: "omlx-settings" },
	{ kind: "lmstudio", name: "LM Studio", baseUrl: "http://127.0.0.1:1234", apiKeySource: "routes" },
	{ kind: "ollama", name: "Ollama", baseUrl: "http://127.0.0.1:11434", apiKeySource: "routes" },
	{ kind: "compatible", name: "Inny zgodny z Anthropic", baseUrl: "", apiKeySource: "routes" },
];

export function getProviderKind(kind) {
	const providerKind = providerKinds.find((candidate) => candidate.kind === kind);
	if (!providerKind) throw new Error(`nieznany rodzaj providera: ${kind}`);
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
	return haikuRoute ? { ...routes, haikuRoute } : routes;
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
	if (isClaudeModel(haikuRoute.model)) throw new Error(`model ${haikuRoute.model} zaczyna się od „claude”, więc haiku zostałby u Anthropic`);
	getProvider(routes, haikuRoute.providerId);
	return { ...rest, haikuRoute: { providerId: haikuRoute.providerId, model: haikuRoute.model } };
}

export function findProvider(routes, providerId) {
	return routes.providers.find((provider) => provider.id === providerId);
}

export function getProvider(routes, providerId) {
	const provider = findProvider(routes, providerId);
	if (!provider) throw new Error(`nie ma providera ${providerId}`);
	return provider;
}

export function getProviderForModel(routes, model) {
	const provider = findProvider(routes, routes.providerIdsByModel[model]) ?? findProvider(routes, routes.defaultProviderId);
	if (!provider) throw new Error(`model ${model} nie ma providera, a domyślnego providera nie ustawiono`);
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
		throw new Error(`„${text}” nie jest adresem, na przykład http://127.0.0.1:11434`);
	}
	if (url.protocol !== "http:" && url.protocol !== "https:") throw new Error(`adres musi zaczynać się od http:// albo https://`);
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
	throw new Error("oMLX pod innym adresem niż ten komputer potrzebuje własnego klucza API: klucz z ustawień oMLX tam nie trafi");
}

export function addProvider(routes, { kind, name, baseUrl, apiKey }) {
	assertNewProviderKeyIsTyped({ kind, baseUrl, apiKey });
	const providerKind = getProviderKind(kind);
	const trimmedName = name?.trim() || providerKind.name;
	if (routes.providers.some((provider) => provider.name === trimmedName)) throw new Error(`provider o nazwie „${trimmedName}” już jest`);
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
	throw new Error(`adres ${provider.name} się zmienił, więc wpisz klucz API jeszcze raz: zapisany klucz nie trafi pod nowy adres`);
}

export function updateProvider(routes, { providerId, name, baseUrl, apiKey }) {
	const existing = getProvider(routes, providerId);
	const providerKind = getProviderKind(existing.kind);
	const trimmedName = name?.trim() || providerKind.name;
	if (routes.providers.some((provider) => provider.id !== providerId && provider.name === trimmedName)) {
		throw new Error(`provider o nazwie „${trimmedName}” już jest`);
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
	if (providerId === routes.defaultProviderId) throw new Error("domyślnego providera nie da się usunąć: najpierw ustaw jako domyślny innego");
	const providerIdsByModel = Object.fromEntries(
		Object.entries(routes.providerIdsByModel).filter(([, routedProviderId]) => routedProviderId !== providerId),
	);
	const remaining = { ...routes, providers: routes.providers.filter((provider) => provider.id !== providerId), providerIdsByModel };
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
	const apiKey = JSON.parse(readFileSync(settingsPath, "utf8"))?.auth?.api_key;
	if (!apiKey) throw new Error(`no auth.api_key in ${settingsPath}`);
	return apiKey;
}
