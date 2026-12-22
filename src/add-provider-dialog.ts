import { createButton, createDialog, createField, createInput, createStatus, createTabs } from "orca-plugin-ui";
import { formatModelCount, getErrorMessage } from "./format.ts";
import { createNote } from "./panel-elements.ts";
import type { NewProvider, ProviderKind, RouterConfig } from "./protocol.ts";

export type AddProviderActions = {
	checkProvider(provider: Omit<NewProvider, "name">): Promise<{ modelCount: number }>;
	addProvider(provider: NewProvider): Promise<void>;
};

const shortKindNames: Record<string, string> = { compatible: "Inny" };

function getSuggestedKind(config: RouterConfig): ProviderKind {
	const usedKinds = new Set(config.providers.map((provider) => provider.kind));
	return config.providerKinds.find((providerKind) => !usedKinds.has(providerKind.kind)) ?? config.providerKinds[config.providerKinds.length - 1]!;
}

function getSuggestedName(config: RouterConfig, providerKind: ProviderKind): string {
	const takenNames = new Set(config.providers.map((provider) => provider.name));
	if (!takenNames.has(providerKind.name)) return providerKind.name;
	let suffix = 2;
	while (takenNames.has(`${providerKind.name} ${suffix}`)) suffix += 1;
	return `${providerKind.name} ${suffix}`;
}

export function openAddProviderDialog(config: RouterConfig, actions: AddProviderActions, onClose: () => void): void {
	const findKind = (kind: string) => config.providerKinds.find((candidate) => candidate.kind === kind)!;
	let providerKind = getSuggestedKind(config);
	let isNameEdited = false;
	let isAddressEdited = false;

	const status = document.createElement("div");
	status.className = "ds-dialog__status";
	status.setAttribute("aria-live", "polite");
	const showStatus = (node: Node | undefined) => status.replaceChildren(...(node ? [node] : []));

	const kindTabs = createTabs({
		label: "Rodzaj",
		semantics: "radiogroup",
		value: providerKind.kind,
		items: config.providerKinds.map((candidate) => ({ id: candidate.kind, label: shortKindNames[candidate.kind] ?? candidate.name })),
		onChange: (kind) => {
			providerKind = findKind(kind);
			if (!isNameEdited) nameInput.value = getSuggestedName(config, providerKind);
			if (!isAddressEdited) addressInput.value = providerKind.baseUrl;
			apiKeyField.hidden = providerKind.apiKeySource !== "routes";
			showStatus(undefined);
		},
	});
	const nameInput = createInput({ value: getSuggestedName(config, providerKind), onInput: () => (isNameEdited = true) });
	const addressInput = createInput({
		value: providerKind.baseUrl,
		type: "url",
		placeholder: "http://127.0.0.1:11434",
		onInput: () => (isAddressEdited = true),
	});
	const apiKeyInput = createInput({ type: "password", placeholder: "brak (lokalny)" });
	const apiKeyField = createField({ label: "Klucz API", control: apiKeyInput, hint: "Klucz trafi do pliku tras routera z prawami tylko dla Ciebie." });
	apiKeyField.hidden = providerKind.apiKeySource !== "routes";

	const readProvider = () => ({
		kind: providerKind.kind,
		name: nameInput.value.trim(),
		baseUrl: addressInput.value.trim(),
		apiKey: providerKind.apiKeySource === "routes" ? apiKeyInput.value.trim() : "",
	});
	const setBusy = (isBusy: boolean) => {
		checkButton.disabled = isBusy;
		dialog.primaryButton.disabled = isBusy;
	};
	const showFailure = (text: string) => showStatus(createNote(text, "danger"));
	const hasAddress = (provider: { baseUrl: string }) => {
		if (provider.baseUrl) return true;
		showFailure("Podaj adres serwera, na przykład http://127.0.0.1:11434.");
		return false;
	};

	async function check() {
		const { name: _name, ...provider } = readProvider();
		if (!hasAddress(provider)) return;
		setBusy(true);
		showStatus(createStatus({ state: "ok", text: "sprawdzam…" }));
		try {
			const { modelCount } = await actions.checkProvider(provider);
			showStatus(createStatus({ state: "ok", text: `działa, ${formatModelCount(modelCount)}` }));
		} catch (error) {
			showFailure(`${getErrorMessage(error)}. Sprawdź adres i czy serwer działa.`);
		}
		setBusy(false);
	}

	async function add() {
		const provider = readProvider();
		if (!hasAddress(provider)) return;
		setBusy(true);
		try {
			await actions.addProvider(provider);
			dialog.close();
		} catch (error) {
			showFailure(`Nie udało się dodać ${provider.name}: ${getErrorMessage(error)}. Sprawdź nazwę i adres, potem spróbuj jeszcze raz.`);
		}
		setBusy(false);
	}

	const checkButton = createButton({ label: "Sprawdź", onClick: () => void check() });
	const dialog = createDialog({
		title: "Dodaj providera",
		description: "Serwer z API zgodnym z Anthropic.",
		content: [
			createField({ label: "Rodzaj", control: kindTabs.element }),
			createField({ label: "Nazwa", control: nameInput }),
			createField({ label: "Adres", control: addressInput }),
			apiKeyField,
			status,
		],
		start: [checkButton],
		primary: { label: "Dodaj", onClick: () => void add() },
		secondary: { label: "Anuluj" },
		initialFocus: addressInput,
		onClose,
	});
	dialog.open();
}
