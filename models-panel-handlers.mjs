import { getModelNames, saveModelNames } from "./model-name-store.mjs";
import { getModelName, removeProviderModelNames, setModelName } from "./model-names.mjs";
import { getProviderRoutes, listPinnedModels, pinModel, relabelPinnedModels, saveProviderRoutes, unpinModels } from "./model-pins.mjs";
import { fetchProviderCatalog } from "./provider-models.mjs";
import {
	addImageSize,
	pinImageModel,
	removeImageSize,
	setDefaultImageModel,
	setDefaultImageSize,
	setImageModelSteps,
	unpinImageModel,
	updateImageSize,
} from "./runtime/image-settings.mjs";
import { getMediaKind } from "./runtime/media-kinds.mjs";
import { canChat } from "./runtime/model-tasks.mjs";
import { ProviderError } from "./runtime/provider-error.mjs";
import {
	addProvider,
	assertNewProviderKeyIsTyped,
	assertStoredKeyStaysAtAddress,
	findProviderApiKey,
	getProvider,
	getProviderKind,
	hasPhotoConsent,
	listModelsRoutedTo,
	parseProviderBaseUrl,
	providerKinds,
	removeProvider,
	setDefaultProvider,
	setHaikuRoute,
	updateProvider,
} from "./runtime/providers.mjs";
import { setDefaultMediaModel, setModelTasks } from "./runtime/studio-settings.mjs";
import { getMessageFromError } from "./worker-language.mjs";

function getApiKeySource(provider) {
	if (provider.apiKey) return "own";
	return getProviderKind(provider.kind).apiKeySource === "omlx-settings" ? "omlx" : "none";
}

async function getModelsConfig(orca, paths, router) {
	const routes = getProviderRoutes(paths);
	return {
		providers: routes.providers.map((provider) => ({
			id: provider.id,
			name: provider.name,
			kind: provider.kind,
			baseUrl: provider.baseUrl,
			isDefault: provider.id === routes.defaultProviderId,
			apiKeySource: getApiKeySource(provider),
			canAgentsSendPhotos: hasPhotoConsent(provider),
		})),
		providerKinds,
		pinnedModels: listPinnedModels(paths),
		modelNames: await getModelNames(orca),
		haikuRoute: routes.haikuRoute ?? null,
		imageSettings: routes.imageSettings,
		chosenModelTasks: routes.studioSettings.chosenModelTasks,
		defaultMediaModels: routes.studioSettings.defaultModels,
		isRestartPending: router.isRestartPending(),
	};
}

async function fetchCatalog(provider, { homeDir, fetch, translate, chosenModelTasks }) {
	try {
		const catalog = await fetchProviderCatalog(provider, { apiKey: findProviderApiKey(provider, homeDir), fetch, translate, chosenModelTasks });
		return { providerId: provider.id, isReachable: true, ...catalog };
	} catch (error) {
		return { providerId: provider.id, isReachable: false, error: getMessageFromError(error, translate), models: [] };
	}
}

