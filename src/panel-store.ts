import type { Translate } from "../runtime/i18n/translator.mjs";
import { getErrorMessage } from "./format.ts";
import type { HaikuRoute, ImageDefaults, NewProvider, ProviderCatalog, ProviderCheck, RouterConfig, UpdatedProvider } from "./protocol.ts";
import type { RouterAdminPort } from "./router-admin-port.ts";

export const panelTabs = ["models", "images", "providers"] as const;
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

export const getProviderImagesRowKey = (providerId: string) => `provider-images:${providerId}`;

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
		setHaikuRoute: (rowKey: string, haikuRoute: HaikuRoute | undefined) =>
			changeConfig(rowKey, translate("store.haikuFailed"), routesFileHint, () => admin.setHaikuRoute(haikuRoute)),
		setImageDefaults: (providerId: string, imageDefaults: ImageDefaults) =>
			changeConfig(getProviderImagesRowKey(providerId), translate("store.imageDefaultsFailed"), routesFileHint, () => admin.setImageDefaults(imageDefaults)),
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
