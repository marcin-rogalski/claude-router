import { createButton, createHint, createInput } from "orca-plugin-ui";
import type { MessageKey, Translator } from "../runtime/i18n/translator.mjs";
import { openConfirmDialog } from "./confirm-dialog.ts";
import { getThumbnailKey, type LibraryFile, type LibraryStore } from "./library-store.ts";
import { createElement, createNote, createPictureButton, createPictureElement, replaceChildrenInPlace, setFocusKey } from "./panel-elements.ts";
import { createRememberedSection, type SectionMemory } from "./section-memory.ts";

const searchDelayMs = 250;

/** What the panel says about the files of one library. */
export type LibraryTexts = Record<"title" | "loading" | "loadFailed" | "empty" | "nothingFound" | "showFile" | "selectFile" | "trashTitle", MessageKey>;

export type LibraryViewOptions<File> = {
	/** Also names the section in what the panel remembers as collapsed. */
	sectionId: string;
	texts: LibraryTexts;
	/** `tiles` show the picture of a file, and `rows` its name and caption. */
	layout: "tiles" | "rows";
	describeFile(file: File): { name: string; tooltip: string; caption?: string };
	/** Exactly one of the functions given to `requestTrash` is called after the owner answered. */
	openFile(file: File, requestTrash: (onMoved: () => void, onCancel: () => void) => void): void;
	/** Adds an edit button to every tile. */
	edit?: { getLabel(name: string): string; editFile(path: string): void };
};

type LibraryItem = { element: HTMLElement; button: HTMLButtonElement; editButton?: HTMLButtonElement };

const itemClasses = { tiles: "router-thumbnail", rows: "router-file-row" };
const listClasses = { tiles: "router-thumbnails", rows: "router-file-rows" };

