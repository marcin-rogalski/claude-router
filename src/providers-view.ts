import type { Translate } from "../runtime/i18n/translator.mjs";
import { createBadge, createHint, createIconButton, createList, createListRow, createMeta, createStatusIcon } from "orca-plugin-ui";
import { formatAddress, formatModelCount } from "./format.ts";
import { createElement, createNote, createNoProviderNote, setFocusKey } from "./panel-elements.ts";
import { getProviderRowKey, type PanelState } from "./panel-store.ts";
import type { Provider, ProviderCapabilities, ProviderCatalog } from "./protocol.ts";
import { createRememberedSection, type SectionMemory } from "./section-memory.ts";

export type ProvidersViewActions = {
	openAddProviderDialog(): void;
	openEditProviderDialog(provider: Provider): void;
	setDefaultProvider(provider: Provider): void;
	requestProviderRemoval(provider: Provider): void;
};

function createCapabilityBadges({ canChat, canGenerateImages }: ProviderCapabilities, translate: Translate): HTMLElement | undefined {
	const badges = [...(canChat ? [translate("providers.canChat")] : []), ...(canGenerateImages ? [translate("providers.canGenerateImages")] : [])];
	return badges.length === 0 ? undefined : createElement("router-provider-badges", ...badges.map((text) => createBadge({ text })));
}

export const addProviderFocusKey = { row: "providers-head", action: "add" };

function describeProviderFailure(provider: Provider, error: string, translate: Translate): string {
	return translate("providers.failure", { error, provider: provider.name });
}

function createProviderStatusIcon(provider: Provider, catalog: ProviderCatalog | undefined, translate: Translate): HTMLElement {
	if (!catalog) return createStatusIcon({ state: "pending", text: translate("providers.checking", { provider: provider.name }) });
	if (!catalog.isReachable) return createStatusIcon({ state: "down", text: describeProviderFailure(provider, catalog.error, translate) });
	if (catalog.chatModelsError !== undefined) return createStatusIcon({ state: "down", text: translate("providers.chatListFailed", { error: catalog.chatModelsError }) });
	return createStatusIcon({ state: "ok", text: translate("providers.working", { provider: provider.name, models: formatModelCount(catalog.models.length, translate) }) });
}

function createProviderRow(provider: Provider, catalog: ProviderCatalog | undefined, state: PanelState, actions: ProvidersViewActions, translate: Translate): HTMLElement {
	const rowKey = getProviderRowKey(provider.id);
	const isBusy = state.busyRowKeys.includes(rowKey);
	const info: Node[] = [];
	if (provider.isDefault) info.push(createBadge({ text: translate("providers.default") }));
	if (catalog?.isReachable && catalog.chatModelsError === undefined) info.push(createMeta({ text: formatModelCount(catalog.models.length, translate) }));

	const rowActions = [
		setFocusKey(
			createIconButton({ label: translate("providers.edit", { provider: provider.name }), icon: "edit", isDisabled: isBusy, onClick: () => actions.openEditProviderDialog(provider) }),
			rowKey,
			"edit",
		),
		setFocusKey(
			createIconButton({
				label: translate("providers.makeDefault", { provider: provider.name }),
				icon: "star",
				isDisabled: isBusy,
				unavailableReason: provider.isDefault ? translate("providers.alreadyDefault", { provider: provider.name }) : undefined,
				onClick: () => actions.setDefaultProvider(provider),
			}),
			rowKey,
			"default",
		),
		setFocusKey(
			createIconButton({
				label: translate("providers.remove", { provider: provider.name }),
				icon: "trash",
				variant: "danger",
				isDisabled: isBusy,
				unavailableReason: provider.isDefault ? translate("providers.cannotRemoveDefault") : undefined,
				onClick: () => actions.requestProviderRemoval(provider),
			}),
			rowKey,
			"remove",
		),
	];

	const row = createListRow({ title: provider.name, subtitle: formatAddress(provider.baseUrl), leading: createProviderStatusIcon(provider, catalog, translate), info, actions: rowActions });
	row.setAttribute("aria-busy", String(isBusy));
	const wrapper = document.createElement("div");
	wrapper.append(row);
	const rowError = state.rowErrors[rowKey];
	if (rowError !== undefined) wrapper.append(createNote(rowError, "danger"));
	const badges = catalog?.isReachable ? createCapabilityBadges(catalog.capabilities, translate) : undefined;
	if (badges) wrapper.append(badges);
	return wrapper;
}

export function createProvidersView(state: PanelState, actions: ProvidersViewActions, sections: SectionMemory, translate: Translate): HTMLElement[] {
	const { config, catalogs } = state;
	if (!config) return [];
	const addButton = setFocusKey(
		createIconButton({ label: translate("providers.add"), icon: "plus", onClick: actions.openAddProviderDialog }),
		addProviderFocusKey.row,
		addProviderFocusKey.action,
	);
	const sectionId = "providers";
	if (config.providers.length === 0) {
		const emptyNote = createNoProviderNote(translate, actions.openAddProviderDialog);
		return [createRememberedSection(sections, { sectionId, title: translate("providers.section"), actions: [addButton], content: [emptyNote] })];
	}
	const catalogsByProviderId = new Map((catalogs ?? []).map((catalog) => [catalog.providerId, catalog]));
	const providerList = createList({ rows: config.providers.map((provider) => createProviderRow(provider, catalogsByProviderId.get(provider.id), state, actions, translate)) });
	const defaultProviderHint = createHint({ text: translate("providers.defaultHint") });
	defaultProviderHint.classList.add("router-hint");
	return [createRememberedSection(sections, { sectionId, title: translate("providers.section"), actions: [addButton], content: [providerList] }), defaultProviderHint];
}