export function registerModelsPanelHandlers(orca, { paths, homeDir, fetch, getNowMs, router, language }) {
	const { translate } = language;
	const getConfig = () => getModelsConfig(orca, paths, router);
	const handle = (name, handler) =>
		orca.panels.handle(name, async (input, context) => {
			try {
				return await handler(input, context);
			} catch (error) {
				throw error instanceof ProviderError ? new Error(getMessageFromError(error, translate), { cause: error }) : error;
			}
		});

	handle("language.set", async ({ locale }) => {
		await language.changeLocale(locale);
	});

	handle("models.list", async () => {
		const { providers, studioSettings } = getProviderRoutes(paths);
		const { chosenModelTasks } = studioSettings;
		const catalogs = await Promise.all(providers.map((provider) => fetchCatalog(provider, { homeDir, fetch, translate, chosenModelTasks })));
		return { ...(await getConfig()), catalogs, refreshedAtMs: getNowMs() };
	});

	handle("models.pin", async ({ providerId, model }) => {
		pinModel(paths, { providerId, model, modelName: getModelName(await getModelNames(orca), providerId, model), translate });
		return getConfig();
	});

	handle("models.unpin", async ({ model }) => {
		unpinModels(paths, [model]);
		return getConfig();
	});

	handle("models.setTasks", async ({ providerId, model, tasks }) => {
		const routes = getProviderRoutes(paths);
		getProvider(routes, providerId);
		saveProviderRoutes(paths, { ...routes, studioSettings: setModelTasks(routes.studioSettings, { providerId, model, tasks }) });
		return getConfig();
	});

	handle("studio.setDefaultModel", async ({ kindId, providerId, model }) => {
		const routes = getProviderRoutes(paths);
		getMediaKind(kindId);
		getProvider(routes, providerId);
		saveProviderRoutes(paths, { ...routes, studioSettings: setDefaultMediaModel(routes.studioSettings, { kindId, providerId, model }) });
		return getConfig();
	});

	handle("models.rename", async ({ providerId, model, name }) => {
		getProvider(getProviderRoutes(paths), providerId);
		const previousNames = await getModelNames(orca);
		const modelNames = setModelName(previousNames, { providerId, model, name });
		// The picker goes first: if saving the names fails, a retry still finds the label the names left behind.
		relabelPinnedModels(paths, { previousNames, modelNames });
		await saveModelNames(orca, modelNames);
		return getConfig();
	});

	handle("providers.check", async ({ providerId, kind, baseUrl, apiKey }) => {
		const storedProvider = providerId ? getProvider(getProviderRoutes(paths), providerId) : undefined;
		if (storedProvider) assertStoredKeyStaysAtAddress(storedProvider, { baseUrl, apiKey });
		else assertNewProviderKeyIsTyped({ kind, baseUrl, apiKey });
		const checkedKind = storedProvider?.kind ?? kind;
		const provider = {
			id: "check",
			name: getProviderKind(checkedKind).name,
			kind: checkedKind,
			baseUrl: parseProviderBaseUrl(baseUrl ?? ""),
			apiKey: apiKey?.trim() || storedProvider?.apiKey,
		};
		const catalog = await fetchCatalog(provider, { homeDir, fetch, translate });
		const error = catalog.isReachable ? catalog.chatModelsError : catalog.error;
		if (error !== undefined) throw new Error(error);
		return { modelCount: catalog.models.filter(canChat).length };
	});

	handle("providers.add", async (input) => {
		saveProviderRoutes(paths, addProvider(getProviderRoutes(paths), input));
		return getConfig();
	});

	handle("providers.update", async (input) => {
		saveProviderRoutes(paths, updateProvider(getProviderRoutes(paths), input));
		return getConfig();
	});

	handle("providers.remove", async ({ providerId }) => {
		const routes = getProviderRoutes(paths);
		// Checked before anything is written, so refusing the default provider leaves its models pinned.
		removeProvider(routes, providerId);
		unpinModels(paths, listModelsRoutedTo(routes, providerId));
		await saveModelNames(orca, removeProviderModelNames(await getModelNames(orca), providerId));
		saveProviderRoutes(paths, removeProvider(getProviderRoutes(paths), providerId));
		return getConfig();
	});

	handle("providers.setDefault", async ({ providerId }) => {
		saveProviderRoutes(paths, setDefaultProvider(getProviderRoutes(paths), providerId));
		return getConfig();
	});

	handle("haiku.set", async ({ providerId, model } = {}) => {
		const haikuRoute = model ? { providerId, model } : undefined;
		saveProviderRoutes(paths, setHaikuRoute(getProviderRoutes(paths), haikuRoute));
		return getConfig();
	});

	// Image models stay out of the Claude Code model picker: they cannot chat.
	const handleImageSettings = (name, change) =>
		handle(name, async (input) => {
			const routes = getProviderRoutes(paths);
			if (input.providerId !== undefined) getProvider(routes, input.providerId);
			saveProviderRoutes(paths, { ...routes, imageSettings: change(routes.imageSettings, input) });
			return getConfig();
		});

	handleImageSettings("imageModels.pin", pinImageModel);
	handleImageSettings("imageModels.unpin", unpinImageModel);
	handleImageSettings("imageModels.setDefault", setDefaultImageModel);
	handleImageSettings("imageModels.setSteps", setImageModelSteps);
	handleImageSettings("imageSizes.add", addImageSize);
	handleImageSettings("imageSizes.update", (settings, { previousSize, size, name }) => updateImageSize(settings, previousSize, { size, name }));
	handleImageSettings("imageSizes.remove", (settings, { size }) => removeImageSize(settings, size));
	handleImageSettings("imageSizes.setDefault", (settings, { size }) => setDefaultImageSize(settings, size));

	handle("router.restart", async () => {
		await router.restart();
		return getConfig();
	});
}
