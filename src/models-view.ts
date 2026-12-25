import { getModelName } from "../model-names.mjs";
import { canChat } from "../runtime/model-tasks.mjs";
import type { Translate, Translator } from "../runtime/i18n/translator.mjs";
import { createBadge, createHint, createIconButton, createList, createListRow, createStatusIcon } from "orca-plugin-ui";
import { formatModelCount, formatModelSize } from "./format.ts";
import { createImageModelsSection, type ImageModelsViewActions } from "./image-models-view.ts";
import { createNote, createNoProviderNote, createNoteWithButton, setFocusKey } from "./panel-elements.ts";
import { getModelRowKey, haikuNoteKey, type PanelState } from "./panel-store.ts";
import { createRememberedSection, type SectionMemory } from "./section-memory.ts";
import type { CatalogModel, HaikuRoute, Provider, ProviderCatalog, RouterConfig } from "./protocol.ts";

export type ModelsViewActions = ImageModelsViewActions & {
	pinModel(providerId: string, model: string): void;
	unpinModel(model: string): void;
	openRenameModelDialog(rowKey: string, providerId: string, model: string): void;
	routeHaikuTo(rowKey: string, haikuRoute: HaikuRoute): void;
	restoreHaikuToAnthropic(rowKey: string): void;
	openAddProviderDialog(): void;
};

type ModelRowInput = {
	model: string;
	name: string;
	providerId: string | undefined;
	providerName: string | undefined;
	isPinned: boolean;
	catalogModel: CatalogModel | undefined;
	problem: string | undefined;
	canRouteHaiku: boolean;
};

function describeModel(name: string, model: string): string {
	return name === model ? model : `${name} (${model})`;
}

function createRowError(state: PanelState, rowKey: string): HTMLElement | undefined {
	const message = state.rowErrors[rowKey];
	return message === undefined ? undefined : createNote(message, "danger");
}

function describeModelRow(input: ModelRowInput, translator: Translator): string {
	const size = input.catalogModel?.sizeBytes === undefined ? undefined : formatModelSize(input.catalogModel.sizeBytes, translator.locale);
	const parts = [input.isPinned ? input.providerName : undefined, size].filter((part) => part !== undefined);
	return parts.length === 0 ? translator.translate("models.sizeUnknown") : parts.join(" · ");
}

/** A pinned row shows a pin, or the problem with its pin; a row that is not pinned leaves the slot empty. */
function createModelStatusIcon(input: ModelRowInput, translate: Translate): HTMLElement | undefined {
	if (input.problem) return createStatusIcon({ state: "down", text: input.problem });
	return input.isPinned ? createStatusIcon({ state: "pinned", text: translate("models.pinned") }) : undefined;
}

function createModelRow(input: ModelRowInput, state: PanelState, actions: ModelsViewActions, isHaikuModel: boolean, translator: Translator): HTMLElement {
	const { translate } = translator;
	const rowKey = getModelRowKey(input.model);
	const isBusy = state.busyRowKeys.includes(rowKey);
	const info: Node[] = [];
	if (isHaikuModel) info.push(createBadge({ text: translate("models.badgeHaiku") }));
	if (input.catalogModel?.isLoaded) info.push(createBadge({ text: translate("models.badgeInMemory") }));

	const rowActions: HTMLElement[] = [];
	if (isHaikuModel) {
		rowActions.push(
			setFocusKey(
				createIconButton({ label: translate("models.restoreHaiku"), icon: "route", isDisabled: isBusy, onClick: () => actions.restoreHaikuToAnthropic(rowKey) }),
				rowKey,
				"haiku",
			),
		);
	} else if (input.canRouteHaiku && input.providerId !== undefined) {
		const haikuRoute = { providerId: input.providerId, model: input.model };
		rowActions.push(
			setFocusKey(createIconButton({ label: translate("models.routeHaiku"), icon: "route", isDisabled: isBusy, onClick: () => actions.routeHaikuTo(rowKey, haikuRoute) }), rowKey, "haiku"),
		);
	}
	if (input.isPinned) {
		rowActions.push(setFocusKey(createIconButton({ label: translate("models.unpin"), icon: "pin-off", isDisabled: isBusy, onClick: () => actions.unpinModel(input.model) }), rowKey, "pin"));
	} else if (input.providerId !== undefined) {
		const providerId = input.providerId;
		rowActions.push(setFocusKey(createIconButton({ label: translate("models.pin"), icon: "pin", isDisabled: isBusy, onClick: () => actions.pinModel(providerId, input.model) }), rowKey, "pin"));
	}

	if (input.providerId !== undefined) {
		const providerId = input.providerId;
		rowActions.push(setFocusKey(createIconButton({ label: translate("models.rename"), icon: "edit", isDisabled: isBusy, onClick: () => actions.openRenameModelDialog(rowKey, providerId, input.model) }), rowKey, "rename"));
	}

	const row = createListRow({ title: input.name, subtitle: describeModelRow(input, translator), leading: createModelStatusIcon(input, translate), info, actions: rowActions });
	row.setAttribute("aria-busy", String(isBusy));
	// Only the text carries the ID: a title on the whole row would also show over the action buttons' own tooltips.
	if (input.name !== input.model) row.querySelector<HTMLElement>(".ds-list-row__text")!.title = input.model;
	const wrapper = document.createElement("div");
	wrapper.append(row);
	const error = createRowError(state, rowKey);
	if (error) wrapper.append(error);
	return wrapper;
}