/** Draws a library once and updates it in place, so a search being typed and the focused file survive a refresh. */
export function createLibraryView<File extends LibraryFile, Preview>(store: LibraryStore<File, Preview>, options: LibraryViewOptions<File>, sections: SectionMemory, { translate, locale }: Translator) {
	const { sectionId: rowKey, texts, layout } = options;
	const itemsByKey = new Map<string, LibraryItem>();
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
	const grid = createElement(listClasses[layout]);
	const moreButton = createButton({ label: translate("library.showMore"), onClick: () => void showMore() });
	const more = createElement("router-library__more", moreButton);
	const section = createRememberedSection(sections, { sectionId: rowKey, title: translate(texts.title), meta: " ", content: [tools, selectionBar, notes, grid, more] });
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

	const listItemButtons = () => [...grid.querySelectorAll<HTMLButtonElement>(`.${itemClasses[layout]}`)];

	async function showMore() {
		const shownCount = store.getState().files?.length ?? 0;
		await store.loadMore();
		listItemButtons()[shownCount]?.focus();
	}

	/** Focus goes to the file that took the place of the first one removed, or to the search when none is left. */
	function focusNear(index: number) {
		const buttons = listItemButtons();
		const neighbour = buttons[Math.min(index, buttons.length - 1)];
		(neighbour ?? searchInput).focus();
	}

	function requestTrash(paths: string[], onCancel: () => void, onMoved?: () => void) {
		if (paths.length === 0) return;
		const firstIndex = (store.getState().files ?? []).findIndex(({ path }) => paths.includes(path));
		let isConfirmed = false;
		openConfirmDialog(
			translate,
			{ title: translate(texts.trashTitle, { count: paths.length }), description: translate("library.trashDescription"), confirmLabel: translate("library.trashConfirm") },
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

	function createItem(file: File): LibraryItem {
		const button = document.createElement("button");
		button.type = "button";
		button.className = itemClasses[layout];
		button.addEventListener("click", () => (store.getState().isSelecting ? store.toggleSelected(file.path) : options.openFile(file, (onMoved, onCancel) => requestTrash([file.path], onCancel, onMoved))));
		setFocusKey(button, rowKey, file.path);
		const { name, tooltip } = options.describeFile(file);
		button.title = tooltip;
		if (layout === "rows") {
			button.append(createElement("router-file-row__name ds-ellipsis", document.createTextNode(name)), createElement("router-file-row__caption ds-meta ds-ellipsis"));
			return { element: button, button };
		}
		button.append(createElement("ds-meta router-thumbnail__name", document.createTextNode(name)));
		const { edit } = options;
		if (!edit) return { element: createElement("router-thumbnail-card", button), button };
		const editButton = createPictureButton({ label: edit.getLabel(name), tooltip: translate("library.edit"), icon: "edit", onClick: () => edit.editFile(file.path) });
		setFocusKey(editButton, `${rowKey}-edit`, file.path);
		return { element: createElement("router-thumbnail-card", button, editButton), button, editButton };
	}

	function syncItem({ button, editButton }: LibraryItem, file: File) {
		const { thumbnailUrls, isSelecting, selectedPaths } = store.getState();
		const { name, caption = "" } = options.describeFile(file);
		if (editButton) editButton.hidden = isSelecting;
		button.setAttribute("aria-label", translate(isSelecting ? texts.selectFile : texts.showFile, { name }));
		if (isSelecting) button.setAttribute("aria-pressed", String(selectedPaths.includes(file.path)));
		else button.removeAttribute("aria-pressed");
		const captionElement = button.querySelector(".router-file-row__caption");
		if (captionElement && captionElement.textContent !== caption) {
			captionElement.textContent = caption;
			button.setAttribute("aria-description", caption);
		}
		const thumbnailUrl = thumbnailUrls[getThumbnailKey(file)];
		if (!thumbnailUrl || button.querySelector("img")) return;
		button.replaceChildren(createPictureElement(thumbnailUrl, ""));
	}

	function syncGrid(files: File[]) {
		const items = files.map((file) => {
			const key = getThumbnailKey(file);
			const item = itemsByKey.get(key) ?? createItem(file);
			itemsByKey.set(key, item);
			syncItem(item, file);
			return item;
		});
		const shown = new Set(items);
		for (const [key, item] of itemsByKey) if (!shown.has(item)) itemsByKey.delete(key);
		replaceChildrenInPlace(grid, items.map(({ element: itemElement }) => itemElement));
	}

	function createNotes(): HTMLElement[] {
		const { files, loadError, trashError, query, totalCount: count } = store.getState();
		const created: HTMLElement[] = [];
		if (loadError !== null) created.push(createNote(translate(texts.loadFailed, { error: loadError }), "danger"));
		else if (files === null) created.push(createNote(translate(texts.loading)));
		else if (count === 0) created.push(createHint({ text: translate(texts.empty) }));
		else if (files.length === 0) created.push(createNote(translate(texts.nothingFound, { query })));
		if (trashError !== null) created.push(createNote(trashError, "danger"));
		return created;
	}

	let drawnNotesKey = "";
	function sync() {
		const { files, matchCount, totalCount: count, hasMore, isSelecting, selectedPaths, isMovingToTrash, loadError, trashError, query } = store.getState();
		totalCount.textContent = count === 0 ? "" : count.toLocaleString(locale);
		tools.hidden = isSelecting || count === 0;
		selectionBar.hidden = !isSelecting;
		selectionCount.textContent = translate("library.selectedCount", { count: selectedPaths.length });
		trashButton.disabled = selectedPaths.length === 0 || isMovingToTrash;
		grid.hidden = files === null || files.length === 0;
		more.hidden = !hasMore;
		moreButton.textContent = translate("library.showMore", { count: matchCount - (files?.length ?? 0) });
		syncGrid(files ?? []);
		const notesKey = JSON.stringify([files === null, files?.length === 0, count === 0, loadError, trashError, query]);
		if (notesKey === drawnNotesKey) return;
		drawnNotesKey = notesKey;
		notes.replaceChildren(...createNotes());
	}
	sync();

	return { element, sync };
}
