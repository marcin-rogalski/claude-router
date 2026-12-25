import { createButton, createIconButton } from "orca-plugin-ui";
import type { Translate } from "../runtime/i18n/translator.mjs";
import { getErrorMessage } from "./format.ts";
import { createElement, createNote } from "./panel-elements.ts";
import type { Recording } from "./protocol.ts";
import type { RouterAdminPort } from "./router-admin-port.ts";
import { doubleClickMs } from "./row-lock.ts";

/** The part of a form where the owner chooses the recording to send. */
export function createRecordingField(admin: RouterAdminPort, translate: Translate, onChange: () => void) {
	let recording: Recording | undefined;
	let isChoosing = false;
	let openedAtMs = -doubleClickMs;
	// Counts what replaces the recording, so one chosen in a window opened before that does not come back.
	let revision = 0;

	const label = createElement("ds-field__label", document.createTextNode(translate("studio.recording")));
	label.id = "studio-recording-label";
	const name = createElement("router-recording__name ds-ellipsis");
	const removeButton = createIconButton({ label: translate("studio.removeRecording"), icon: "close", onClick: () => remove() });
	const chosen = createElement("router-recording__chosen", name, removeButton);
	const chooseButton = createButton({ label: translate("studio.chooseRecording"), onClick: () => void choose() });
	const status = createElement("router-recording__status");
	status.setAttribute("role", "status");
	const element = createElement("ds-field", label, chosen, createElement("", chooseButton), status);
	element.setAttribute("role", "group");
	element.setAttribute("aria-labelledby", label.id);

	function sync(note?: HTMLElement) {
		chosen.hidden = recording === undefined;
		name.textContent = recording?.name ?? "";
		name.title = recording?.path ?? "";
		chooseButton.textContent = translate(recording ? "studio.chooseOtherRecording" : "studio.chooseRecording");
		// Not `disabled`, which would take the keyboard focus away while the window is open.
		if (isChoosing) chooseButton.setAttribute("aria-disabled", "true");
		else chooseButton.removeAttribute("aria-disabled");
		status.replaceChildren(...(note ? [note] : []));
		onChange();
	}

	function setRecording(next: Recording | undefined) {
		revision += 1;
		recording = next;
		sync();
	}

	function remove() {
		setRecording(undefined);
		chooseButton.focus();
	}

	async function choose() {
		// The window can be cancelled so fast that the second click of a double click would open another.
		if (isChoosing || performance.now() - openedAtMs < doubleClickMs) return;
		openedAtMs = performance.now();
		const ownRevision = revision;
		isChoosing = true;
		sync(createNote(translate("studio.choosingRecording")));
		let problem: HTMLElement | undefined;
		try {
			const answer = await admin.chooseRecording();
			if (answer && ownRevision === revision) recording = answer;
		} catch (error) {
			problem = createNote(translate("studio.recordingFailed", { error: getErrorMessage(error) }), "danger");
		}
		isChoosing = false;
		sync(problem);
	}

	return { element, setRecording, getRecording: () => recording, isChoosing: () => isChoosing, focus: () => chooseButton.focus(), start: () => sync() };
}
