import { createButton, createHint } from "orca-plugin-ui";
import { en } from "../runtime/i18n/en.mjs";
import type { MessageKey, Translate } from "../runtime/i18n/translator.mjs";
import type { JobState, JobStore } from "./job-store.ts";
import { createCard, createElement, createNote, createNoteWithButton, setFocusKey } from "./panel-elements.ts";
import type { JobFailure } from "./protocol.ts";

/** What the panel says about one kind of job. */
export type JobTexts = { announceRunning: MessageKey; announceFinished: MessageKey; mayClose: MessageKey; failed: MessageKey; cancelled: MessageKey; lost: MessageKey };

function describeFailure({ error, errorCode, errorParams }: JobFailure, translate: Translate): string {
	const key = [`mediaError.${errorCode}`, `providerError.${errorCode}`].find((candidate): candidate is MessageKey => Object.hasOwn(en, candidate));
	return key ? translate(key, errorParams) : error;
}

/** Says how the last job ended when it left no file, and what went wrong while asking about it. */
export function createStatusNotes<Request, Result, Preview>({ job, jobError, startError, isResultLost }: JobState<Request, Result, Preview>, texts: JobTexts, retry: () => void, translate: Translate): Node[] {
	const notes: Node[] = [];
	if (jobError !== null) notes.push(createNoteWithButton(translate("images.jobUnknown", { error: jobError }), translate("panel.retry"), retry));
	if (isResultLost) notes.push(createNote(translate(texts.lost), "danger"));
	if (startError !== null) notes.push(createNote(translate(texts.failed, { error: startError }), "danger"));
	else if (job?.phase === "failed") notes.push(createNote(translate(texts.failed, { error: describeFailure(job, translate) }), "danger"));
	else if (job?.phase === "cancelled") notes.push(createHint({ text: translate(texts.cancelled) }));
	return notes;
}

/** Shows that a job runs. `showProgress` writes the texts into it, because they change every second. */
export function createProgressCard(texts: JobTexts, isCancelling: boolean, translate: Translate): HTMLElement {
	const bar = createElement("router-progress-bar", document.createElement("i"));
	bar.setAttribute("role", "progressbar");
	bar.setAttribute("aria-label", translate(texts.announceRunning));
	const content = [createElement("router-image-progress", createElement("router-image-progress__title"), createElement("ds-meta")), bar];
	if (!isCancelling) content.push(createElement("ds-meta", document.createTextNode(translate(texts.mayClose))));
	return createCard(...content);
}

export function showProgress(container: HTMLElement, title: string, note: string): void {
	const titleElement = container.querySelector(".router-image-progress__title");
	if (!titleElement) return;
	titleElement.textContent = title;
	titleElement.nextElementSibling!.textContent = note;
}

/** Tells a screen reader when a job starts and when its file is ready. */
export function createPhaseAnnouncer(texts: JobTexts, translate: Translate) {
	const element = createElement("router-visually-hidden");
	element.setAttribute("role", "status");
	let announcedPhase: string | undefined;
	return {
		element,
		announce(phase: string | undefined) {
			if (phase === announcedPhase) return;
			const wasRunning = announcedPhase === "running";
			announcedPhase = phase;
			if (phase === "running") element.textContent = translate(texts.announceRunning);
			else element.textContent = phase === "finished" && wasRunning ? translate(texts.announceFinished) : "";
		},
	};
}

export function createFileButtons<Request, Result, Preview>(store: JobStore<Request, Result, Preview>, path: string, rowKey: string, translate: Translate): HTMLElement[] {
	return [
		setFocusKey(createButton({ label: translate("images.showInFinder"), onClick: () => void store.showInFinder(path) }), rowKey, "finder"),
		setFocusKey(createButton({ label: translate("images.copyPath"), onClick: () => void store.copyPath(path) }), rowKey, "copy"),
	];
}

export function createActionResultNote({ text, isFailure }: { text: string; isFailure: boolean }): HTMLElement {
	const note = createNote(text, isFailure ? "danger" : "muted");
	if (!isFailure) note.setAttribute("role", "status");
	return note;
}
