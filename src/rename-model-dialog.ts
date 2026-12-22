import { createButton, createDialog, createField, createInput } from "orca-plugin-ui";
import type { Translate } from "../runtime/i18n/translator.mjs";
import { getErrorMessage } from "./format.ts";
import { createNote } from "./panel-elements.ts";

export type RenameModelDialogActions = {
	renameModel(name: string): Promise<void>;
};

/** Opens the dialog that names `model`; an empty name gives the default name back. */
export function openRenameModelDialog(
	translate: Translate,
	model: { id: string; name: string; defaultName: string },
	actions: RenameModelDialogActions,
	onClose: () => void,
): void {
	const status = document.createElement("div");
	status.className = "ds-dialog__status";
	status.setAttribute("aria-live", "polite");
	const nameInput = createInput({ value: model.name, onInput: () => syncResetButton() });
	const syncResetButton = () => (resetButton.disabled = nameInput.value.trim() === model.defaultName);
	const resetButton = createButton({
		label: translate("dialog.resetName"),
		onClick: () => {
			nameInput.value = model.defaultName;
			syncResetButton();
			nameInput.focus();
		},
	});
	syncResetButton();

	async function save() {
		dialog.primaryButton.disabled = true;
		try {
			await actions.renameModel(nameInput.value);
			dialog.close();
		} catch (error) {
			status.replaceChildren(createNote(translate("dialog.renameFailed", { error: getErrorMessage(error) }), "danger"));
		}
		dialog.primaryButton.disabled = false;
	}

	const dialog = createDialog({
		title: translate("dialog.renameTitle"),
		description: translate("dialog.renameDescription", { model: model.id }),
		content: [createField({ label: translate("dialog.modelName"), control: nameInput, hint: translate("dialog.modelNameResetHint") }), status],
		start: [resetButton],
		primary: { label: translate("dialog.save"), onClick: () => void save() },
		secondary: { label: translate("common.cancel") },
		initialFocus: nameInput,
		onClose,
	});
	dialog.open();
	nameInput.select();
}
