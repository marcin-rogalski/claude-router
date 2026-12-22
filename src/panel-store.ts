import { getErrorMessage } from "./format.ts";
import type { HaikuRoute, NewProvider, ProviderCatalog, ProviderCheck, RouterConfig, UpdatedProvider } from "./protocol.ts";
import type { RouterAdminPort } from "./router-admin-port.ts";

export type PanelTab = "models" | "providers";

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

const routesFileHint = "Sprawdź prawa do zapisu w ~/.local/share/claude-router/provider-routes.json i spróbuj ponownie.";
const claudeSettingsHint = "Sprawdź prawa do zapisu w ~/.claude/settings.json i spróbuj ponownie.";

export type PanelStore = ReturnType<typeof createPanelStore>;

export function createPanelStore(admin: RouterAdminPort, initialTab: PanelTab = "models") {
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
			changeConfig(getModelRowKey(model), `Nie udało się przypiąć ${model}`, claudeSettingsHint, () => admin.pinModel(providerId, model)),
		unpinModel: (model: string) =>
			changeConfig(getModelRowKey(model), `Nie udało się odpiąć ${model}`, claudeSettingsHint, () => admin.unpinModel(model)),
		setHaikuRoute: (rowKey: string, haikuRoute: HaikuRoute | undefined) =>
			changeConfig(rowKey, "Nie udało się zmienić modelu haiku", routesFileHint, () => admin.setHaikuRoute(haikuRoute)),
		setDefaultProvider: (providerId: string, name: string) =>
			changeConfig(getProviderRowKey(providerId), `Nie udało się ustawić ${name} jako domyślnego`, routesFileHint, () =>
				admin.setDefaultProvider(providerId),
			),
		async removeProvider(providerId: string, name: string) {
			const isRemoved = await changeConfig(getProviderRowKey(providerId), `Nie udało się usunąć ${name}`, routesFileHint, () =>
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
