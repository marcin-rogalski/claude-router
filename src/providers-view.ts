import { createBadge, createIconButton, createList, createListHead, createListRow, createStatus } from "orca-plugin-ui";
import { formatAddress, formatModelCount } from "./format.ts";
import { createNote, createNoteWithButton, setFocusKey } from "./panel-elements.ts";
import { getProviderRowKey, type PanelState } from "./panel-store.ts";
import type { Provider, ProviderCatalog } from "./protocol.ts";

export type ProvidersViewActions = {
	openAddProviderDialog(): void;
	setDefaultProvider(provider: Provider): void;
	requestProviderRemoval(provider: Provider): void;
};

export const addProviderFocusKey = { row: "providers-head", action: "add" };

function createProviderStatus(catalog: ProviderCatalog | undefined): HTMLElement {
	if (!catalog) return createStatus({ state: "ok", text: "sprawdzam…" });
	if (!catalog.isReachable) return createStatus({ state: "down", text: "nie odpowiada" });
	return createStatus({ state: "ok", text: formatModelCount(catalog.models.length) });
}

function createProviderRow(provider: Provider, catalog: ProviderCatalog | undefined, state: PanelState, actions: ProvidersViewActions): HTMLElement {
	const rowKey = getProviderRowKey(provider.id);
	const isBusy = state.busyRowKeys.includes(rowKey);
	const info: Node[] = [];
	if (provider.isDefault) info.push(createBadge("domyślny"));
	info.push(createProviderStatus(catalog));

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

	const row = createListRow({ title: provider.name, subtitle: formatAddress(provider.baseUrl), info, actions: rowActions });
	row.setAttribute("aria-busy", String(isBusy));
	const wrapper = document.createElement("div");
	wrapper.append(row);
	const rowError = state.rowErrors[rowKey];
	if (rowError !== undefined) wrapper.append(createNote(rowError, "danger"));
	if (catalog?.isReachable === false) {
		wrapper.append(createNote(`${catalog.error}. Uruchom ${provider.name} albo popraw jego adres: usuń go i dodaj jeszcze raz.`, "danger"));
	}
	return wrapper;
}

export function createProvidersView(state: PanelState, actions: ProvidersViewActions): HTMLElement[] {
	const { config, catalogs } = state;
	if (!config) return [];
	const addButton = setFocusKey(
		createIconButton({ label: "Dodaj providera", icon: "plus", onClick: actions.openAddProviderDialog }),
		addProviderFocusKey.row,
		addProviderFocusKey.action,
	);
	const elements: HTMLElement[] = [createListHead({ title: "Providerzy", actions: [addButton] })];
	if (config.providers.length === 0) {
		elements.push(createNoteWithButton("Nie ma jeszcze providera. Dodaj oMLX, LM Studio albo Ollamę, żeby zobaczyć ich modele.", "Dodaj providera", actions.openAddProviderDialog));
		return elements;
	}
	const catalogsByProviderId = new Map((catalogs ?? []).map((catalog) => [catalog.providerId, catalog]));
	elements.push(createList(config.providers.map((provider) => createProviderRow(provider, catalogsByProviderId.get(provider.id), state, actions))));
	elements.push(createNote("Model bez przypięcia idzie do providera domyślnego."));
	return elements;
}
