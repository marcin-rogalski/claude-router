import { createButton, createField, createHint, createIconButton, createInput } from "orca-plugin-ui";
import { en } from "../runtime/i18n/en.mjs";
import type { MessageKey, Translator } from "../runtime/i18n/translator.mjs";
import { getModelName } from "../model-names.mjs";
import { createSelect, createTextArea, setSelectOptions, type SelectOption } from "./form-controls.ts";
import { formatAddress, getImageNameFromPath } from "./format.ts";
import { findDrawingLimitsOfModel, findImageModelChoice, isSameImageModel, listChoosableImageModels, type ImageModelChoice } from "./image-model-choice.ts";
import { findSizeBeforeEnlarging, findUsualSeconds, formatImageSize, listImageSizeOptions } from "./image-sizes.ts";
import type { ImagesState, ImagesStore } from "./images-store.ts";
import { createElement, createNote, createNoteWithButton, getFocusedKey, restoreFocus, setFocusKey } from "./panel-elements.ts";
import type { PanelState } from "./panel-store.ts";
import type { PhotosStore } from "./photos-store.ts";
import { createPhotosField } from "./photos-view.ts";
import { calculateEditedSize, calculateEnlargement, type DrawingLimits } from "../runtime/image-size.mjs";
import { isLoopbackBaseUrl, isReadableOnNetwork } from "../runtime/provider-address.mjs";
import type { GeneratedImage, ImageDetails, ImageJob, ImageModelRef, ImageRequest, ImageTiming, RouterConfig } from "./protocol.ts";
import { doubleClickMs } from "./row-lock.ts";

// A request from the panel to its worker holds at most 64 KiB, and a character takes up to 3 bytes.
const maxPromptLength = 10_000;
const maxSeed = 2 ** 31 - 1;
// An image queues behind other answers for a few seconds without that being worth a word.
const longWaitRatio = 1.5;
const longWaitMarginSeconds = 10;
// The value of the size nobody chose while a photo is edited.
const photoSizeValue = "";
const resultRowKey = "image-result";

export type ImagesViewActions = {
	openModels(): void;
	openProviders(): void;
	openImageSizes(limits: DrawingLimits | undefined, onClose: () => void): void;
	listTimings(): ImageTiming[];
};

const createModelValue = ({ providerId, model }: ImageModelRef) => JSON.stringify([providerId, model]);

