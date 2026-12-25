import { createButton, createDialog, createField, createHint, createInput, createStatus, createTabs } from "orca-plugin-ui";
import type { Translate } from "../runtime/i18n/translator.mjs";
import { isReadableOnNetwork, isRemoteAddress } from "../runtime/provider-address.mjs";
import { formatModelCount, getErrorMessage } from "./format.ts";
import { createNote } from "./panel-elements.ts";
import type { NewProvider, Provider, ProviderCheck, ProviderKind, RouterConfig, UpdatedProvider } from "./protocol.ts";

export type ProviderDialogActions = {
	checkProvider(provider: ProviderCheck): Promise<{ modelCount: number }>;
	addProvider(provider: NewProvider): Promise<void>;
	updateProvider(provider: UpdatedProvider): Promise<void>;
};

// The worker names kinds in English; only the catch-all kind has a name that is a phrase, so it alone is translated.
function getKindName(providerKind: ProviderKind, translate: Translate): string {
	return providerKind.kind === "compatible" ? translate("dialog.kindCompatibleName") : providerKind.name;
}

function getShortKindName(providerKind: ProviderKind, translate: Translate): string {
	return providerKind.kind === "compatible" ? translate("dialog.kindOther") : providerKind.name;
}

function getSuggestedKind(config: RouterConfig): ProviderKind {
	const usedKinds = new Set(config.providers.map((provider) => provider.kind));
	return config.providerKinds.find((providerKind) => !usedKinds.has(providerKind.kind)) ?? config.providerKinds[config.providerKinds.length - 1]!;
}

function getSuggestedName(config: RouterConfig, providerKind: ProviderKind, translate: Translate): string {
	const takenNames = new Set(config.providers.map((provider) => provider.name));
	const kindName = getKindName(providerKind, translate);
	if (!takenNames.has(kindName)) return kindName;
	let suffix = 2;
	while (takenNames.has(`${kindName} ${suffix}`)) suffix += 1;
	return `${kindName} ${suffix}`;
}

