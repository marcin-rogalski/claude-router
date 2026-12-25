import { createButton, createHint, createInput } from "orca-plugin-ui";
import type { Translator } from "../runtime/i18n/translator.mjs";
import { openConfirmDialog } from "./confirm-dialog.ts";
import { formatImageName } from "./format.ts";
import { openImageDialog } from "./image-dialog.ts";
import { getThumbnailKey, type LibraryStore } from "./library-store.ts";
import { createElement, createNote, createPictureButton, replaceChildrenInPlace, setFocusKey } from "./panel-elements.ts";
import type { ImageDetails, LibraryImage, ModelNames } from "./protocol.ts";
import { createRememberedSection, type SectionMemory } from "./section-memory.ts";

const searchDelayMs = 250;
const rowKey = "library";

type Thumbnail = { element: HTMLElement; button: HTMLButtonElement; editButton: HTMLButtonElement };

export type LibraryViewActions = { reuseImage(details: ImageDetails): void; editImage(path: string): void };

/** Draws the library once and updates it in place, so a search being typed and the focused picture survive a refresh. */
export function createLibraryView(store: LibraryStore, actions: LibraryViewActions, sections: SectionMemory, translator: Translator) {
	const { translate, locale } = translator;
	const thumbnailsByKey = new Map<string, Thumbnail>();
	let modelNames: ModelNames = {};
	let searchTimer: ReturnType<typeof setTimeout> | undefined;

	const searchInput = createInput({
		placeholder: translate("library.searchPlaceholder"),
		onInput: (query) => {
			clearTimeout(searchTimer);
			searchTimer = setTimeout(() => void store.search(query.trim()), searchDelayMs);
		},
	});
	searchInput.type = "search";
	searchInput.setAttribute("aria-label", translate("library.search"));
	const selectButton = createButton({ label: translate("library.select"), onClick: () => startSelecting() });
	const tools = createElement("router-library__tools", searchInput, selectButton);

	const selectionCount = createElement("router-library__count");
	selectionCount.setAttribute("role", "status");
	const trashButton = createButton({ label: translate("library.trash"), variant: "danger", onClick: () => requestTrash(store.getState().selectedPaths, () => trashButton.focus()) });
	const doneButton = createButton({ label: translate("library.stopSelecting"), onClick: () => stopSelecting() });
	const selectionBar = createElement("router-library__tools", selectionCount, trashButton, doneButton);

	const notes = createElement("router-library__notes");
	const grid = createElement("router-thumbnails");
	const moreButton = createButton({ label: translate("library.showMore"), onClick: () => void showMore() });
	const more = createElement("router-library__more", moreButton);
	const section = createRememberedSection(sections, { sectionId: rowKey, title: translate("library.title"), meta: " ", content: [tools, selectionBar, notes, grid, more] });
	const totalCount = section.querySelector<HTMLElement>(".ds-section__toggle .ds-meta")!;
	const element = createElement("router-library", section);
	element.addEventListener("keydown", (event) => {
		if (event.key === "Escape" && store.getState().isSelecting) stopSelecting();
	});

	function startSelecting() {
		store.startSelecting();
		doneButton.focus();
	}

	function stopSelecting() {
		store.stopSelecting();
		selectButton.focus();
	}

	const listThumbnailButtons = () => [...grid.querySelectorAll<HTMLButtonElement>(".router-thumbnail")];

	async function showMore() {
		const shownCount = store.getState().images?.length ?? 0;
		await store.loadMore();
		listThumbnailButtons()[shownCount]?.focus();
	}

	/** Focus goes to the picture that took the place of the first one removed, or to the search when none is left. */
	function focusNear(index: number) {
		const buttons = listThumbnailButtons();
		const neighbour = buttons[Math.min(index, buttons.length - 1)];
		(neighbour ?? searchInput).focus();
	}

	function requestTrash(paths: string[], onCancel: () => void, onMoved?: () => void) {
		if (paths.length === 0) return;
		const firstIndex = (store.getState().images ?? []).findIndex(({ path }) => paths.includes(path));
		let isConfirmed = false;
		openConfirmDialog(
			translate,
			{ title: translate("library.trashTitle", { count: paths.length }), description: translate("library.trashDescription"), confirmLabel: translate("library.trashConfirm") },
			() => {
				isConfirmed = true;
				void store.moveToTrash(paths).then((areAllMoved) => {
					onMoved?.();
					if (areAllMoved) focusNear(firstIndex);
				});
			},
			() => isConfirmed || onCancel(),
		);
	}

	function openImage(image: LibraryImage) {
		openImageDialog(
			translator,
			{ image, modelNames },
			{
				findPreview: store.findPreview,
				showInFinder: store.showInFinder,
				copyPath: store.copyPath,
				reuseImage: actions.reuseImage,
				editImage: actions.editImage,
				requestTrash: (closeDialog, onCancel) => requestTrash([image.path], onCancel, closeDialog),
			},
		);
	}

	function createThumbnail(image: LibraryImage): Thumbnail {
		const button = document.createElement("button");
		button.type = "button";
		button.className = "router-thumbnail";
		button.title = image.details?.prompt.slice(0, 200) ?? formatImageName(image.name);
		button.append(createElement("ds-meta router-thumbnail__name", document.createTextNode(formatImageName(image.name))));
		button.addEventListener("click", () => (store.getState().isSelecting ? store.toggleSelected(image.path) : openImage(image)));
		const editButton = createPictureButton({ label: translate("library.editImage", { name: formatImageName(image.name) }), tooltip: translate("library.edit"), icon: "edit", onClick: () => actions.editImage(image.path) });
		setFocusKey(button, rowKey, image.path);
		setFocusKey(editButton, `${rowKey}-edit`, image.path);
		return { element: createElement("router-thumbnail-card", button, editButton), button, editButton };
	}

	function syncThumbnail({ button, editButton }: Thumbnail, image: LibraryImage) {
		const { thumbnailUrls, isSelecting, selectedPaths } = store.getState();
		const name = formatImageName(image.name);
		editButton.hidden = isSelecting;
		button.setAttribute("aria-label", translate(isSelecting ? "library.selectImage" : "library.showImage", { name }));
		if (isSelecting) button.setAttribute("aria-pressed", String(selectedPaths.includes(image.path)));
		else button.removeAttribute("aria-pressed");
		const thumbnailUrl = thumbnailUrls[getThumbnailKey(image)];
		if (!thumbnailUrl || button.querySelector("img")) return;
		const picture = document.createElement("img");
		picture.src = thumbnailUrl;
		picture.alt = "";
		button.replaceChildren(picture);
	}

	function syncGrid(images: LibraryImage[]) {
		const thumbnails = images.map((image) => {
			const key = getThumbnailKey(image);
			const thumbnail = thumbnailsByKey.get(key) ?? createThumbnail(image);
			thumbnailsByKey.set(key, thumbnail);
			syncThumbnail(thumbnail, image);
			return thumbnail;
		});
		const shown = new Set(thumbnails);
		for (const [key, thumbnail] of thumbnailsByKey) if (!shown.has(thumbnail)) thumbnailsByKey.delete(key);
		replaceChildrenInPlace(grid, thumbnails.map(({ element: card }) => card));
	}

	function createNotes(): HTMLElement[] {
		const { images, loadError, trashError, query, totalCount: count } = store.getState();
		const created: HTMLElement[] = [];
		if (loadError !== null) created.push(createNote(translate("library.loadFailed", { error: loadError }), "danger"));
		else if (images === null) created.push(createNote(translate("library.loading")));
		else if (count === 0) created.push(createHint({ text: translate("library.empty") }));
		else if (images.length === 0) created.push(createNote(translate("library.nothingFound", { query })));
		if (trashError !== null) created.push(createNote(trashError, "danger"));
		return created;
	}

	let drawnNotesKey = "";
	function sync() {
		const { images, matchCount, totalCount: count, hasMore, isSelecting, selectedPaths, isMovingToTrash, loadError, trashError, query } = store.getState();
		totalCount.textContent = count === 0 ? "" : count.toLocaleString(locale);
		tools.hidden = isSelecting || count === 0;
		selectionBar.hidden = !isSelecting;
		selectionCount.textContent = translate("library.selectedCount", { count: selectedPaths.length });
		trashButton.disabled = selectedPaths.length === 0 || isMovingToTrash;
		grid.hidden = images === null || images.length === 0;
		more.hidden = !hasMore;
		moreButton.textContent = translate("library.showMore", { count: matchCount - (images?.length ?? 0) });
		syncGrid(images ?? []);
		const notesKey = JSON.stringify([images === null, images?.length === 0, count === 0, loadError, trashError, query]);
		if (notesKey === drawnNotesKey) return;
		drawnNotesKey = notesKey;
		notes.replaceChildren(...createNotes());
	}
	sync();

	return {
		element,
		sync,
		showModelNames: (nextModelNames: ModelNames) => (modelNames = nextModelNames),
	};
}
