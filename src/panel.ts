import { createIconButton, createTabs } from "orca-plugin-ui";
import type { Translate, Translator } from "../runtime/i18n/translator.mjs";
import { calculateDefaultModelName, getModelName } from "../model-names.mjs";
import { openRenameModelDialog } from "./rename-model-dialog.ts";
import { openModelTasksDialog } from "./model-tasks-dialog.ts";
import { openProviderDialog } from "./provider-dialog.ts";
import { openConfirmDialog } from "./confirm-dialog.ts";
import { createModelsView } from "./models-view.ts";
import { imageModelsSectionId } from "./image-models-view.ts";
import { isSameImageModel } from "./image-model-choice.ts";
import { createImagesStore } from "./images-store.ts";
import { createImagesView } from "./images-view.ts";
import { openImageSizesDialog } from "./image-sizes-dialog.ts";
import { createLibraryStore } from "./library-store.ts";
import { createLibraryView } from "./library-view.ts";
import { createPhotosStore } from "./photos-store.ts";
import { createNoProviderNote, createNote, createNoteWithButton, getFocusedKey, replaceChildrenInPlace, restoreFocus } from "./panel-elements.ts";
import { createPanelStore, getProviderRowKey, type PanelState, type PanelTab } from "./panel-store.ts";
import type { ImageModelRef, NewPinnedImageModel, Provider } from "./protocol.ts";
import { addProviderFocusKey, createProvidersView } from "./providers-view.ts";
import { startRefreshSchedule } from "./refresh-schedule.ts";
import { createRowLock } from "./row-lock.ts";
import { createSectionMemory } from "./section-memory.ts";
import { createRestartNotice } from "./restart-notice.ts";
import type { RouterAdminPort } from "./router-admin-port.ts";

const refreshEveryMs = 60 * 1000;
const visibilityCheckEveryMs = 1000;
const imageJobCheckEveryMs = 1000;

export type PanelOptions = {
	initialTab?: PanelTab;
	onTabChange?(tab: PanelTab): void;
	initialCollapsedSectionIds?: string[];
	onCollapsedSectionsChange?(collapsedSectionIds: string[]): void;
};

function isPanelVisible(): boolean {
	return document.visibilityState === "visible" && document.documentElement.getClientRects().length > 0;
}

function createLoadErrorNote(state: PanelState, retry: () => void, translate: Translate): HTMLElement | undefined {
	if (state.loadError === null) return undefined;
	const params = { error: state.loadError, advice: translate("panel.loadAdvice") };
	if (state.config) return createNote(translate("panel.refreshFailed", params), "danger");
	return createNoteWithButton(translate("panel.stateUnavailable", params), translate("panel.retry"), retry);
}

