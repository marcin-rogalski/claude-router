import { createBadge, createHint, createIconButton, createList, createListRow, createMeta, createStatusIcon } from "orca-plugin-ui";
import { formatAddress, formatModelCount } from "./format.ts";
import { createNote, createNoteWithButton, setFocusKey } from "./panel-elements.ts";
import { getProviderRowKey, type PanelState } from "./panel-store.ts";
import type { Provider, ProviderCatalog } from "./protocol.ts";
import { createRememberedSection, type SectionMemory } from "./section-memory.ts";

export type ProvidersViewActions = {
	openAddProviderDialog(): void;
	setDefaultProvider(provider: Provider): void;
	requestProviderRemoval(provider: Provider): void;
};

export const addProviderFocusKey = { row: "providers-head", action: "add" };

function describeProviderFailure(provider: Provider, error: string): string {
	return `${error}. Uruchom ${provider.name} albo popraw jego adres: usuń go i dodaj jeszcze raz.`;
}

function createProviderStatusIcon(provider: Provider, catalog: ProviderCatalog | undefined): HTMLElement {
	if (!catalog) return createStatusIcon({ state: "pending", text: `Sprawdzam ${provider.name}…` });
	if (!catalog.isReachable) return createStatusIcon({ state: "down", text: describeProviderFailure(provider, catalog.error) });
	return createStatusIcon({ state: "ok", text: `${provider.name} działa, ${formatModelCount(catalog.models.length)}` });
}

function createProviderRow(provider: Provider, catalog: ProviderCatalog | undefined, state: PanelState, actions: ProvidersViewActions): HTMLElement {
	const rowKey = getProviderRowKey(provider.id);
	const isBusy = state.busyRowKeys.includes(rowKey);
	const info: Node[] = [];
	if (provider.isDefault) info.push(createBadge("domyślny"));
	if (catalog?.isReachable) info.push(createMeta(formatModelCount(catalog.models.length)));

	// The default provider takes every model without a pin, so it cannot go until another one takes over.
	const rowActions = provider.isDefault
		? []
		: [
				setFocusKey(
					createIconButton({ label: `Ustaw ${provider.name} jako domyślny`, icon: "star", isDisabled: isBusy, onClick: () => actions.setDefaultProvider(provider) }),
					rowKey,
					"default",
				),
				setFocusKey(
					createIconButton({ label: `Usuń ${provider.name}`, icon: "trash", variant: "danger", isDisabled: isBusy, onClick: () => actions.requestProviderRemoval(provider) }),
					rowKey,
					"remove",
				),
			];

	const row = createListRow({ title: provider.name, subtitle: formatAddress(provider.baseUrl), leading: createProviderStatusIcon(provider, catalog), info, actions: rowActions });
	row.setAttribute("aria-busy", String(isBusy));
	const wrapper = document.createElement("div");
	wrapper.append(row);
	const rowError = state.rowErrors[rowKey];
	if (rowError !== undefined) wrapper.append(createNote(rowError, "danger"));
	return wrapper;
}

export function createProvidersView(state: PanelState, actions: ProvidersViewActions, sections: SectionMemory): HTMLElement[] {
	const { config, catalogs } = state;
	if (!config) return [];
	const addButton = setFocusKey(
		createIconButton({ label: "Dodaj providera", icon: "plus", onClick: actions.openAddProviderDialog }),
		addProviderFocusKey.row,
		addProviderFocusKey.action,
	);
	const sectionId = "providers";
	if (config.providers.length === 0) {
		const emptyNote = createNoteWithButton("Nie ma jeszcze providera. Dodaj oMLX, LM Studio albo Ollamę, żeby zobaczyć ich modele.", "Dodaj providera", actions.openAddProviderDialog);
		return [createRememberedSection(sections, { sectionId, title: "Providerzy", actions: [addButton], content: [emptyNote] })];
	}
	const catalogsByProviderId = new Map((catalogs ?? []).map((catalog) => [catalog.providerId, catalog]));
	const providerList = createList(config.providers.map((provider) => createProviderRow(provider, catalogsByProviderId.get(provider.id), state, actions)));
	const defaultProviderHint = createHint({ text: "Model bez przypięcia idzie do providera domyślnego." });
	defaultProviderHint.classList.add("router-hint");
	return [createRememberedSection(sections, { sectionId, title: "Providerzy", actions: [addButton], content: [providerList] }), defaultProviderHint];
}
