import { createButton, createListGroupLabel, createStatus } from "orca-plugin-ui";
import type { Translate } from "../runtime/i18n/translator.mjs";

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

/** Lets the panel put keyboard focus back on a control after it has redrawn its rows. */
export function setFocusKey<Control extends HTMLElement>(control: Control, rowKey: string, action: string): Control {
	control.dataset.focusRow = rowKey;
	control.dataset.focusAction = action;
	return control;
}

export function restoreFocus(root: HTMLElement, previous: { row: string; action: string } | undefined): void {
	if (!previous) return;
	const controls = [...root.querySelectorAll<HTMLElement>("[data-focus-row]")].filter((control) => control.dataset.focusRow === previous.row);
	(controls.find((control) => control.dataset.focusAction === previous.action) ?? controls[0])?.focus();
}

export function getFocusedKey(root: HTMLElement): { row: string; action: string } | undefined {
	const active = document.activeElement;
	if (!(active instanceof HTMLElement) || !root.contains(active)) return undefined;
	const { focusRow, focusAction } = active.dataset;
	return focusRow === undefined || focusAction === undefined ? undefined : { row: focusRow, action: focusAction };
}
