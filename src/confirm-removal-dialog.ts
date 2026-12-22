import { createDialog } from "orca-plugin-ui";

export function openConfirmRemovalDialog(providerName: string, pinnedModels: string[], onConfirm: () => void, onClose: () => void): void {
	const dialog = createDialog({
		title: `Usunąć ${providerName}?`,
		description: `Odepnie też z /model: ${pinnedModels.join(", ")}.`,
		content: [],
		primary: {
			label: "Usuń i odepnij",
			onClick: () => {
				dialog.close();
				onConfirm();
			},
		},
		secondary: { label: "Anuluj" },
		onClose,
	});
	dialog.open();
	dialog.secondaryButton.focus();
}
