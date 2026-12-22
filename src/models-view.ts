import { createBadge, createIconButton, createList, createListGroupLabel, createListHead, createListRow, createMeta, createStatus } from "orca-plugin-ui";
import { describeEngineType, formatModelSize } from "./format.ts";
import { createGroupLabelWithStatus, createNote, createNoteWithButton, setFocusKey } from "./panel-elements.ts";
import { getModelRowKey, haikuNoteKey, type PanelState } from "./panel-store.ts";
import type { CatalogModel, HaikuRoute, Provider, ProviderCatalog, RouterConfig } from "./protocol.ts";

export type ModelsViewActions = {
	pinModel(providerId: string, model: string): void;
	unpinModel(model: string): void;
	routeHaikuTo(rowKey: string, haikuRoute: HaikuRoute): void;
	restoreHaikuToAnthropic(rowKey: string): void;
	openAddProviderDialog(): void;
};

type ModelRowInput = {
	model: string;
	providerId: string | undefined;
	isPinned: boolean;
	catalogModel: CatalogModel | undefined;
	problem: string | undefined;
	canRouteHaiku: boolean;
};

function createRowError(state: PanelState, rowKey: string): HTMLElement | undefined {
	const message = state.rowErrors[rowKey];
	return message === undefined ? undefined : createNote(message, "danger");
}

function createModelRow(input: ModelRowInput, state: PanelState, actions: ModelsViewActions, isHaikuModel: boolean): HTMLElement {
	const rowKey = getModelRowKey(input.model);
	const isBusy = state.busyRowKeys.includes(rowKey);
	const info: Node[] = [];
	if (isHaikuModel) info.push(createBadge("haiku"));
	if (input.problem) info.push(createStatus({ state: "down", text: input.problem }));
	if (input.catalogModel?.isLoaded) info.push(createMeta("w pamięci"));
	if (input.catalogModel?.sizeBytes !== undefined) info.push(createMeta(formatModelSize(input.catalogModel.sizeBytes)));

	const rowActions: HTMLElement[] = [];
	if (isHaikuModel) {
		rowActions.push(
			setFocusKey(
				createIconButton({ label: "Przywróć haiku do Anthropic", icon: "route", isDisabled: isBusy, onClick: () => actions.restoreHaikuToAnthropic(rowKey) }),
				rowKey,
				"haiku",
			),
		);
	} else if (input.canRouteHaiku && input.providerId !== undefined) {
		const haikuRoute = { providerId: input.providerId, model: input.model };
		rowActions.push(
			setFocusKey(createIconButton({ label: "Kieruj tu haiku", icon: "route", isDisabled: isBusy, onClick: () => actions.routeHaikuTo(rowKey, haikuRoute) }), rowKey, "haiku"),
		);
	}
	if (input.isPinned) {
		rowActions.push(setFocusKey(createIconButton({ label: "Odepnij", icon: "pin-off", isDisabled: isBusy, onClick: () => actions.unpinModel(input.model) }), rowKey, "pin"));
	} else if (input.providerId !== undefined) {
		const providerId = input.providerId;
		rowActions.push(setFocusKey(createIconButton({ label: "Przypnij", icon: "pin", isDisabled: isBusy, onClick: () => actions.pinModel(providerId, input.model) }), rowKey, "pin"));
	}

	const row = createListRow({ title: input.model, info, actions: rowActions });
	row.setAttribute("aria-busy", String(isBusy));
	const wrapper = document.createElement("div");
	wrapper.append(row);
	const error = createRowError(state, rowKey);
	if (error) wrapper.append(error);
	return wrapper;
}

function describePinnedProblem(pinned: RouterConfig["pinnedModels"][number], catalog: ProviderCatalog | undefined): string | undefined {
	if (pinned.providerId === undefined) return "brak providera";
	if (!catalog) return undefined;
	if (!catalog.isReachable) return "nie odpowiada";
	return catalog.models.some((model) => model.id === pinned.model) ? undefined : "brak u providera";
}

function createUnreachableNote(provider: Provider, catalog: Extract<ProviderCatalog, { isReachable: false }>): HTMLElement {
	return createNote(`${catalog.error}. Uruchom ${provider.name} albo sprawdź jego adres na karcie Providerzy. Przypięte modele zostają.`, "danger");
}

