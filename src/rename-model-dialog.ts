import { createButton, createDialog, createField, createInput } from "orca-plugin-ui";
import type { Translate } from "../runtime/i18n/translator.mjs";
import { maxImageSteps } from "../runtime/image-settings.mjs";
import { getErrorMessage } from "./format.ts";
import { createNote } from "./panel-elements.ts";

export type RenameModelDialogActions = {
	renameModel(name: string): Promise<void>;
	setSteps?(steps: number | undefined): Promise<void>;
};

/** Opens the dialog that names `model`; an empty name gives the default name back. With `setSteps` it also asks for the steps. */
export function openRenameModelDialog(
	translate: Translate,
	model: { id: string; name: string; defaultName: string; steps?: number },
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
	const { setSteps } = actions;
	const stepsInput = createInput({ value: model.steps === undefined ? "" : String(model.steps), placeholder: translate("imageModels.stepsAuto") });
	stepsInput.inputMode = "numeric";

	async function save() {
		const steps = stepsInput.value.trim();
		if (setSteps && !(/^([1-9]\d*)?$/.test(steps) && Number(steps) <= maxImageSteps)) {
			status.replaceChildren(createNote(translate("imageModels.saveFailed", { error: translate("providerError.invalidImageSteps", { text: steps, max: maxImageSteps }) }), "danger"));
			stepsInput.focus();
			return;
		}
		dialog.primaryButton.disabled = true;
		try {
			if (setSteps) await setSteps(steps === "" ? undefined : Number(steps));
			await actions.renameModel(nameInput.value);
			dialog.close();
		} catch (error) {
			status.replaceChildren(createNote(translate(setSteps ? "imageModels.saveFailed" : "dialog.renameFailed", { error: getErrorMessage(error) }), "danger"));
		}
		dialog.primaryButton.disabled = false;
	}

	const dialog = createDialog({
		title: translate(setSteps ? "imageModels.edit" : "dialog.renameTitle"),
		description: translate("dialog.renameDescription", { model: model.id }),
		content: [
			createField({ label: translate("dialog.modelName"), control: nameInput, hint: translate("dialog.modelNameResetHint") }),
			...(setSteps ? [createField({ label: translate("images.steps"), control: stepsInput, hint: translate("imageModels.stepsHint") })] : []),
			status,
		],
		start: [resetButton],
		primary: { label: translate("dialog.save"), onClick: () => void save() },
		secondary: { label: translate("common.cancel") },
		initialFocus: nameInput,
		onClose,
	});
	dialog.element.classList.add("router-name-dialog");
	dialog.open();
	nameInput.select();
}