/** Draws the panel into `root`, starts its refresh schedule and returns a function that stops both. */
export function mountPanel(root: HTMLElement, admin: RouterAdminPort, translator: Translator, options: PanelOptions = {}): () => void {
	const { translate } = translator;
	const store = createPanelStore(admin, translate, options.initialTab);
	const sections = createSectionMemory(options.initialCollapsedSectionIds ?? [], (collapsedSectionIds) => options.onCollapsedSectionsChange?.(collapsedSectionIds));

	function refreshImages() {
		if (store.getState().tab !== "images") return;
		void imagesStore.refresh();
		void libraryStore.refresh();
	}

	function refreshImagesByHand() {
		imagesStore.clearStartError();
		refreshImages();
	}

	function refreshByHand() {
		void store.refreshByHand();
		refreshImagesByHand();
	}

	const refreshButton = createIconButton({ label: translate("panel.refresh"), icon: "refresh", onClick: refreshByHand });
	const title = document.createElement("h1");
	title.className = "ds-title router-title";
	title.textContent = "Claude Router";
	const header = document.createElement("header");
	header.className = "router-header";
	header.append(title, refreshButton);

	const imagesStore = createImagesStore(admin, translate, { onImageMade: () => void libraryStore.refresh() });
	const libraryStore = createLibraryStore(admin, translate, { onMovedToTrash: imagesStore.forget });

	function selectTab(tab: PanelTab) {
		store.selectTab(tab);
		options.onTabChange?.(tab);
		refreshImages();
	}

	const tabs = createTabs({
		label: translate("panel.viewLabel"),
		value: store.getState().tab,
		items: [
			{ id: "models", label: translate("panel.tab.models") },
			{ id: "images", label: translate("panel.tab.images") },
			{ id: "providers", label: translate("panel.tab.providers") },
		],
		onChange: (tab) => selectTab(tab as PanelTab),
	});
	const tabsBar = document.createElement("div");
	tabsBar.className = "router-tabs";
	tabsBar.append(tabs.element);

	const content = document.createElement("main");
	content.className = "router-content";
	const rowLock = createRowLock(content);
	const panel = document.createElement("div");
	panel.className = "router-panel";
	panel.append(header, tabsBar, content);
	root.append(panel);

	const openAddDialog = () => {
		const { config } = store.getState();
		if (config) openProviderDialog(translate, config, undefined, store, () => restoreFocus(content, addProviderFocusKey));
	};
	const openEditDialog = (provider: Provider) => {
		const { config } = store.getState();
		if (config) openProviderDialog(translate, config, provider, store, () => restoreFocus(content, { row: getProviderRowKey(provider.id), action: "edit" }));
	};
	const openRenameDialog = (rowKey: string, providerId: string, model: string) => {
		const { config } = store.getState();
		if (!config) return;
		const name = getModelName(config.modelNames, providerId, model);
		openRenameModelDialog(
			translate,
			{ id: model, name, defaultName: calculateDefaultModelName(model) },
			{ renameModel: (newName) => store.renameModel(providerId, model, newName) },
			() => restoreFocus(content, { row: rowKey, action: "rename" }),
		);
	};
	const openImageModelDialog = (rowKey: string, imageModel: ImageModelRef) => {
		const { config } = store.getState();
		if (!config) return;
		const { providerId, model } = imageModel;
		const pinned = config.imageSettings.pinnedModels.find((candidate) => isSameImageModel(candidate, imageModel));
		openRenameModelDialog(
			translate,
			{ id: model, name: getModelName(config.modelNames, providerId, model), defaultName: calculateDefaultModelName(model), steps: pinned?.steps },
			{
				renameModel: (name) => store.renameModel(providerId, model, name),
				...(pinned && { setSteps: (steps: number | undefined) => store.setImageModelSteps(imageModel, steps) }),
			},
			() => restoreFocus(content, { row: rowKey, action: "rename" }),
		);
	};
	const modelsActions = {
		openImageModelDialog,
		pinImageModel: (imageModel: NewPinnedImageModel) => void store.pinImageModel(imageModel),
		unpinImageModel: (imageModel: ImageModelRef) => void store.unpinImageModel(imageModel),
		setDefaultImageModel: (imageModel: ImageModelRef) => void store.setDefaultImageModel(imageModel),
		openRenameModelDialog: openRenameDialog,
		pinModel: (providerId: string, model: string) => void store.pinModel(providerId, model),
		unpinModel: (model: string) => void store.unpinModel(model),
		routeHaikuTo: (rowKey: string, haikuRoute: { providerId: string; model: string }) => void store.setHaikuRoute(rowKey, haikuRoute),
		restoreHaikuToAnthropic: (rowKey: string) => void store.setHaikuRoute(rowKey, undefined),
		openAddProviderDialog: openAddDialog,
	};
	const providersActions = {
		openAddProviderDialog: openAddDialog,
		openEditProviderDialog: openEditDialog,
		openModelTasksDialog: (provider: Provider) => openModelTasksDialog(translate, store, provider, () => restoreFocus(content, { row: getProviderRowKey(provider.id), action: "tasks" })),
		setDefaultProvider: (provider: { id: string; name: string }) => void store.setDefaultProvider(provider.id, provider.name),
		requestProviderRemoval(provider: { id: string; name: string }) {
			const { config } = store.getState();
			const listPinnedNames = (pinnedModels: { providerId?: string; model: string }[] = []) =>
				pinnedModels.filter((pinned) => pinned.providerId === provider.id).map((pinned) => getModelName(config!.modelNames, provider.id, pinned.model));
			const chatModels = listPinnedNames(config?.pinnedModels);
			const imageModels = listPinnedNames(config?.imageSettings.pinnedModels);
			const consequences = [
				...(chatModels.length > 0 ? [translate("removal.description", { models: chatModels.join(", ") })] : []),
				...(imageModels.length > 0 ? [translate("removal.imageModels", { models: imageModels.join(", ") })] : []),
			];
			if (consequences.length === 0) return void store.removeProvider(provider.id, provider.name);
			openConfirmDialog(
				translate,
				{
					title: translate("removal.title", { provider: provider.name }),
					description: consequences.join(" "),
					confirmLabel: translate("removal.confirm"),
				},
				() => {
					// The dialog closes at once, and the second click of a double click would press what lies under it.
					rowLock.lock();
					void store.removeProvider(provider.id, provider.name);
				},
				() => restoreFocus(content, { row: `provider:${provider.id}`, action: "remove" }),
			);
		},
	};

	function openImageModels() {
		sections.setExpanded(imageModelsSectionId, true);
		tabs.setValue("models");
		const toggle = content.querySelector<HTMLElement>(`[data-focus-row="section:${imageModelsSectionId}"]`);
		toggle?.scrollIntoView({ block: "start" });
		toggle?.focus({ preventScroll: true });
	}

	const libraryView = createLibraryView(libraryStore, { reuseImage: (details) => imagesView.fillForm(details), editImage: (path) => imagesView.editImage(path) }, sections, translator);
	libraryStore.subscribe(libraryView.sync);
	const photosStore = createPhotosStore(admin, translate, { onFirstPhotoAdded: () => imagesView.followPhotoSize() });
	const imagesView = createImagesView(
		imagesStore,
		photosStore,
		{
			openModels: openImageModels,
			openProviders: () => tabs.setValue("providers"),
			openImageSizes: (limits, onClose) => openImageSizesDialog(translate, store, limits, onClose),
			listTimings: () => libraryStore.getState().timings,
		},
		libraryView.element,
		translator,
	);
	imagesStore.subscribe(imagesView.sync);
	photosStore.subscribe(imagesView.sync);
	libraryStore.subscribe(imagesView.syncEstimate);

	const restartNotice = createRestartNotice(translate, () => void store.restartRouter().then(refreshImagesByHand));

	function createBody(state: PanelState): HTMLElement[] {
		if (!state.config) return [];
		if (state.tab === "models") return createModelsView(state, modelsActions, sections, translator);
		if (state.tab === "providers") return createProvidersView(state, providersActions, sections, translate);
		return state.config.providers.length === 0 ? [createNoProviderNote(translate, openAddDialog)] : [imagesView.element];
	}

	let lastDrawnKey = "";
	let lastDrawnTab: PanelTab | undefined;
	function draw() {
		const state = store.getState();
		refreshButton.disabled = state.isRefreshing;
		restartNotice.sync(state);
		imagesView.showPanelState(state);
		if (state.config) libraryView.showModelNames(state.config.modelNames);
		// Refreshing or finishing a refresh with the same data must not rebuild the rows under the pointer.
		const drawnKey = JSON.stringify([state.config, state.catalogs, state.loadError, state.rowErrors, state.busyRowKeys, state.tab]);
		if (drawnKey === lastDrawnKey) return;
		lastDrawnKey = drawnKey;
		const focused = getFocusedKey(content);
		const loadError = createLoadErrorNote(state, () => void store.refresh(), translate);
		const body = createBody(state);
		const loading = !state.config && state.loadError === null ? [createNote(translate("panel.loading"))] : [];
		const drawn = [...(loadError ? [loadError] : []), ...loading, ...body];
		const replaceContent = () => replaceChildrenInPlace(content, drawn);
		if (state.tab === lastDrawnTab) rowLock.redraw(replaceContent);
		else replaceContent();
		lastDrawnTab = state.tab;
		restoreFocus(content, focused);
	}
	store.subscribe(draw);
	draw();

	function refresh() {
		void store.refresh();
		refreshImages();
	}
	refresh();

	const imageJobTimer = setInterval(() => {
		if (store.getState().tab !== "images" || !isPanelVisible()) return;
		imagesView.syncElapsed();
		void imagesStore.pollRunningJob();
	}, imageJobCheckEveryMs);
	const stopSchedule = startRefreshSchedule({
		refresh,
		isVisible: isPanelVisible,
		getNowMs: Date.now,
		staleAfterMs: refreshEveryMs,
		checkEveryMs: visibilityCheckEveryMs,
	});
	return () => {
		stopSchedule();
		clearInterval(imageJobTimer);
		restartNotice.dismiss();
		panel.remove();
	};
}
