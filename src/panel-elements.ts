import { createButton, createIconButton, createListGroupLabel, createStatus, type IconButtonOptions } from "orca-plugin-ui";
import type { Translate } from "../runtime/i18n/translator.mjs";

export function createElement(className: string, ...children: Node[]): HTMLDivElement {
	const element = document.createElement("div");
	element.className = className;
	element.append(...children);
	return element;
}

export const createCard = (...children: Node[]) => createElement("ds-section router-card", ...children);

export function createPictureElement(url: string, name: string): HTMLImageElement {
	const picture = document.createElement("img");
	picture.src = url;
	picture.alt = name;
	return picture;
}

/** A button on a picture. Its tooltip is one word, because a longer one would leave a narrow panel. */
export function createPictureButton({ tooltip, ...options }: IconButtonOptions & { tooltip: string }): HTMLButtonElement {
	const button = createIconButton(options);
	button.classList.add("router-picture-button");
	button.querySelector(".ds-tooltip")!.textContent = tooltip;
	return button;
}

export type NoteTone = "muted" | "danger";

export function createNote(text: string, tone: NoteTone = "muted"): HTMLParagraphElement {
	const note = document.createElement("p");
	note.className = "router-note";
	note.dataset.tone = tone;
	if (tone === "danger") note.setAttribute("role", "alert");
	note.textContent = text;
	return note;
}

export function createNoteWithButton(text: string, buttonLabel: string, onClick: () => void): HTMLDivElement {
	const wrapper = document.createElement("div");
	wrapper.className = "router-note router-note--with-button";
	const message = document.createElement("span");
	message.textContent = text;
	wrapper.append(message, createButton({ label: buttonLabel, onClick }));
	return wrapper;
}

export function createNoProviderNote(translate: Translate, onAddProvider: () => void): HTMLDivElement {
	return createNoteWithButton(translate("providers.noneYet"), translate("providers.add"), onAddProvider);
}

export function createGroupLabelWithStatus(name: string, statusText: string): HTMLHeadingElement {
	const label = createListGroupLabel({ text: name });
	label.classList.add("router-group-label");
	label.append(" ", createStatus({ state: "down", text: statusText }));
	return label;
}

/** Leaves a child that stays where it is, because taking it out of the page would end the typing in it. */
export function replaceChildrenInPlace(container: HTMLElement, children: HTMLElement[]): void {
	for (const child of [...container.children]) if (!children.includes(child as HTMLElement)) child.remove();
	children.forEach((child, index) => {
		if (container.children[index] !== child) container.insertBefore(child, container.children[index] ?? null);
	});
}

/** Lets the panel put keyboard focus back on a control after it has redrawn its rows. */
export function setFocusKey<Control extends HTMLElement>(control: Control, rowKey: string, action: string): Control {
	control.dataset.focusRow = rowKey;
	control.dataset.focusAction = action;
	return control;
}

export type FocusedKey = { row: string; action: string; /** Text typed but not saved yet. */ draft?: string };

export function restoreFocus(root: HTMLElement, previous: FocusedKey | undefined): void {
	if (!previous) return;
	const controls = [...root.querySelectorAll<HTMLElement>("[data-focus-row]")].filter((control) => control.dataset.focusRow === previous.row);
	const control = controls.find((candidate) => candidate.dataset.focusAction === previous.action) ?? controls[0];
	if (previous.draft !== undefined && control instanceof HTMLInputElement) control.value = previous.draft;
	control?.focus();
}

export function getFocusedKey(root: HTMLElement): FocusedKey | undefined {
	const active = document.activeElement;
	if (!(active instanceof HTMLElement) || !root.contains(active)) return undefined;
	const { focusRow, focusAction } = active.dataset;
	if (focusRow === undefined || focusAction === undefined) return undefined;
	const hasDraft = active instanceof HTMLInputElement && active.value !== active.defaultValue;
	return { row: focusRow, action: focusAction, ...(hasDraft && { draft: active.value }) };
}

/** Skips a redraw that would change nothing, so focus and the picture under the pointer stay. */
export function createRedraw(container: HTMLElement, createContent: () => Node[]) {
	let drawnKey: string | undefined;
	return (key: unknown) => {
		const nextKey = JSON.stringify(key);
		if (nextKey === drawnKey) return;
		drawnKey = nextKey;
		const focused = getFocusedKey(container);
		container.replaceChildren(...createContent());
		restoreFocus(container, focused);
	};
}