function describePinnedProblem(
	pinned: RouterConfig["pinnedModels"][number],
	providers: Provider[],
	catalog: ProviderCatalog | undefined,
	translate: Translate,
): string | undefined {
	if (pinned.providerId === undefined) return translate("models.pinnedProviderGone");
	if (!catalog) return undefined;
	const providerName = providers.find((provider) => provider.id === pinned.providerId)?.name ?? translate("models.providerFallbackName");
	if (!catalog.isReachable) return describeUnreachableProvider(providerName, catalog.error, translate);
	if (catalog.chatModelsError !== undefined) return translate("providers.chatListFailed", { error: catalog.chatModelsError });
	return catalog.models.some((model) => model.id === pinned.model && canChat(model)) ? undefined : translate("models.providerLostModel", { provider: providerName });
}

function describeUnreachableProvider(providerName: string, error: string, translate: Translate): string {
	return translate("models.providerUnreachable", { error, provider: providerName });
}

function findChatListFailure(provider: Provider, catalog: ProviderCatalog, translate: Translate): { summary: string; text: string } | undefined {
	if (!catalog.isReachable) return { summary: translate("models.notResponding"), text: describeUnreachableProvider(provider.name, catalog.error, translate) };
	if (catalog.chatModelsError === undefined) return undefined;
	return { summary: translate("models.chatListFailed"), text: translate("providers.chatListFailed", { error: catalog.chatModelsError }) };
}

function createSpacedHint(text: string): HTMLElement {
	const hint = createHint({ text });
	hint.classList.add("router-hint");
	return hint;
}

function createEmptyProvidersView(actions: ModelsViewActions, translate: Translate): HTMLElement[] {
	return [createNoProviderNote(translate, actions.openAddProviderDialog)];
}

export function createModelsView(state: PanelState, actions: ModelsViewActions, sections: SectionMemory, translator: Translator): HTMLElement[] {
	const { translate } = translator;
	const { config, catalogs } = state;
	if (!config) return [];
	if (config.providers.length === 0) return createEmptyProvidersView(actions, translate);

	const catalogsByProviderId = new Map((catalogs ?? []).map((catalog) => [catalog.providerId, catalog]));
	const pinnedModelIds = new Set(config.pinnedModels.map((pinned) => pinned.model));
	const haikuRoute = config.haikuRoute;
	const isHaiku = (providerId: string | undefined, model: string) =>
		haikuRoute?.model === model && (providerId === undefined || haikuRoute.providerId === providerId);
	let isHaikuShown = false;
	const createRow = (input: ModelRowInput) => {
		const isHaikuModel = isHaiku(input.providerId, input.model);
		isHaikuShown ||= isHaikuModel;
		return createModelRow(input, state, actions, isHaikuModel, translator);
	};

	const pinnedRows = config.pinnedModels.map((pinned) => {
		const catalog = pinned.providerId === undefined ? undefined : catalogsByProviderId.get(pinned.providerId);
		return createRow({
			model: pinned.model,
			name: getModelName(config.modelNames, pinned.providerId, pinned.model),
			providerId: pinned.providerId,
			providerName: pinned.providerName,
			isPinned: true,
			catalogModel: catalog?.models.find((model) => model.id === pinned.model),
			problem: describePinnedProblem(pinned, config.providers, catalog, translate),
			canRouteHaiku: catalog?.isReachable === true && catalog.chatModelsError === undefined,
		});
	});

	const availableElements: HTMLElement[] = [];
	for (const provider of config.providers) {
		const catalog = catalogsByProviderId.get(provider.id);
		if (!catalog) continue;
		const sectionId = `provider:${provider.id}`;
		const failure = findChatListFailure(provider, catalog, translate);
		if (failure) {
			availableElements.push(
				createRememberedSection(sections, {
					sectionId,
					title: provider.name,
					meta: failure.summary,
					actions: [createStatusIcon({ state: "down", text: failure.text, tooltipAlign: "end" })],
					content: [createHint({ text: translate("models.pinnedStay") })],
				}),
			);
			continue;
		}
		const chatRows = catalog.models
			.filter((model) => canChat(model) && !pinnedModelIds.has(model.id))
			.map((model) => createRow({ model: model.id, name: getModelName(config.modelNames, provider.id, model.id), providerId: provider.id, providerName: provider.name, isPinned: false, catalogModel: model, problem: undefined, canRouteHaiku: true }));
		if (chatRows.length > 0) {
			availableElements.push(createRememberedSection(sections, { sectionId, title: provider.name, meta: formatModelCount(chatRows.length, translate), content: [createList({ rows: chatRows })] }));
		}
	}
	const availableHintText =
		catalogs === null ? translate("models.loadingCatalogs") : availableElements.length === 0 ? translate("models.allPinned") : undefined;
	if (availableHintText !== undefined) availableElements.push(createSpacedHint(availableHintText));

	const elements: HTMLElement[] = [];
	if (haikuRoute && !isHaikuShown) {
		const rowKey = haikuNoteKey;
		const note = createNoteWithButton(
			translate("models.haikuUnlisted", { model: describeModel(getModelName(config.modelNames, haikuRoute.providerId, haikuRoute.model), haikuRoute.model) }),
			translate("models.restoreHaikuButton"),
			() => actions.restoreHaikuToAnthropic(rowKey),
		);
		setFocusKey(note.querySelector("button")!, rowKey, "haiku");
		elements.push(note);
		const error = createRowError(state, rowKey);
		if (error) elements.push(error);
	}
	const pinnedContent = pinnedRows.length === 0 ? createHint({ text: translate("models.nothingPinned") }) : createList({ rows: pinnedRows });
	elements.push(
		createRememberedSection(sections, {
			sectionId: "pinned",
			title: translate("models.pinnedSection"),
			meta: pinnedRows.length === 0 ? undefined : formatModelCount(pinnedRows.length, translate),
			content: [pinnedContent],
		}),
		createImageModelsSection(state, config, actions, sections, translator),
		...availableElements,
	);
	return elements;
}