/** Opens the dialog to add a provider, or to edit `editedProvider` when one is given. */
export function openProviderDialog(
	translate: Translate,
	config: RouterConfig,
	editedProvider: Provider | undefined,
	actions: ProviderDialogActions,
	onClose: () => void,
): void {
	const findKind = (kind: string) => config.providerKinds.find((candidate) => candidate.kind === kind)!;
	let providerKind = editedProvider ? findKind(editedProvider.kind) : getSuggestedKind(config);
	let isNameEdited = false;
	let isAddressEdited = false;

	const status = document.createElement("div");
	status.className = "ds-dialog__status";
	status.setAttribute("aria-live", "polite");
	const showStatus = (node: Node | undefined) => status.replaceChildren(...(node ? [node] : []));

	const kindTabs = createTabs({
		label: translate("dialog.kind"),
		semantics: "radiogroup",
		value: providerKind.kind,
		items: config.providerKinds.map((candidate) => ({ id: candidate.kind, label: getShortKindName(candidate, translate) })),
		onChange: (kind) => {
			providerKind = findKind(kind);
			if (!isNameEdited) nameInput.value = getSuggestedName(config, providerKind, translate);
			if (!isAddressEdited) addressInput.value = providerKind.baseUrl;
			showPhotoChoice();
			showApiKeyField();
			showAddressWarning();
			showStatus(undefined);
		},
	});
	const nameInput = createInput({ value: editedProvider?.name ?? getSuggestedName(config, providerKind, translate), onInput: () => (isNameEdited = true) });
	const addressInput = createInput({
		value: editedProvider?.baseUrl ?? providerKind.baseUrl,
		type: "url",
		placeholder: "http://127.0.0.1:11434",
		onInput: () => {
			isAddressEdited = true;
			photoChoice.setValue("refused");
			showPhotoChoice();
			showApiKeyField();
			showAddressWarning();
		},
	});
	const addressWarning = document.createElement("div");
	addressWarning.setAttribute("aria-live", "polite");
	function showAddressWarning() {
		const isWarned = isReadableOnNetwork(addressInput.value.trim());
		addressWarning.hidden = !isWarned;
		// A live region reads its text again whenever it is replaced, so typing on must not touch it.
		if (isWarned === addressWarning.hasChildNodes()) return;
		addressWarning.replaceChildren(...(isWarned ? [createHint({ text: translate("dialog.addressReadable") })] : []));
	}
	showAddressWarning();
	const hasStoredKey = editedProvider?.apiKeySource === "own";
	const apiKeyInput = createInput({ type: "password" });
	// An oMLX provider reads its key from the oMLX settings, so its key field opens only when the address moves.
	const hasMovedAddress = () => addressInput.value.trim() !== (editedProvider?.baseUrl ?? providerKind.baseUrl);
	const isApiKeyFieldShown = () => providerKind.apiKeySource === "routes" || hasMovedAddress();
	const getApiKeyHint = () => {
		if (providerKind.apiKeySource !== "routes") return translate("dialog.apiKeyHintSettings");
		if (!hasStoredKey) return translate("dialog.apiKeyHintNew");
		if (hasMovedAddress()) return translate("dialog.apiKeyHintMoved");
		return translate("dialog.apiKeyHintStored");
	};
	const getApiKeyPlaceholder = () => {
		if (hasStoredKey && !hasMovedAddress()) return translate("dialog.apiKeyStored");
		return translate(providerKind.apiKeySource === "routes" && !hasStoredKey ? "dialog.apiKeyNone" : "dialog.apiKeyEnter");
	};
	const apiKeyField = createField({ label: translate("dialog.apiKey"), control: apiKeyInput, hint: getApiKeyHint() });
	const apiKeyHint = apiKeyField.querySelector(".ds-field__hint")!;
	function showApiKeyField() {
		apiKeyField.hidden = !isApiKeyFieldShown();
		apiKeyInput.placeholder = getApiKeyPlaceholder();
		apiKeyHint.textContent = getApiKeyHint();
	}
	showApiKeyField();

	const photoChoice = createTabs({
		label: translate("dialog.agentPhotos"),
		semantics: "radiogroup",
		value: editedProvider?.canAgentsSendPhotos ? "allowed" : "refused",
		items: [
			{ id: "refused", label: translate("dialog.agentPhotosRefused") },
			{ id: "allowed", label: translate("dialog.agentPhotosAllowed") },
		],
	});
	const photoChoiceField = createField({ label: translate("dialog.agentPhotos"), control: photoChoice.element, hint: translate("dialog.agentPhotosHint") });
	const isPhotoChoiceShown = () => isRemoteAddress(addressInput.value.trim());
	function showPhotoChoice() {
		photoChoiceField.hidden = !isPhotoChoiceShown();
	}
	showPhotoChoice();

	const readProvider = () => ({
		kind: providerKind.kind,
		name: nameInput.value.trim(),
		baseUrl: addressInput.value.trim(),
		apiKey: isApiKeyFieldShown() ? apiKeyInput.value.trim() : "",
		canAgentsSendPhotos: isPhotoChoiceShown() && photoChoice.getValue() === "allowed",
	});
	const setBusy = (isBusy: boolean) => {
		checkButton.disabled = isBusy;
		dialog.primaryButton.disabled = isBusy;
	};
	const showFailure = (text: string) => showStatus(createNote(text, "danger"));
	const hasAddress = (provider: { baseUrl: string }) => {
		if (provider.baseUrl) return true;
		showFailure(translate("dialog.addressMissing"));
		return false;
	};

	async function check() {
		const { name: _name, canAgentsSendPhotos: _canAgentsSendPhotos, ...provider } = readProvider();
		if (!hasAddress(provider)) return;
		setBusy(true);
		showStatus(createStatus({ state: "ok", text: translate("dialog.checking") }));
		try {
			const { modelCount } = await actions.checkProvider({ ...provider, providerId: editedProvider?.id });
			showStatus(createStatus({ state: "ok", text: translate("dialog.checkWorks", { models: formatModelCount(modelCount, translate) }) }));
		} catch (error) {
			showFailure(translate("dialog.checkFailed", { error: getErrorMessage(error) }));
		}
		setBusy(false);
	}

	async function save() {
		const provider = readProvider();
		if (!hasAddress(provider)) return;
		setBusy(true);
		try {
			if (editedProvider) {
				const { kind: _kind, ...changes } = provider;
				await actions.updateProvider({ providerId: editedProvider.id, ...changes });
			} else {
				await actions.addProvider(provider);
			}
			dialog.close();
		} catch (error) {
			const failureText = translate(editedProvider ? "dialog.saveFailed" : "dialog.addFailed", { name: provider.name });
			showFailure(`${failureText}: ${getErrorMessage(error)}. ${translate("dialog.saveAdvice")}`);
		}
		setBusy(false);
	}

	const checkButton = createButton({ label: translate("dialog.check"), onClick: () => void check() });
	const dialog = createDialog({
		title: translate(editedProvider ? "dialog.editTitle" : "dialog.addTitle"),
		description: editedProvider ? getKindName(providerKind, translate) : translate("dialog.addDescription"),
		content: [
			...(editedProvider ? [] : [createField({ label: translate("dialog.kind"), control: kindTabs.element })]),
			createField({ label: translate("dialog.name"), control: nameInput }),
			createField({ label: translate("dialog.address"), control: addressInput }),
			addressWarning,
			apiKeyField,
			photoChoiceField,
			status,
		],
		start: [checkButton],
		primary: { label: translate(editedProvider ? "dialog.save" : "dialog.add"), onClick: () => void save() },
		secondary: { label: translate("common.cancel") },
		initialFocus: addressInput,
		onClose,
	});
	dialog.open();
}
