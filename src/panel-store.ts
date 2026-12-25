import type { Translate } from "../runtime/i18n/translator.mjs";
import type { MediaKindId } from "../runtime/media-kinds.mjs";
import type { ModelTask } from "../runtime/model-tasks.mjs";
import { getErrorMessage } from "./format.ts";
import type { HaikuRoute, ImageModelRef, ModelRef, NamedImageSize, NewPinnedImageModel, NewProvider, ProviderCatalog, ProviderCheck, RouterConfig, UpdatedProvider } from "./protocol.ts";
import type { RouterAdminPort } from "./router-admin-port.ts";

export const panelTabs = ["models", "studio", "providers"] as const;
export type PanelTab = (typeof panelTabs)[number];

export type RestartProgress = { phase: "idle" } | { phase: "running" } | { phase: "failed"; message: string };

export type PanelState = {
	config: RouterConfig | null;
	catalogs: ProviderCatalog[] | null;
	isRefreshing: boolean;
	loadError: string | null;
	/** Failure text by row key, shown under the row it concerns. */
	rowErrors: Record<string, string>;
	busyRowKeys: string[];
	restart: RestartProgress;
	tab: PanelTab;
};

export const haikuNoteKey = "haiku-note";
export const getModelRowKey = (model: string) => `model:${model}`;
export const getProviderRowKey = (providerId: string) => `provider:${providerId}`;
export const getImageModelRowKey = ({ providerId, model }: ImageModelRef) => `image-model:${providerId}:${model}`;
export const getMediaModelRowKey = (kindId: MediaKindId) => `media-model:${kindId}`;
export const getImageSizeRowKey = (size: string) => `image-size:${size}`;

export type PanelStore = ReturnType<typeof createPanelStore>;

