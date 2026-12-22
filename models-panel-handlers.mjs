import { findHaikuModel, getOrcaProfileDatabasePath } from "./haiku-model.mjs";
import { getProviderRoutes, listPinnedModels, pinModel, saveProviderRoutes, unpinModels } from "./model-pins.mjs";
import { fetchProviderModels } from "./provider-models.mjs";
import {
	addProvider,
	assertNewProviderKeyIsTyped,
	assertStoredKeyStaysAtAddress,
	findProviderApiKey,
	getProvider,
	getProviderKind,
	listModelsRoutedTo,
	parseProviderBaseUrl,
	providerKinds,
	removeProvider,
	setDefaultProvider,
	setHaikuRoute,
	updateProvider,
} from "./runtime/providers.mjs";

function getApiKeySource(provider) {
	if (provider.apiKey) return "own";
	return getProviderKind(provider.kind).apiKeySource === "omlx-settings" ? "omlx" : "none";
}

async function getModelsConfig(paths, homeDir, router) {
	const routes = getProviderRoutes(paths);
	return {
		providers: routes.providers.map((provider) => ({
			id: provider.id,
			name: provider.name,
			kind: provider.kind,
			baseUrl: provider.baseUrl,
			isDefault: provider.id === routes.defaultProviderId,
			apiKeySource: getApiKeySource(provider),
		})),
		providerKinds,
		pinnedModels: listPinnedModels(paths),
		haikuRoute: routes.haikuRoute ?? null,
		orcaHaikuModel: (await findHaikuModel(getOrcaProfileDatabasePath(homeDir))) ?? null,
		isRestartPending: router.isRestartPending(),
	};
}

async function fetchCatalog(provider, { homeDir, fetch }) {
	try {
		const models = await fetchProviderModels(provider, { apiKey: findProviderApiKey(provider, homeDir), fetch });
		return { providerId: provider.id, isReachable: true, models };
	} catch (error) {
		return { providerId: provider.id, isReachable: false, error: error.message, models: [] };
	}
}

export function registerModelsPanelHandlers(orca, { paths, homeDir, fetch, getNowMs, router }) {
	const getConfig = () => getModelsConfig(paths, homeDir, router);

	orca.panels.handle("models.list", async () => {
		const catalogs = await Promise.all(getProviderRoutes(paths).providers.map((provider) => fetchCatalog(provider, { homeDir, fetch })));
		return { ...(await getConfig()), catalogs, refreshedAtMs: getNowMs() };
	});

	orca.panels.handle("models.pin", async ({ providerId, model }) => {
		pinModel(paths, { providerId, model });
		return getConfig();
	});

	orca.panels.handle("models.unpin", async ({ model }) => {
		unpinModels(paths, [model]);
		return getConfig();
	});

	orca.panels.handle("providers.check", async ({ providerId, kind, baseUrl, apiKey }) => {
		const storedProvider = providerId ? getProvider(getProviderRoutes(paths), providerId) : undefined;
		if (storedProvider) assertStoredKeyStaysAtAddress(storedProvider, { baseUrl, apiKey });
		else assertNewProviderKeyIsTyped({ kind, baseUrl, apiKey });
		const provider = {
			id: "check",
			name: getProviderKind(kind).name,
			kind,
			baseUrl: parseProviderBaseUrl(baseUrl ?? ""),
			apiKey: apiKey?.trim() || storedProvider?.apiKey,
		};
		const catalog = await fetchCatalog(provider, { homeDir, fetch });
		if (!catalog.isReachable) throw new Error(catalog.error);
		return { modelCount: catalog.models.length };
	});

	orca.panels.handle("providers.add", async (input) => {
		saveProviderRoutes(paths, addProvider(getProviderRoutes(paths), input));
		return getConfig();
	});

	orca.panels.handle("providers.update", async (input) => {
		saveProviderRoutes(paths, updateProvider(getProviderRoutes(paths), input));
		return getConfig();
	});

	orca.panels.handle("providers.remove", async ({ providerId }) => {
		const routes = getProviderRoutes(paths);
		// Checked before anything is written, so refusing the default provider leaves its models pinned.
		removeProvider(routes, providerId);
		unpinModels(paths, listModelsRoutedTo(routes, providerId));
		saveProviderRoutes(paths, removeProvider(getProviderRoutes(paths), providerId));
		return getConfig();
	});

	orca.panels.handle("providers.setDefault", async ({ providerId }) => {
		saveProviderRoutes(paths, setDefaultProvider(getProviderRoutes(paths), providerId));
		return getConfig();
	});

	orca.panels.handle("haiku.set", async ({ providerId, model } = {}) => {
		const haikuRoute = model ? { providerId, model } : undefined;
		saveProviderRoutes(paths, setHaikuRoute(getProviderRoutes(paths), haikuRoute));
		return getConfig();
	});

	orca.panels.handle("router.restart", async () => {
		await router.restart();
		return getConfig();
	});
}
