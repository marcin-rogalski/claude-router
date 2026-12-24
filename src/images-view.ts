import { createButton, createField, createHint, createInput } from "orca-plugin-ui";
import { en } from "../runtime/i18n/en.mjs";
import type { MessageKey, Translator } from "../runtime/i18n/translator.mjs";
import { getModelName } from "../model-names.mjs";
import { createTextArea, setSelectOptions } from "./form-controls.ts";
import { formatImageName } from "./format.ts";
import { findImageModelChoice, type ImageModelChoice } from "./image-model-choice.ts";
import { createImageSizeSelect, listImageSizeOptions } from "./image-size-select.ts";
import type { ImagesState, ImagesStore } from "./images-store.ts";
import { createNote, createNoteWithButton, getFocusedKey, restoreFocus, setFocusKey } from "./panel-elements.ts";
import type { PanelState } from "./panel-store.ts";
import type { ImageJob, ImageRequest, RecentImage, RouterConfig } from "./protocol.ts";
import { createRememberedSection, type SectionMemory } from "./section-memory.ts";

// A request from the panel to its worker holds at most 64 KiB, and a character takes up to 3 bytes.
const maxPromptLength = 10_000;
const maxSeed = 2 ** 31 - 1;
const usualDurationMs = 60 * 1000;
const doubleClickMs = 500;
const resultRowKey = "image-result";
const recentRowKey = "recent-images";

export type ImagesViewActions = { openProviders(): void; openAddProviderDialog(): void };

function createElement(className: string, ...children: Node[]): HTMLDivElement {
	const element = document.createElement("div");
	element.className = className;
	element.append(...children);
	return element;
}

const createCard = (...children: Node[]) => createElement("ds-section router-card", ...children);

