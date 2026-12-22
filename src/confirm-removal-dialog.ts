import { createDialog } from "orca-plugin-ui";
import type { Translate } from "../runtime/i18n/translator.mjs";

export function openConfirmRemovalDialog(
	translate: Translate,
	providerName: string,
	pinnedModels: string[],
	onConfirm: () => void,
	onClose: () => void,
): void {
	const dialog = createDialog({
		title: translate("removal.title", { provider: providerName }),
		description: translate("removal.description", { models: pinnedModels.join(", ") }),
		content: [],
		primary: {
			label: translate("removal.confirm"),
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