export function createPanelStore(admin: RouterAdminPort, translate: Translate, initialTab: PanelTab = "models") {
	const routesFileHint = translate("store.routesFileHint");
	const claudeSettingsHint = translate("store.claudeSettingsHint");
	let state: PanelState = {
		config: null,
		catalogs: null,
		isRefreshing: false,
		loadError: null,
		rowErrors: {},
		busyRowKeys: [],
		restart: { phase: "idle" },
		tab: initialTab,
	};
	const listeners = new Set<() => void>();
	let isRefreshInFlight = false;
	let isRefreshQueued = false;

	function change(patch: Partial<PanelState>) {
		state = { ...state, ...patch };
		for (const listener of listeners) listener();
	}

	function changeRowError(rowKey: string, message: string | undefined) {
		const { [rowKey]: _removed, ...others } = state.rowErrors;
		change({ rowErrors: message === undefined ? others : { ...others, [rowKey]: message } });
	}

	async function refresh(): Promise<void> {
		if (isRefreshInFlight) {
			isRefreshQueued = true;
			return;
		}
		isRefreshInFlight = true;
		change({ isRefreshing: true });
		try {
			const { catalogs, refreshedAtMs: _refreshedAtMs, ...config } = await admin.getRouterState();
			change({ config, catalogs, loadError: null });
		} catch (error) {
			change({ loadError: getErrorMessage(error) });
		} finally {
			isRefreshInFlight = false;
			change({ isRefreshing: false });
		}
		if (isRefreshQueued) {
			isRefreshQueued = false;
			await refresh();
		}
	}

	async function changeConfig(rowKey: string, failureText: string, hint: string, write: () => Promise<RouterConfig>): Promise<boolean> {
		change({ busyRowKeys: [...state.busyRowKeys, rowKey] });
		changeRowError(rowKey, undefined);
		let isChanged = false;
		try {
			change({ config: await write() });
			isChanged = true;
		} catch (error) {
			changeRowError(rowKey, `${failureText}: ${getErrorMessage(error)}. ${hint}`);
		}
		change({ busyRowKeys: state.busyRowKeys.filter((busyKey) => busyKey !== rowKey) });
		return isChanged;
	}

	return {
		getState: () => state,
		subscribe(listener: () => void) {
			listeners.add(listener);
			return () => listeners.delete(listener);
		},
		refresh,
		refreshByHand() {
			change({ rowErrors: {} });
			return refresh();
		},
		selectTab: (tab: PanelTab) => change({ tab }),
		pinModel: (providerId: string, model: string) =>
			changeConfig(getModelRowKey(model), translate("store.pinFailed", { model }), claudeSettingsHint, () => admin.pinModel(providerId, model)),
		unpinModel: (model: string) =>
			changeConfig(getModelRowKey(model), translate("store.unpinFailed", { model }), claudeSettingsHint, () => admin.unpinModel(model)),
		async renameModel(providerId: string, model: string, name: string) {
			change({ config: await admin.renameModel(providerId, model, name) });
		},
		async setModelTasks(providerId: string, model: string, tasks: ModelTask[] | undefined) {
			change({ config: await admin.setModelTasks(providerId, model, tasks) });
			void refresh();
		},
		setHaikuRoute: (rowKey: string, haikuRoute: HaikuRoute | undefined) =>
			changeConfig(rowKey, translate("store.haikuFailed"), routesFileHint, () => admin.setHaikuRoute(haikuRoute)),
		pinImageModel: (imageModel: NewPinnedImageModel) =>
			changeConfig(getImageModelRowKey(imageModel), translate("store.pinFailed", { model: imageModel.model }), routesFileHint, () => admin.pinImageModel(imageModel)),
		unpinImageModel: (imageModel: ImageModelRef) =>
			changeConfig(getImageModelRowKey(imageModel), translate("store.unpinFailed", { model: imageModel.model }), routesFileHint, () => admin.unpinImageModel(imageModel)),
		setDefaultImageModel: (imageModel: ImageModelRef) =>
			changeConfig(getImageModelRowKey(imageModel), translate("store.defaultFailed", { name: imageModel.model }), routesFileHint, () => admin.setDefaultImageModel(imageModel)),
		async setImageModelSteps(imageModel: ImageModelRef, steps: number | undefined) {
			change({ config: await admin.setImageModelSteps(imageModel, steps) });
		},
		setDefaultMediaModel: (kindId: MediaKindId, model: ModelRef) =>
			changeConfig(getMediaModelRowKey(kindId), translate("store.defaultFailed", { name: model.model }), routesFileHint, () => admin.setDefaultMediaModel(kindId, model)),
		async addImageSize(imageSize: NamedImageSize) {
			change({ config: await admin.addImageSize(imageSize) });
		},
		async updateImageSize(previousSize: string, imageSize: NamedImageSize) {
			change({ config: await admin.updateImageSize(previousSize, imageSize) });
		},
		removeImageSize: (size: string) =>
			changeConfig(getImageSizeRowKey(size), translate("store.removeFailed", { name: size }), routesFileHint, () => admin.removeImageSize(size)),
		setDefaultImageSize: (size: string) =>
			changeConfig(getImageSizeRowKey(size), translate("store.defaultFailed", { name: size }), routesFileHint, () => admin.setDefaultImageSize(size)),
		setDefaultProvider: (providerId: string, name: string) =>
			changeConfig(getProviderRowKey(providerId), translate("store.defaultFailed", { name }), routesFileHint, () =>
				admin.setDefaultProvider(providerId),
			),
		async removeProvider(providerId: string, name: string) {
			const isRemoved = await changeConfig(getProviderRowKey(providerId), translate("store.removeFailed", { name }), routesFileHint, () =>
				admin.removeProvider(providerId),
			);
			if (isRemoved) await refresh();
		},
		checkProvider: (provider: ProviderCheck) => admin.checkProvider(provider),
		async addProvider(provider: NewProvider) {
			change({ config: await admin.addProvider(provider) });
			void refresh();
		},
		async updateProvider(provider: UpdatedProvider) {
			change({ config: await admin.updateProvider(provider) });
			void refresh();
		},
		async restartRouter() {
			change({ restart: { phase: "running" } });
			try {
				change({ config: await admin.restartRouter(), restart: { phase: "idle" } });
			} catch (error) {
				change({ restart: { phase: "failed", message: getErrorMessage(error) } });
			}
		},
	};
}
