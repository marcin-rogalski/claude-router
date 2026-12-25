import { createBadge, createDialog, createField, createIconButton, createInput, createList, createListRow, createStatusIcon } from "orca-plugin-ui";
import type { Translate } from "../runtime/i18n/translator.mjs";
import { isImageSize, maxImageSidePx, type DrawingLimits } from "../runtime/image-size.mjs";
import { getErrorMessage } from "./format.ts";
import { findImageSizeName, findSizeBeforeEnlarging, formatImageSize } from "./image-sizes.ts";
import { createElement, createNote, getFocusedKey, restoreFocus, setFocusKey } from "./panel-elements.ts";
import { getImageSizeRowKey, type PanelState, type PanelStore } from "./panel-store.ts";
import type { NamedImageSize } from "./protocol.ts";
import { createRowLock } from "./row-lock.ts";

type SizeDialogOptions = { edited: NamedImageSize | undefined; save(imageSize: NamedImageSize): Promise<void>; onClose?(): void };

function openImageSizeDialog(translate: Translate, { edited, save, onClose }: SizeDialogOptions): void {
	const status = createElement("ds-dialog__status");
	status.setAttribute("aria-live", "polite");
	const nameInput = createInput({ value: edited ? (findImageSizeName(edited, translate) ?? "") : "" });
	nameInput.maxLength = 40;
	const [width = "", height = ""] = edited?.size.split("x") ?? [];
	const widthInput = createInput({ value: width, placeholder: "1920" });
	const heightInput = createInput({ value: height, placeholder: "1080" });
	for (const input of [widthInput, heightInput]) input.inputMode = "numeric";

	function refuse(text: string, input?: HTMLInputElement) {
		status.replaceChildren(createNote(text, "danger"));
		input?.focus();
	}

	async function saveSize() {
		const name = nameInput.value.trim();
		const size = `${widthInput.value.trim()}x${heightInput.value.trim()}`;
		if (name === "") return refuse(translate("sizes.nameMissing"), nameInput);
		if (!isImageSize(size)) return refuse(translate("sizes.invalid", { max: maxImageSidePx }), isImageSize(`${widthInput.value.trim()}x1`) ? heightInput : widthInput);
		dialog.primaryButton.disabled = true;
		try {
			await save({ name, size });
			dialog.close();
		} catch (error) {
			refuse(translate("sizes.saveFailed", { error: getErrorMessage(error) }));
		}
		dialog.primaryButton.disabled = false;
	}

	const dialog = createDialog({
		title: translate(edited ? "sizes.editTitle" : "sizes.add"),
		content: [
			createField({ label: translate("sizes.name"), control: nameInput }),
			createElement("router-field-pair", createField({ label: translate("sizes.width"), control: widthInput }), createField({ label: translate("sizes.height"), control: heightInput })),
			status,
		],
		primary: { label: translate("dialog.save"), onClick: () => void saveSize() },
		secondary: { label: translate("common.cancel") },
		initialFocus: nameInput,
		onClose,
	});
	dialog.open();
	nameInput.select();
}

/** Opens the owner's list of image sizes. Every change is saved at once. `limits` are those of the model chosen on the Images tab. */
export function openImageSizesDialog(translate: Translate, store: PanelStore, limits: DrawingLimits | undefined, onClose: () => void): void {
	const content = createElement("router-sizes");
	const rowLock = createRowLock(content);

	function createSizeRow(imageSize: NamedImageSize, { rowErrors, busyRowKeys, config }: PanelState): HTMLElement {
		const { size } = imageSize;
		const { sizes, defaultSize } = config!.imageSettings;
		const rowKey = getImageSizeRowKey(size);
		const name = findImageSizeName(imageSize, translate) ?? formatImageSize(size);
		const isDisabled = busyRowKeys.includes(rowKey);
		const isDefault = size === defaultSize;
		const drawnSize = findSizeBeforeEnlarging(size, limits);
		const actions = [
			setFocusKey(
				createIconButton({
					label: translate("sizes.makeDefault", { name }),
					icon: "star",
					isDisabled,
					unavailableReason: isDefault ? translate("sizes.alreadyDefault", { name }) : undefined,
					onClick: () => void store.setDefaultImageSize(size),
				}),
				rowKey,
				"default",
			),
			setFocusKey(
				createIconButton({ label: translate("sizes.edit", { name }), icon: "edit", isDisabled, onClick: () => editSize(imageSize) }),
				rowKey,
				"edit",
			),
			setFocusKey(
				createIconButton({
					label: translate("sizes.remove", { name }),
					icon: "trash",
					variant: "danger",
					isDisabled,
					unavailableReason: sizes.length === 1 ? translate("sizes.cannotRemoveLast") : undefined,
					onClick: () => void removeSize(size),
				}),
				rowKey,
				"remove",
			),
		];
		const row = createListRow({
			title: name,
			subtitle: drawnSize === undefined ? formatImageSize(size) : translate("sizes.enlarged", { size: formatImageSize(size), drawnSize: formatImageSize(drawnSize) }),
			leading: isDefault ? createStatusIcon({ state: "ok", text: translate("sizes.default") }) : undefined,
			info: isDefault ? [createBadge({ text: translate("sizes.default") })] : [],
			actions,
		});
		const wrapper = createElement("", row);
		if (rowErrors[rowKey] !== undefined) wrapper.append(createNote(rowErrors[rowKey], "danger"));
		return wrapper;
	}

	function editSize(edited: NamedImageSize) {
		let { size } = edited;
		openImageSizeDialog(translate, {
			edited,
			async save(next) {
				await store.updateImageSize(size, next);
				size = next.size;
			},
			onClose: () => restoreFocus(content, { row: getImageSizeRowKey(size), action: "edit" }),
		});
	}

	async function removeSize(size: string) {
		const index = store.getState().config!.imageSettings.sizes.findIndex((listed) => listed.size === size);
		if (!(await store.removeImageSize(size))) return;
		const { sizes } = store.getState().config!.imageSettings;
		restoreFocus(content, { row: getImageSizeRowKey(sizes[Math.min(index, sizes.length - 1)]!.size), action: "remove" });
	}

	function draw() {
		const state = store.getState();
		if (!state.config) return;
		const focused = getFocusedKey(content);
		const list = createList({ rows: state.config.imageSettings.sizes.map((imageSize) => createSizeRow(imageSize, state)) });
		rowLock.redraw(() => content.replaceChildren(list));
		restoreFocus(content, focused);
	}

	const stopDrawing = store.subscribe(draw);
	const dialog = createDialog({
		title: translate("sizes.title"),
		description: translate("sizes.description"),
		content: [content],
		primary: { label: translate("sizes.add"), onClick: () => openImageSizeDialog(translate, { edited: undefined, save: store.addImageSize }) },
		secondary: { label: translate("common.close") },
		onClose: () => {
			stopDrawing();
			onClose();
		},
	});
	draw();
	dialog.open();
	dialog.primaryButton.focus();
}
