import { createDialog } from "orca-plugin-ui";
import type { Translate } from "../runtime/i18n/translator.mjs";

export type Confirmation = { title: string; description: string; confirmLabel: string };

/** Asks before something that takes work to undo. Focus starts on Cancel. */
export function openConfirmDialog(translate: Translate, { title, description, confirmLabel }: Confirmation, onConfirm: () => void, onClose?: () => void): void {
	const dialog = createDialog({
		title,
		description,
		content: [],
		primary: {
			label: confirmLabel,
			onClick: () => {
				dialog.close();
				onConfirm();
			},
		},
		secondary: { label: translate("common.cancel") },
		onClose,
	});
	dialog.open();
	dialog.secondaryButton.focus();
}