function parseModelValue(value: string): ImageModelRef {
	const [providerId, model] = JSON.parse(value) as [string, string];
	return { providerId, model };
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
export function createImagesView(store: ImagesStore, photosStore: PhotosStore, actions: ImagesViewActions, library: HTMLElement, { translate, locale }: Translator) {
	let panelState: PanelState | undefined;
	let choice: ImageModelChoice = { status: "loading" };
	let hasLoadedJob = false;
	let chosenModel: ImageModelRef | undefined;
	/** Undefined follows the photo while one is edited, and the default otherwise. */
	let chosenSize: string | undefined;
	let isChosenSizeListed = false;
	let announcedPhase: string | undefined;
	let wasRunning = false;
	let unlockTimer: ReturnType<typeof setTimeout> | undefined;

	const formatCount = (count: number) => count.toLocaleString(locale);

	const promptInput = createTextArea({ placeholder: translate("images.promptPlaceholder"), rows: 3, onInput: syncForm });
	const promptField = createField({ label: translate("images.prompt"), control: promptInput, hint: translate("images.promptHint") });
	const promptLabel = promptField.querySelector(".ds-field__label")!;
	const photosField = createPhotosField(photosStore, translate);
	const photosNote = createNote("");
	photosNote.setAttribute("role", "status");
	const promptHintId = promptInput.getAttribute("aria-describedby")!;
	const modelSelect = createSelect({
		value: "",
		options: [],
		onChange: (value) => {
			chosenModel = parseModelValue(value);
			sync();
		},
	});
	const sizeSelect = createSelect({
		value: "",
		options: [],
		onChange: (size) => {
			chosenSize = size === photoSizeValue ? undefined : size;
			sync();
		},
	});
	const editSizesButton = createIconButton({ label: translate("sizes.title"), icon: "edit", onClick: () => actions.openImageSizes(findChosenLimits(), () => editSizesButton.focus()) });
	const sizeField = createField({ label: translate("images.size"), control: sizeSelect });
	const sizeControls = createElement("router-size-controls");
	sizeSelect.replaceWith(sizeControls);
	sizeControls.append(sizeSelect, editSizesButton);
	const enlargedNote = createNote("");
	const modelNote = createNote("");
	modelNote.setAttribute("role", "status");
	modelNote.hidden = true;
	const seedInput = createInput({ placeholder: translate("images.seedRandom"), onInput: syncForm });
	seedInput.inputMode = "numeric";
	const seedField = createField({ label: translate("images.seed"), control: seedInput });
	const formError = createNote("", "danger");
	formError.id = "images-form-error";
	const estimate = createElement("router-image-estimate ds-meta");
	const generateButton = createButton({ label: translate("images.generate"), variant: "primary", onClick: () => isLocked(generateButton) || generate() });
	const cancelButton = createButton({ label: translate("common.cancel"), onClick: () => isLocked(cancelButton) || void store.cancel() });
	const form = createCard(
		promptField,
		photosField.element,
		createElement("router-field-pair", createField({ label: translate("images.model"), control: modelSelect }), seedField),
		sizeField,
		enlargedNote,
		modelNote,
		photosNote,
		formError,
		createElement("router-image-start", estimate, generateButton, cancelButton),
	);
	const blocker = createElement("router-image-blocker");
	const result = createElement("router-image-result");
	const announcer = createElement("router-visually-hidden");
	announcer.setAttribute("role", "status");
	const element = createElement("router-images", blocker, form, result, library, announcer);

	const syncBlocker = createRedraw(blocker, createBlockerContent);
	const syncResult = createRedraw(result, createResultContent);

	const findLimits = (imageModel: Partial<ImageModelRef>) => findDrawingLimitsOfModel(panelState?.catalogs ?? null, imageModel);
	const findChosenLimits = () => (choice.status === "ready" ? findLimits(choice) : undefined);
	const isEditing = () => photosStore.getState().photos.length > 0;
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
		const error = findFormError() ?? (promptInput.value.trim() === "" ? { text: translate(isEditing() ? "images.editPromptMissing" : "images.promptMissing"), control: promptInput } : undefined);
		if (error) {
			showFormError(error);
			error.control.focus();
			return;
		}
		if (choice.status !== "ready") return;
		const { providerId, model } = choice;
		const photoPaths = photosStore.getState().photos.map(({ path }) => path);
		const size = sizeSelect.value === photoSizeValue ? undefined : sizeSelect.value;
		startImage({ prompt: promptInput.value.trim(), size, seed: findSeed(), providerId, model, ...(photoPaths.length > 0 && { photoPaths }) });
	}

	function startImage(request: ImageRequest) {
		modelNote.textContent = "";
		modelNote.hidden = true;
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
		const { isLoading, isChoosing } = photosStore.getState();
		generateButton.disabled = choice.status !== "ready" || isLoading || isChoosing;
		generateButton.hidden = isBusy;
		cancelButton.hidden = !isBusy;
		if (hasCancelFocus && !isBusy) generateButton.focus();
	}

	const syncModelOptions = createSelectSync(modelSelect);
	const syncSizeOptions = createSelectSync(sizeSelect);

	/** Leaves the options alone while they are the same: replacing them would close an open list. */
	function createSelectSync(select: HTMLSelectElement) {
		let drawnKey = "";
		return (options: SelectOption[], value: string) => {
			const nextKey = JSON.stringify(options);
			if (nextKey !== drawnKey) setSelectOptions(select, options, value);
			drawnKey = nextKey;
			if (select.value !== value) select.value = value;
		};
	}

	const findPhotoSize = (imageModel: Partial<ImageModelRef>) => {
		const [photo] = photosStore.getState().photos;
		return photo && calculateEditedSize(photo.size, findLimits(imageModel));
	};

	function listSizeOptions({ sizes, defaultSize }: RouterConfig["imageSettings"]): SelectOption[] {
		if (!isEditing()) return listImageSizeOptions(sizes, [chosenSize ?? defaultSize], translate);
		const photoSize = choice.status === "ready" ? findPhotoSize(choice) : undefined;
		const label = photoSize === undefined ? translate("images.sizeLikePhoto") : translate("images.sizeLikePhotoIs", { size: formatImageSize(photoSize) });
		return [{ value: photoSizeValue, label }, ...listImageSizeOptions(sizes, chosenSize === undefined ? [] : [chosenSize], translate)];
	}

	function syncPrompt() {
		const label = translate(isEditing() ? "images.editPrompt" : "images.prompt");
		if (promptLabel.textContent !== label) promptLabel.textContent = label;
		promptInput.placeholder = translate(isEditing() ? "images.editPromptPlaceholder" : "images.promptPlaceholder");
	}

	/** Says who gets the photos when that is not this computer. */
	function syncPhotosNote({ providers }: RouterConfig) {
		const providerId = choice.status === "ready" ? choice.providerId : undefined;
		const provider = providers.find(({ id }) => id === providerId);
		const isLeaving = isEditing() && provider !== undefined && !isLoopbackBaseUrl(provider.baseUrl);
		photosNote.hidden = !isLeaving;
		if (!isLeaving) return;
		const texts = [translate("images.photosLeaveComputer", { provider: provider.name, address: formatAddress(provider.baseUrl) })];
		if (isReadableOnNetwork(provider.baseUrl)) texts.push(translate("images.photosReadableOnNetwork"));
		const text = texts.join(" ");
		if (photosNote.textContent !== text) photosNote.textContent = text;
	}

	function syncChoices(config: RouterConfig) {
		const { imageSettings, modelNames } = config;
		const { sizes, defaultSize } = imageSettings;
		form.hidden = choice.status === "nothingPinned";
		const imageModel = choice.status === "ready" || choice.status === "unavailable" ? { providerId: choice.providerId, model: choice.model } : undefined;
		const choosable = listChoosableImageModels(config, panelState?.catalogs ?? null, { isEdit: isEditing() });
		const listed = imageModel && !choosable.some((candidate) => isSameImageModel(candidate, imageModel)) ? [imageModel, ...choosable] : choosable;
		const modelOptions = listed.map((pinned) => ({ value: createModelValue(pinned), label: getModelName(modelNames, pinned.providerId, pinned.model) }));
		syncModelOptions(modelOptions, imageModel ? createModelValue(imageModel) : "");
		modelSelect.title = imageModel?.model ?? "";
		modelSelect.disabled = modelOptions.length === 0;
		// A size the owner has just removed from the list goes, while one brought by an older image stays.
		const isListed = sizes.some(({ size }) => size === chosenSize);
		if (isChosenSizeListed && !isListed) chosenSize = undefined;
		isChosenSizeListed = isListed;
		const size = chosenSize ?? (isEditing() ? undefined : defaultSize);
		syncSizeOptions(listSizeOptions(imageSettings), size ?? photoSizeValue);
		const drawnSize = findSizeBeforeEnlarging(size, findChosenLimits());
		enlargedNote.hidden = drawnSize === undefined;
		enlargedNote.textContent = size === undefined || drawnSize === undefined ? "" : translate("images.willEnlarge", { size: formatImageSize(size), drawnSize: formatImageSize(drawnSize) });
	}

	function findEstimate(request: Partial<ImageModelRef> & { size?: string; photoPaths?: string[] }): number | undefined {
		const { imageSettings } = panelState?.config ?? {};
		const { providerId, model, photoPaths } = request;
		const isEdit = photoPaths !== undefined;
		const isPhotoShown = isEdit && photosStore.getState().photos[0]?.path === photoPaths[0];
		const size = request.size ?? (isPhotoShown ? findPhotoSize(request) : isEdit ? undefined : imageSettings?.defaultSize);
		if (!imageSettings || providerId === undefined || model === undefined || size === undefined) return undefined;
		const steps = imageSettings.pinnedModels.find((pinned) => isSameImageModel(pinned, request))?.steps;
		return findUsualSeconds(actions.listTimings(), { providerId, model, size, steps, limits: findLimits(request), isEdit });
	}

	function syncEstimate() {
		const seconds = choice.status === "ready" ? findEstimate({ ...choice, size: sizeSelect.value || undefined, ...(isEditing() && { photoPaths: photosStore.getState().photos.map(({ path }) => path) }) }) : undefined;
		estimate.textContent = seconds === undefined ? "" : translate("images.estimate", { seconds });
		syncElapsed();
	}

	function createBlockerContent(): Node[] {
		if (choice.status === "loading") return [createNote(translate("images.loadingModels"))];
		if (choice.status === "nothingPinned") return [createNoteWithButton(translate("images.nothingPinned"), translate("images.openModels"), actions.openModels)];
		if (choice.status === "noneAble") return [createNoteWithButton(translate(isEditing() ? "images.noPinnedModelEdits" : "images.noPinnedModelGenerates"), translate("images.openModels"), actions.openModels)];
		if (choice.status === "ready") return [];
		const { providerId, model, providerName } = choice;
		const name = getModelName(panelState?.config?.modelNames ?? {}, providerId, model);
		return [createNoteWithButton(translate("images.modelUnavailable", { model: name, provider: providerName }), translate("images.openProviders"), actions.openProviders)];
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
		const { job, startedAtMs, isCancelling } = store.getState();
		if (!title || job?.phase !== "running") return;
		const elapsedMs = Math.max(0, Date.now() - startedAtMs);
		const seconds = Math.floor(elapsedMs / 1000);
		const usualSeconds = findEstimate(job);
		const isLong = usualSeconds !== undefined && seconds > usualSeconds * longWaitRatio + longWaitMarginSeconds;
		if (job.isWaiting && !isCancelling) {
			title.textContent = translate("images.queued", { seconds });
			title.nextElementSibling!.textContent = translate("images.queuedNote");
			return;
		}
		title.textContent = isCancelling ? translate("images.cancelling") : translate(isLong ? "images.waiting" : "images.running", { seconds });
		title.nextElementSibling!.textContent = isLong
			? translate("images.waitingNote")
			: usualSeconds === undefined
				? translate("images.runningNote")
				: translate("images.runningEstimate", { seconds: usualSeconds });
	}

	function describeFailedJob({ error, errorCode, errorParams }: Extract<ImageJob, { phase: "failed" }>): string {
		const key = [`mediaError.${errorCode}`, `providerError.${errorCode}`].find((candidate): candidate is MessageKey => Object.hasOwn(en, candidate));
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

	/** What the file is, when it is not simply what was asked for. */
	function describeFit({ size, drawnSize }: GeneratedImage, requestedSize: string | undefined): string | undefined {
		if (size === undefined) return undefined;
		if (requestedSize !== undefined && size !== requestedSize) return translate("images.keptDrawnSize", { size: formatImageSize(size), requestedSize: formatImageSize(requestedSize) });
		if (drawnSize === undefined || calculateEnlargement(drawnSize, size) <= 1) return undefined;
		return translate("images.wasEnlarged", { size: formatImageSize(size), drawnSize: formatImageSize(drawnSize) });
	}

	function createImageCard(state: ImagesState, path: string): HTMLElement {
		const name = getImageNameFromPath(path);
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
			const { prompt, size, photoPaths } = finishedJob;
			const { providerId, model } = finishedJob.providerId === undefined ? choice : finishedJob;
			buttons.push(setFocusKey(createButton({ label: translate("images.newVersion"), onClick: () => startImage({ prompt, size, providerId, model, ...(photoPaths && { photoPaths }) }) }), resultRowKey, "version"));
		}
		const fitText = finishedJob && describeFit(finishedJob.image, finishedJob.size);
		const card = createCard(createPicture(state, name), caption, ...(fitText === undefined ? [] : [createNote(fitText)]), createElement("router-image-actions", ...buttons));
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
		const { pinnedModels, defaultSize } = config.imageSettings;
		chosenModel ??= pinnedModels.find((pinned) => isSameImageModel(pinned, job));
		if (job.photoPaths || job.size !== defaultSize) chosenSize ??= job.size;
		if (job.photoPaths && !isEditing()) void photosStore.replaceAll(job.photoPaths);
	}

	/** Fills the form with what an image was made from, so it can be made again or changed first. */
	function fillForm(details: ImageDetails) {
		const { config } = panelState ?? {};
		if (!config) return;
		promptInput.value = details.prompt;
		seedInput.value = details.seed === undefined ? "" : String(details.seed);
		chosenSize = details.size;
		isChosenSizeListed = false;
		void photosStore.replaceAll(details.photoPaths ?? []);
		const pinned = config.imageSettings.pinnedModels.find((candidate) => isSameImageModel(candidate, details));
		if (pinned) chosenModel = pinned;
		modelNote.hidden = pinned !== undefined;
		modelNote.textContent = pinned ? "" : translate("images.reusedModelNotPinned", { model: getModelName(config.modelNames, details.providerId, details.model) });
		showForm();
	}

	function showForm() {
		sync();
		promptInput.focus({ preventScroll: true });
		element.scrollIntoView({ block: "start" });
		// The second click of a double click lands on whatever the scrolling brings under the pointer.
		lockStartButtons();
		photosField.lock();
	}

	function editImage(path: string) {
		void photosStore.add(path);
		showForm();
	}

	function followPhotoSize() {
		chosenSize = undefined;
		sync();
	}

	function sync() {
		if (!panelState) return;
		const state = store.getState();
		const { config, catalogs } = panelState;
		const { job, preview, selectedPath, actionResult, jobError, startError, isImageLost, isCancelling } = state;
		restoreForm(state, config);
		choice = findImageModelChoice(config, catalogs, chosenModel, { isEdit: isEditing() });
		photosField.sync();
		syncPrompt();
		if (config) {
			syncChoices(config);
			syncPhotosNote(config);
		}
		syncBlocker([choice, config?.modelNames, isEditing()]);
		syncForm();
		// Without the elapsed time, which only changes the text of the card that is already drawn.
		const jobKey = job?.phase === "running" ? { ...job, elapsedMs: 0 } : job;
		syncResult([jobKey, preview, selectedPath, actionResult, jobError, startError, isImageLost, isCancelling, choice.status]);
		syncEstimate();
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
		syncEstimate,
		fillForm,
		editImage,
		followPhotoSize,
	};
}
