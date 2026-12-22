import { createBadge, createHint, createIconButton, createList, createListRow, createStatusIcon } from "orca-plugin-ui";
import { formatModelCount, formatModelSize } from "./format.ts";
import { createNote, createNoteWithButton, setFocusKey } from "./panel-elements.ts";
import { getModelRowKey, haikuNoteKey, type PanelState } from "./panel-store.ts";
import { createRememberedSection, type SectionMemory } from "./section-memory.ts";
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
	providerName: string | undefined;
	isPinned: boolean;
	catalogModel: CatalogModel | undefined;
	problem: string | undefined;
	canRouteHaiku: boolean;
};

function createRowError(state: PanelState, rowKey: string): HTMLElement | undefined {
	const message = state.rowErrors[rowKey];
	return message === undefined ? undefined : createNote(message, "danger");
}

function describeModelRow(input: ModelRowInput): string {
	const size = input.catalogModel?.sizeBytes === undefined ? undefined : formatModelSize(input.catalogModel.sizeBytes);
	const parts = [input.isPinned ? input.providerName : undefined, size].filter((part) => part !== undefined);
	return parts.length === 0 ? "rozmiar nieznany" : parts.join(" · ");
}

/** A pinned row shows a pin, or the problem with its pin; a row that is not pinned leaves the slot empty. */
function createModelStatusIcon(input: ModelRowInput): HTMLElement | undefined {
	if (input.problem) return createStatusIcon({ state: "down", text: input.problem });
	return input.isPinned ? createStatusIcon({ state: "pinned", text: "Przypięty" }) : undefined;
}

function createModelRow(input: ModelRowInput, state: PanelState, actions: ModelsViewActions, isHaikuModel: boolean): HTMLElement {
	const rowKey = getModelRowKey(input.model);
	const isBusy = state.busyRowKeys.includes(rowKey);
	const info: Node[] = [];
	if (isHaikuModel) info.push(createBadge("haiku"));
	if (input.catalogModel?.isLoaded) info.push(createBadge("w pamięci"));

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

	const row = createListRow({ title: input.model, subtitle: describeModelRow(input), leading: createModelStatusIcon(input), info, actions: rowActions });
	row.setAttribute("aria-busy", String(isBusy));
	const wrapper = document.createElement("div");
	wrapper.append(row);
	const error = createRowError(state, rowKey);
	if (error) wrapper.append(error);
	return wrapper;
}

function describePinnedProblem(pinned: RouterConfig["pinnedModels"][number], providers: Provider[], catalog: ProviderCatalog | undefined): string | undefined {
	if (pinned.providerId === undefined) return "Ten model jest przypięty do providera, którego już nie ma. Odepnij go albo dodaj providera jeszcze raz.";
	if (!catalog) return undefined;
	const providerName = providers.find((provider) => provider.id === pinned.providerId)?.name ?? "Provider";
	if (!catalog.isReachable) return describeUnreachableProvider(providerName, catalog.error);
	return catalog.models.some((model) => model.id === pinned.model) ? undefined : `${providerName} nie podaje już tego modelu. Odepnij go albo uruchom go u providera.`;
}

function describeUnreachableProvider(providerName: string, error: string): string {
	return `${error}. Uruchom ${providerName} albo sprawdź jego adres na karcie Providerzy. Przypięte modele zostają.`;
}

function createUnreachableStatusIcon(provider: Provider, catalog: Extract<ProviderCatalog, { isReachable: false }>): HTMLElement {
	return createStatusIcon({ state: "down", text: describeUnreachableProvider(provider.name, catalog.error), tooltipAlign: "end" });
}

function createSpacedHint(text: string): HTMLElement {
	const hint = createHint({ text });
	hint.classList.add("router-hint");
	return hint;
}

function createEmptyProvidersView(actions: ModelsViewActions): HTMLElement[] {
	return [
		createNoteWithButton("Nie ma jeszcze providera. Dodaj oMLX, LM Studio albo Ollamę, żeby zobaczyć ich modele.", "Dodaj providera", actions.openAddProviderDialog),
	];
}

export function createModelsView(state: PanelState, actions: ModelsViewActions, sections: SectionMemory): HTMLElement[] {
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
			providerName: pinned.providerName,
			isPinned: true,
			catalogModel: catalog?.models.find((model) => model.id === pinned.model),
			problem: describePinnedProblem(pinned, config.providers, catalog),
			canRouteHaiku: catalog?.isReachable === true,
		});
	});

	const availableElements: HTMLElement[] = [];
	for (const provider of config.providers) {
		const catalog = catalogsByProviderId.get(provider.id);
		if (!catalog) continue;
		const sectionId = `provider:${provider.id}`;
		if (!catalog.isReachable) {
			availableElements.push(
				createRememberedSection(sections, {
					sectionId,
					title: provider.name,
					meta: "nie odpowiada",
					actions: [createUnreachableStatusIcon(provider, catalog)],
					content: [createHint({ text: "Przypięte modele zostają." })],
				}),
			);
			continue;
		}
		const chatRows = catalog.models
			.filter((model) => !pinnedModelIds.has(model.id))
			.map((model) => createRow({ model: model.id, providerId: provider.id, providerName: provider.name, isPinned: false, catalogModel: model, problem: undefined, canRouteHaiku: true }));
		if (chatRows.length > 0) {
			availableElements.push(createRememberedSection(sections, { sectionId, title: provider.name, meta: formatModelCount(chatRows.length), content: [createList(chatRows)] }));
		}
	}
	const availableHintText = catalogs === null ? "Wczytuję modele od providerów…" : availableElements.length === 0 ? "Wszystkie modele są przypięte albo providerzy nie mają innych." : undefined;
	if (availableHintText !== undefined) availableElements.push(createSpacedHint(availableHintText));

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
	const pinnedContent = pinnedRows.length === 0 ? createHint({ text: "Nic nie jest przypięte. Przypnij model z listy poniżej, a pojawi się w /model." }) : createList(pinnedRows);
	elements.push(
		createRememberedSection(sections, {
			sectionId: "pinned",
			title: "Przypięte",
			meta: pinnedRows.length === 0 ? undefined : formatModelCount(pinnedRows.length),
			content: [pinnedContent],
		}),
		...availableElements,
	);
	return elements;
}
