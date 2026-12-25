import { createButton, createDialog } from "orca-plugin-ui";
import type { Translator } from "../runtime/i18n/translator.mjs";
import { calculateEnlargement } from "../runtime/image-size.mjs";
import { getModelName } from "../model-names.mjs";
import { formatImageName, getErrorMessage, getImageNameFromPath } from "./format.ts";
import { formatImageSize } from "./image-sizes.ts";
import { createElement, createNote } from "./panel-elements.ts";
import type { ImageDetails, ImagePreview, LibraryImage, ModelNames } from "./protocol.ts";

export type ImageDialogActions = {
	findPreview(path: string): Promise<ImagePreview | null>;
	showInFinder(path: string): Promise<void>;
	copyPath(path: string): Promise<void>;
	reuseImage(details: ImageDetails): void;
	editImage(path: string): void;
	/** Asks for confirmation. Exactly one of the two is called afterwards. */
	requestTrash(onMoved: () => void, onCancel: () => void): void;
};

/** Shows one image of the library with everything known about it. */
export function openImageDialog({ translate, locale }: Translator, { image, modelNames }: { image: LibraryImage; modelNames: ModelNames }, actions: ImageDialogActions): void {
	const { path, details, savedAtMs } = image;
	const name = formatImageName(image.name);

	const picture = createElement("router-image-dialog__picture", createNote(translate("images.loadingPreview")));
	const facts = document.createElement("dl");
	facts.className = "router-image-dialog__facts";
	const status = createElement("ds-dialog__status");
	status.setAttribute("aria-live", "polite");

	function createFacts(fileSize: string | undefined): Node[] {
		const size = fileSize ?? details?.size;
		const drawnSize = details?.drawnSize;
		const isEnlarged = size !== undefined && drawnSize !== undefined && calculateEnlargement(drawnSize, size) > 1;
		const sizeText = size === undefined ? undefined : isEnlarged ? translate("library.sizeEnlarged", { size: formatImageSize(size), drawnSize: formatImageSize(drawnSize) }) : formatImageSize(size);
		const rows: [string, string | undefined, string?][] = [
			[translate("images.prompt"), details?.prompt],
			[translate("library.madeFrom"), details?.photoPaths?.map(getImageNameFromPath).join(", "), details?.photoPaths?.join("\n")],
			[translate("images.model"), details ? getModelName(modelNames, details.providerId, details.model) : undefined],
			[translate("images.size"), sizeText],
			[translate("images.seed"), details?.seed?.toString()],
			[translate("images.steps"), details?.steps?.toString()],
			[translate("library.duration"), details?.seconds === undefined ? undefined : translate("library.seconds", { seconds: details.seconds })],
			[translate("library.date"), new Date(savedAtMs).toLocaleString(locale, { dateStyle: "medium", timeStyle: "short" })],
		];
		return rows.flatMap(([label, value, title]) => {
			if (value === undefined) return [];
			const term = document.createElement("dt");
			term.textContent = label;
			const description = document.createElement("dd");
			description.textContent = value;
			if (title !== undefined) description.title = title;
			return [term, description];
		});
	}

	async function loadPreview() {
		try {
			const preview = await actions.findPreview(path);
			if (!preview) return picture.replaceChildren(createNote(translate("images.fileGone"), "danger"));
			const img = document.createElement("img");
			img.src = preview.previewUrl;
			img.alt = name;
			picture.replaceChildren(img);
			if (preview.size !== null) facts.replaceChildren(...createFacts(preview.size));
		} catch (error) {
			picture.replaceChildren(createNote(translate("images.previewFailed", { error: getErrorMessage(error) }), "danger"));
		}
	}

	async function run(action: (path: string) => Promise<void>, successText?: string) {
		status.replaceChildren();
		try {
			await action(path);
			if (successText !== undefined) status.replaceChildren(createNote(successText));
		} catch (error) {
			status.replaceChildren(createNote(getErrorMessage(error), "danger"));
		}
	}

	let runAfterClose: (() => void) | undefined;
	/** The dialog gives focus back to the thumbnail when it is gone, which would take it out of the form. */
	function closeAndRun(action: () => void) {
		runAfterClose = action;
		dialog.close();
	}

	const trashButton = createButton({
		label: translate("library.trash"),
		variant: "danger",
		onClick: () => actions.requestTrash(() => dialog.close(), () => trashButton.focus()),
	});
	facts.replaceChildren(...createFacts(undefined));
	const fileActions = createElement(
		"router-image-actions",
		createButton({
			label: translate("library.edit"),
			onClick: () => closeAndRun(() => actions.editImage(path)),
		}),
		createButton({ label: translate("images.showInFinder"), onClick: () => void run(actions.showInFinder) }),
		createButton({ label: translate("images.copyPath"), onClick: () => void run(actions.copyPath, translate("images.pathCopied")) }),
		trashButton,
	);
	const content = [picture, facts, ...(details ? [] : [createNote(translate("library.noDetails"))]), fileActions, status];

	const dialog = createDialog({
		title: name,
		content,
		primary: {
			label: translate("library.reuse"),
			onClick: () => details && closeAndRun(() => actions.reuseImage(details)),
		},
		secondary: { label: translate("common.close") },
		onClose: () => runAfterClose?.(),
	});
	dialog.element.classList.add("router-image-dialog");
	dialog.primaryButton.disabled = details === null;
	dialog.open();
	dialog.secondaryButton.focus({ preventScroll: true });
	void loadPreview();
}