function createEmptyProvidersView(actions: ModelsViewActions): HTMLElement[] {
	return [
		createNoteWithButton("Nie ma jeszcze providera. Dodaj oMLX, LM Studio albo Ollamę, żeby zobaczyć ich modele.", "Dodaj providera", actions.openAddProviderDialog),
	];
}

export function createModelsView(state: PanelState, actions: ModelsViewActions): HTMLElement[] {
	const { config, catalogs } = state;
	if (!config) return [];
	if (config.providers.length === 0) return createEmptyProvidersView(actions);

	const catalogsByProviderId = new Map((catalogs ?? []).map((catalog) => [catalog.providerId, catalog]));
	const pinnedModelIds = new Set(config.pinnedModels.map((pinned) => pinned.model));
	const haikuRoute = config.haikuRoute;
	const isHaiku = (providerId: string | undefined, model: string) =>
		haikuRoute?.model === model && (providerId === undefined || haikuRoute.providerId === providerId);
	let isHaikuShown = false;
	const createRow = (input: ModelRowInput) => {
		const isHaikuModel = isHaiku(input.providerId, input.model);
		isHaikuShown ||= isHaikuModel;
		return createModelRow(input, state, actions, isHaikuModel);
	};

	const pinnedRows = config.pinnedModels.map((pinned) => {
		const catalog = pinned.providerId === undefined ? undefined : catalogsByProviderId.get(pinned.providerId);
		return createRow({
			model: pinned.model,
			providerId: pinned.providerId,
			isPinned: true,
			catalogModel: catalog?.models.find((model) => model.id === pinned.model),
			problem: describePinnedProblem(pinned, catalog),
			canRouteHaiku: catalog?.isReachable === true,
		});
	});

	const availableElements: HTMLElement[] = [];
	const nonChatRows: HTMLElement[] = [];
	for (const provider of config.providers) {
		const catalog = catalogsByProviderId.get(provider.id);
		if (!catalog) continue;
		if (!catalog.isReachable) {
			availableElements.push(createGroupLabelWithStatus(provider.name, "nie odpowiada"), createUnreachableNote(provider, catalog));
			continue;
		}
		const unpinnedModels = catalog.models.filter((model) => !pinnedModelIds.has(model.id));
		const chatRows = unpinnedModels
			.filter((model) => model.canChat)
			.map((model) => createRow({ model: model.id, providerId: provider.id, isPinned: false, catalogModel: model, problem: undefined, canRouteHaiku: true }));
		if (chatRows.length > 0) availableElements.push(createListGroupLabel(provider.name), createList(chatRows));
		for (const model of unpinnedModels.filter((candidate) => !candidate.canChat)) {
			const description = describeEngineType(model.engineType);
			nonChatRows.push(createListRow({ title: model.id, info: description ? [createMeta(description)] : [] }));
		}
	}
	if (nonChatRows.length > 0) availableElements.push(createListGroupLabel("Bez czatu"), createList(nonChatRows));
	if (catalogs === null) availableElements.push(createNote("Wczytuję modele od providerów…"));
	else if (availableElements.length === 0) availableElements.push(createNote("Wszystkie modele są przypięte albo providerzy nie mają innych."));

	const elements: HTMLElement[] = [];
	if (haikuRoute && !isHaikuShown) {
		const rowKey = haikuNoteKey;
		elements.push(
			createNoteWithButton(
				`Haiku idzie do ${haikuRoute.model}, którego teraz nie widać na liście. Uruchom jego providera albo przywróć Anthropic.`,
				"Przywróć haiku",
				() => actions.restoreHaikuToAnthropic(rowKey),
			),
		);
		const error = createRowError(state, rowKey);
		if (error) elements.push(error);
	}
	elements.push(createListHead({ title: "Przypięte", meta: "widoczne w /model" }));
	if (pinnedRows.length === 0) elements.push(createNote("Nic nie jest przypięte. Przypnij model z listy poniżej, a pojawi się w /model."));
	else elements.push(createList(pinnedRows));
	elements.push(createListHead({ title: "Dostępne" }), ...availableElements);
	return elements;
}