/** Skips a redraw that would change nothing, so focus and the picture under the pointer stay. */
function createRedraw(container: HTMLElement, createContent: () => Node[]) {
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

/**
 * Draws the Images tab once and then updates it in place: a prompt being typed must survive the
 * seconds ticking and every refresh.
 */
export function createImagesView(store: ImagesStore, actions: ImagesViewActions, sections: SectionMemory, { translate, locale }: Translator) {
	let panelState: PanelState | undefined;
	let choice: ImageModelChoice = { status: "loading" };
	let hasLoadedJob = false;
	let isSizeChosen = false;
	let announcedPhase: string | undefined;
	let wasRunning = false;
	let unlockTimer: ReturnType<typeof setTimeout> | undefined;

	const formatCount = (count: number) => count.toLocaleString(locale);

	const promptInput = createTextArea({ placeholder: translate("images.promptPlaceholder"), rows: 3, onInput: syncForm });
	const promptField = createField({ label: translate("images.prompt"), control: promptInput, hint: translate("images.promptHint") });
	const promptHintId = promptInput.getAttribute("aria-describedby")!;
	const sizeSelect = createImageSizeSelect(undefined, translate, () => (isSizeChosen = true));
	const seedInput = createInput({ placeholder: translate("images.seedRandom"), onInput: syncForm });
	seedInput.inputMode = "numeric";
	const seedField = createField({ label: translate("images.seed"), control: seedInput });
	const formError = createNote("", "danger");
	formError.id = "images-form-error";
	const modelName = createElement("router-image-model ds-meta ds-ellipsis");
	const generateButton = createButton({ label: translate("images.generate"), variant: "primary", onClick: () => isLocked(generateButton) || generate() });
	const cancelButton = createButton({ label: translate("common.cancel"), onClick: () => isLocked(cancelButton) || void store.cancel() });
	const form = createCard(
		promptField,
		createElement("router-field-pair", createField({ label: translate("images.size"), control: sizeSelect }), seedField),
		formError,
		createElement("router-image-start", modelName, generateButton, cancelButton),
	);
	const blocker = createElement("router-image-blocker");
	const result = createElement("router-image-result");
	const recent = createElement("router-image-recent");
	const announcer = createElement("router-visually-hidden");
	announcer.setAttribute("role", "status");
	const element = createElement("router-images", blocker, form, result, recent, announcer);

	const syncBlocker = createRedraw(blocker, createBlockerContent);
	const syncResult = createRedraw(result, createResultContent);
	const syncRecent = createRedraw(recent, createRecentContent);

	const isRunning = () => store.getState().job?.phase === "running";

	function findSeed(): number | undefined {
		const text = seedInput.value.trim();
		return text === "" ? undefined : /^\d+$/.test(text) ? Number(text) : Number.NaN;
	}

	const isSeedValid = (seed: number | undefined) => seed === undefined || (Number.isInteger(seed) && seed <= maxSeed);

	function findFormError(): { text: string; control: HTMLElement } | undefined {
		const { length } = promptInput.value;
		if (length > maxPromptLength) {
			return { text: translate("images.promptTooLong", { length: formatCount(length), limit: formatCount(maxPromptLength) }), control: promptInput };
		}
		if (!isSeedValid(findSeed())) return { text: translate("images.seedInvalid", { max: formatCount(maxSeed) }), control: seedInput };
		return undefined;
	}

	function showFormError(error: { text: string; control: HTMLElement } | undefined) {
		formError.hidden = error === undefined;
		if (formError.textContent !== (error?.text ?? "")) formError.textContent = error?.text ?? "";
		for (const control of [promptInput, seedInput]) {
			const isInvalid = error?.control === control;
			const descriptionIds = [...(control === promptInput ? [promptHintId] : []), ...(isInvalid ? [formError.id] : [])];
			if (isInvalid) control.setAttribute("aria-invalid", "true");
			else control.removeAttribute("aria-invalid");
			if (descriptionIds.length > 0) control.setAttribute("aria-describedby", descriptionIds.join(" "));
			else control.removeAttribute("aria-describedby");
		}
	}

	function generate() {
		const error = findFormError() ?? (promptInput.value.trim() === "" ? { text: translate("images.promptMissing"), control: promptInput } : undefined);
		if (error) {
			showFormError(error);
			error.control.focus();
			return;
		}
		startImage({ prompt: promptInput.value.trim(), size: sizeSelect.value || undefined, seed: findSeed() });
	}

	function startImage(request: ImageRequest) {
		void store.start(request);
		cancelButton.focus();
	}

	const isLocked = (button: HTMLButtonElement) => button.getAttribute("aria-disabled") === "true";

	/** Generate and Cancel take each other's place, so the second click of a double click would press the other one. */
	function lockStartButtons() {
		const buttons = [generateButton, cancelButton];
		for (const button of buttons) button.setAttribute("aria-disabled", "true");
		clearTimeout(unlockTimer);
		unlockTimer = setTimeout(() => {
			for (const button of buttons) button.removeAttribute("aria-disabled");
		}, doubleClickMs);
	}

	function syncForm() {
		const isBusy = isRunning();
		if (isBusy !== wasRunning) lockStartButtons();
		wasRunning = isBusy;
		const hasCancelFocus = document.activeElement === cancelButton;
		showFormError(findFormError());
		generateButton.disabled = choice.status !== "ready";
		generateButton.hidden = isBusy;
		cancelButton.hidden = !isBusy;
		if (hasCancelFocus && !isBusy) generateButton.focus();
	}

	function syncModel(config: RouterConfig | null) {
		form.hidden = choice.status === "noProvider";
		modelName.textContent = choice.status === "ready" && config ? getModelName(config.modelNames, choice.providerId, choice.model) : "";
		modelName.title = choice.status === "ready" ? choice.model : "";
		const defaultSize = config?.imageDefaults?.size;
		if (!isSizeChosen && sizeSelect.value !== (defaultSize ?? "")) showSize(defaultSize, defaultSize);
	}

	function showSize(size: string | undefined, defaultSize: string | undefined) {
		// The router fills in the default size for a request without one, so "automatic" would not be true.
		const options = listImageSizeOptions([size, defaultSize], translate).filter(({ value }) => value !== "" || defaultSize === undefined);
		setSelectOptions(sizeSelect, options, size ?? "");
	}

	function createBlockerContent(): Node[] {
		const openProviders = (text: string) => [createNoteWithButton(text, translate("images.openProviders"), actions.openProviders)];
		if (choice.status === "loading") return [createNote(translate("images.loadingModels"))];
		if (choice.status === "noProvider") return [createNoteWithButton(translate("images.noProvider"), translate("providers.add"), actions.openAddProviderDialog)];
		if (choice.status === "noDefault") return openProviders(translate("images.noDefault"));
		if (choice.status === "providerDown") return openProviders(translate("images.providerDown", { providers: choice.providers.map(({ name }) => name).join(", ") }));
		if (choice.status === "defaultGone") {
			return openProviders(translate("images.defaultGone", { model: getModelName(panelState?.config?.modelNames ?? {}, choice.providerId, choice.model) }));
		}
		return [];
	}

	function createProgressCard({ isCancelling }: ImagesState): HTMLElement {
		const title = createElement("router-image-progress__title");
		const note = createElement("ds-meta");
		const bar = createElement("router-progress-bar", document.createElement("i"));
		bar.setAttribute("role", "progressbar");
		bar.setAttribute("aria-label", translate("images.announceRunning"));
		const content = [createElement("router-image-progress", title, note), bar];
		if (!isCancelling) content.push(createElement("ds-meta", document.createTextNode(translate("images.mayClose"))));
		return createCard(...content);
	}

	function syncElapsed() {
		const title = result.querySelector(".router-image-progress__title");
		const { startedAtMs, isCancelling } = store.getState();
		if (!title) return;
		const elapsedMs = Math.max(0, Date.now() - startedAtMs);
		const seconds = Math.floor(elapsedMs / 1000);
		const isLong = elapsedMs >= usualDurationMs;
		title.textContent = isCancelling ? translate("images.cancelling") : translate(isLong ? "images.waiting" : "images.running", { seconds });
		title.nextElementSibling!.textContent = translate(isLong ? "images.waitingNote" : "images.runningNote");
	}

	function describeFailedJob({ error, errorCode, errorParams }: Extract<ImageJob, { phase: "failed" }>): string {
		const key = [`imageError.${errorCode}`, `providerError.${errorCode}`].find((candidate): candidate is MessageKey => Object.hasOwn(en, candidate));
		return key ? translate(key, errorParams) : error;
	}

	function createStatusNotes({ job, jobError, startError, isImageLost }: ImagesState): Node[] {
		const notes: Node[] = [];
		if (jobError !== null) notes.push(createNoteWithButton(translate("images.jobUnknown", { error: jobError }), translate("panel.retry"), () => void store.refresh()));
		if (isImageLost) notes.push(createNote(translate("images.lost"), "danger"));
		if (startError !== null) notes.push(createNote(translate("images.failed", { error: startError }), "danger"));
		else if (job?.phase === "failed") notes.push(createNote(translate("images.failed", { error: describeFailedJob(job) }), "danger"));
		else if (job?.phase === "cancelled") notes.push(createHint({ text: translate("images.cancelled") }));
		return notes;
	}

	function createPicture({ preview }: ImagesState, name: string): HTMLElement {
		if (preview.status === "loading") return createNote(translate("images.loadingPreview"));
		if (preview.status === "missing") return createNote(translate("images.fileGone"), "danger");
		if (preview.status === "failed") return createNote(translate("images.previewFailed", { error: preview.error }), "danger");
		const picture = document.createElement("img");
		picture.className = "router-image-result__picture";
		picture.src = preview.previewUrl;
		picture.alt = name;
		return picture;
	}

	function createImageCard(state: ImagesState, path: string): HTMLElement {
		const name = formatImageName(path.slice(path.lastIndexOf("/") + 1));
		const finishedJob = store.findFinishedJob(path);
		const caption = createElement("ds-meta router-image-result__caption");
		caption.textContent = finishedJob ? translate("images.seedAndTime", { seed: finishedJob.image.seed, seconds: finishedJob.image.seconds }) : name;
		const buttons: HTMLElement[] = [];
		if (state.preview.status !== "missing") {
			buttons.push(
				setFocusKey(createButton({ label: translate("images.showInFinder"), onClick: () => void store.showInFinder(path) }), resultRowKey, "finder"),
				setFocusKey(createButton({ label: translate("images.copyPath"), onClick: () => void store.copyPath(path) }), resultRowKey, "copy"),
			);
		}
		if (finishedJob && choice.status === "ready" && !isRunning()) {
			const { prompt, size } = finishedJob;
			buttons.push(setFocusKey(createButton({ label: translate("images.newVersion"), onClick: () => startImage({ prompt, size }) }), resultRowKey, "version"));
		}
		const card = createCard(createPicture(state, name), caption, createElement("router-image-actions", ...buttons));
		if (state.actionResult) {
			const note = createNote(state.actionResult.text, state.actionResult.isFailure ? "danger" : "muted");
			if (!state.actionResult.isFailure) note.setAttribute("role", "status");
			card.append(note);
		}
		return card;
	}

	function createResultContent(): Node[] {
		const state = store.getState();
		const content = createStatusNotes(state);
		if (isRunning()) content.push(createProgressCard(state));
		if (state.selectedPath !== null) content.push(createImageCard(state, state.selectedPath));
		return content;
	}

	function createThumbnailButton({ path, name, thumbnailUrl }: RecentImage, isSelected: boolean): HTMLElement {
		const button = document.createElement("button");
		button.type = "button";
		button.className = "router-thumbnail";
		const imageName = formatImageName(name);
		button.setAttribute("aria-label", translate("images.show", { name: imageName }));
		button.setAttribute("aria-pressed", String(isSelected));
		button.title = imageName;
		if (thumbnailUrl === null) button.append(createElement("ds-meta router-thumbnail__name", document.createTextNode(imageName)));
		else {
			const picture = document.createElement("img");
			picture.src = thumbnailUrl;
			picture.alt = "";
			button.append(picture);
		}
		button.addEventListener("click", () => {
			void store.select(path);
			result.scrollIntoView({ block: "nearest" });
		});
		return setFocusKey(button, recentRowKey, path);
	}

	function createRecentContent(): Node[] {
		const { recentImages, recentError, selectedPath } = store.getState();
		const content: HTMLElement[] = [];
		if (recentError !== null) content.push(createNote(translate("images.recentFailed", { error: recentError }), "danger"));
		else if (recentImages === null) content.push(createNote(translate("images.loadingRecent")));
		else if (recentImages.length === 0) content.push(createHint({ text: translate("images.none") }));
		if (recentImages !== null && recentImages.length > 0) {
			content.push(createElement("router-thumbnails", ...recentImages.map((image) => createThumbnailButton(image, image.path === selectedPath))));
		}
		return [createRememberedSection(sections, { sectionId: recentRowKey, title: translate("images.recent"), content })];
	}

	function announcePhase(phase: string | undefined) {
		if (phase === announcedPhase) return;
		const wasAnnouncedRunning = announcedPhase === "running";
		announcedPhase = phase;
		if (phase === "running") announcer.textContent = translate("images.announceRunning");
		else announcer.textContent = phase === "finished" && wasAnnouncedRunning ? translate("images.announceFinished") : "";
	}

	/** After the panel was closed the form shows what the remembered image was asked for. */
	function restoreForm({ job }: ImagesState, config: RouterConfig | null) {
		if (hasLoadedJob || job === null || config === null) return;
		hasLoadedJob = true;
		if (job.phase === "idle" || promptInput.value !== "") return;
		promptInput.value = job.prompt;
		if (seedInput.value === "" && job.seed !== undefined) seedInput.value = String(job.seed);
		const defaultSize = config.imageDefaults?.size;
		if (isSizeChosen || job.size === undefined || job.size === defaultSize) return;
		isSizeChosen = true;
		showSize(job.size, defaultSize);
	}

	function sync() {
		if (!panelState) return;
		const state = store.getState();
		const { config, catalogs } = panelState;
		choice = findImageModelChoice(config, catalogs);
		const { job, preview, selectedPath, actionResult, jobError, startError, isImageLost, isCancelling, recentImages, recentError } = state;
		restoreForm(state, config);
		syncModel(config);
		syncBlocker([choice, config?.modelNames]);
		syncForm();
		// Without the elapsed time, which only changes the text of the card that is already drawn.
		const jobKey = job?.phase === "running" ? { ...job, elapsedMs: 0 } : job;
		syncResult([jobKey, preview, selectedPath, actionResult, jobError, startError, isImageLost, isCancelling, choice.status]);
		syncElapsed();
		syncRecent([recentImages, recentError, selectedPath]);
		announcePhase(startError === null ? job?.phase : "failed");
	}

	return {
		element,
		showPanelState(nextPanelState: PanelState) {
			panelState = nextPanelState;
			sync();
		},
		sync,
		syncElapsed,
	};
}
