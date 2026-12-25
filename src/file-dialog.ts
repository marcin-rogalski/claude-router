import { createButton, createDialog } from "orca-plugin-ui";
import type { Translator } from "../runtime/i18n/translator.mjs";
import { getErrorMessage } from "./format.ts";
import { createElement, createNote } from "./panel-elements.ts";

export type FileFact = { label: string; value: string | undefined; title?: string };

export type FileDialogOptions<Preview> = {
	path: string;
	name: string;
	/** Listed again with the preview once it is there. */
	listFacts(preview?: Preview): FileFact[];
	createPreviewElement(preview: Preview): HTMLElement;
	loadingText: string;
	/** Shown when nobody knows how the file was made. It cannot be used again then. */
	noDetailsText?: string;
	/** Come before the actions every file has. The dialog closes first, except with `staysOpen`. */
	fileActions: { label: string; run(): void | Promise<void>; staysOpen?: boolean; successText?: string }[];
	reuse(): void;
	findPreview(path: string): Promise<Preview | null>;
	showInFinder(path: string): Promise<void>;
	copyPath(path: string): Promise<void>;
	/** Asks for confirmation. Exactly one of the two is called afterwards. */
	requestTrash(onMoved: () => void, onCancel: () => void): void;
};

const createFact = ({ label, value, title }: FileFact): Node[] => {
	if (value === undefined || value === "") return [];
	const term = document.createElement("dt");
	term.textContent = label;
	const description = document.createElement("dd");
	description.textContent = value;
	if (title !== undefined) description.title = title;
	return [term, description];
};

/** Shows one file of a library with everything known about it. */
export function openFileDialog<Preview>({ translate }: Translator, options: FileDialogOptions<Preview>): void {
	const { path } = options;
	const preview = createElement("router-image-dialog__picture", createNote(options.loadingText));
	const facts = document.createElement("dl");
	facts.className = "router-image-dialog__facts";
	const status = createElement("ds-dialog__status");
	status.setAttribute("aria-live", "polite");

	const showFacts = (found?: Preview) => facts.replaceChildren(...options.listFacts(found).flatMap(createFact));

	async function loadPreview() {
		try {
			const found = await options.findPreview(path);
			if (!found) return preview.replaceChildren(createNote(translate("images.fileGone"), "danger"));
			preview.replaceChildren(options.createPreviewElement(found));
			showFacts(found);
		} catch (error) {
			preview.replaceChildren(createNote(translate("images.previewFailed", { error: getErrorMessage(error) }), "danger"));
		}
	}

	async function run(action: (path: string) => void | Promise<void>, successText?: string) {
		status.replaceChildren();
		try {
			await action(path);
			if (successText !== undefined) status.replaceChildren(createNote(successText));
		} catch (error) {
			status.replaceChildren(createNote(getErrorMessage(error), "danger"));
		}
	}

	let runAfterClose: (() => void) | undefined;
	/** The dialog gives focus back to the file when it is gone, which would take it out of the form. */
	function closeAndRun(action: () => void) {
		runAfterClose = action;
		dialog.close();
	}

	const trashButton = createButton({
		label: translate("library.trash"),
		variant: "danger",
		onClick: () => options.requestTrash(() => dialog.close(), () => trashButton.focus()),
	});
	showFacts();
	const fileActions = createElement(
		"router-image-actions",
		...options.fileActions.map(({ label, run: runAction, staysOpen, successText }) => createButton({ label, onClick: () => (staysOpen ? void run(runAction, successText) : closeAndRun(() => void runAction())) })),
		createButton({ label: translate("images.showInFinder"), onClick: () => void run(options.showInFinder) }),
		createButton({ label: translate("images.copyPath"), onClick: () => void run(options.copyPath, translate("images.pathCopied")) }),
		trashButton,
	);
	const content = [preview, facts, ...(options.noDetailsText === undefined ? [] : [createNote(options.noDetailsText)]), fileActions, status];

	const dialog = createDialog({
		title: options.name,
		content,
		primary: { label: translate("library.reuse"), onClick: () => closeAndRun(options.reuse) },
		secondary: { label: translate("common.close") },
		onClose: () => runAfterClose?.(),
	});
	dialog.element.classList.add("router-image-dialog");
	dialog.primaryButton.disabled = options.noDetailsText !== undefined;
	dialog.open();
	dialog.secondaryButton.focus({ preventScroll: true });
	void loadPreview();
}
