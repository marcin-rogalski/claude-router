import { createButton } from "orca-plugin-ui";
import type { Translate } from "../runtime/i18n/translator.mjs";
import { formatImageName } from "./format.ts";
import { createElement, createNote, createPictureButton, getFocusedKey, restoreFocus, setFocusKey } from "./panel-elements.ts";
import type { PhotosStore } from "./photos-store.ts";
import type { Photo } from "./protocol.ts";
import { createRowLock } from "./row-lock.ts";

const rowKey = "photos";
const addAction = "add";

/** The part of the image form that shows the photos to edit. */
export function createPhotosField(store: PhotosStore, translate: Translate): { element: HTMLElement; sync(): void; lock(): void } {
	const label = createElement("ds-field__label", document.createTextNode(translate("images.photos")));
	label.id = "images-photos-label";
	const list = createElement("router-photos__list");
	const status = createElement("router-photos__status");
	status.setAttribute("role", "status");
	const problems = createElement("router-photos__problems");
	const addButton = setFocusKey(createButton({ label: translate("images.addPhotos"), onClick: choose }), rowKey, addAction);
	const hint = createElement("ds-field__hint", document.createTextNode(translate("images.photosHint")));
	const element = createElement("ds-field router-photos", label, list, createElement("router-photos__add", addButton, hint), status, problems);
	element.setAttribute("role", "group");
	element.setAttribute("aria-labelledby", label.id);
	const rowLock = createRowLock(element);

	function createPhoto({ path, name, previewUrl }: Photo): HTMLElement {
		const shownName = formatImageName(name);
		const picture = document.createElement("img");
		picture.src = previewUrl;
		picture.alt = shownName;
		picture.title = path;
		const removeButton = createPictureButton({ label: translate("images.removePhoto", { name: shownName }), tooltip: translate("images.leaveOutPhoto"), icon: "close", onClick: () => remove(path) });
		return createElement("router-photo", picture, setFocusKey(removeButton, rowKey, path));
	}

	/** Focus goes to the photo that took the place of the removed one, and to the button when none is left. */
	function remove(path: string) {
		const index = store.getState().photos.findIndex((photo) => photo.path === path);
		store.remove(path);
		const buttons = list.querySelectorAll<HTMLElement>("button");
		(buttons[Math.min(index, buttons.length - 1)] ?? addButton).focus();
	}

	/** The window can be cancelled so fast that the second click of a double click would open another. */
	function choose() {
		if (store.getState().isChoosing) return;
		// The lock gives back only the buttons it took, so the store blocks the add button first.
		void store.choose();
		rowLock.lock();
	}

	/** Not `disabled`, which would take the keyboard focus away while the window is open. */
	function setAddButtonBlocked(isBlocked: boolean) {
		if (isBlocked === isAddBlocked) return;
		isAddBlocked = isBlocked;
		rowLock.redraw(() => (isBlocked ? addButton.setAttribute("aria-disabled", "true") : addButton.removeAttribute("aria-disabled")));
	}

	let isAddBlocked = false;
	let drawnPaths = "";
	function sync() {
		const { photos, isChoosing, isLoading, error } = store.getState();
		const paths = JSON.stringify(photos.map(({ path }) => path));
		if (paths !== drawnPaths) {
			drawnPaths = paths;
			const focused = getFocusedKey(list);
			rowLock.redraw(() => list.replaceChildren(...photos.map(createPhoto)));
			restoreFocus(list, focused);
		}
		setAddButtonBlocked(isChoosing);
		const statusText = isChoosing ? translate("images.choosingPhotos") : isLoading ? translate("images.loadingPhotos") : "";
		if (status.textContent !== statusText) status.textContent = statusText;
		if (problems.textContent !== (error ?? "")) problems.replaceChildren(...(error === null ? [] : [createNote(error, "danger")]));
	}
	sync();

	return { element, sync, lock: rowLock.lock };
}
