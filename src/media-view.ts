import { createButton, createField } from "orca-plugin-ui";
import type { MessageKey, Translator } from "../runtime/i18n/translator.mjs";
import { maxMediaTextLength, type MediaKind } from "../runtime/media-kinds.mjs";
import { isLoopbackBaseUrl, isReadableOnNetwork } from "../runtime/provider-address.mjs";
import { getModelName } from "../model-names.mjs";
import { createSelect, createSelectSync, createTextArea, type SelectOption } from "./form-controls.ts";
import { formatAddress, formatPlayingTime, getImageNameFromPath } from "./format.ts";
import { createActionResultNote, createFileButtons, createPhaseAnnouncer, createProgressCard, createStatusNotes, showProgress, type JobTexts } from "./job-report.ts";
import type { JobStore } from "./job-store.ts";
import { createMediaPreviewElement } from "./media-elements.ts";
import { findMediaModelChoice, listAbleModels, type MediaModelChoice } from "./media-model-choice.ts";
import { createModelValue, isSameModel, parseModelValue } from "./model-value.ts";
import { createCard, createElement, createNote, createNoteWithButton, createRedraw, setFocusKey } from "./panel-elements.ts";
import { getMediaModelRowKey, type PanelState } from "./panel-store.ts";
import type { GeneratedMedia, MediaDetails, MediaPreview, MediaRequest, ModelRef } from "./protocol.ts";
import { createRecordingField } from "./recording-field.ts";
import type { RouterAdminPort } from "./router-admin-port.ts";
import { createStartControls } from "./start-controls.ts";

export type MediaStore = JobStore<MediaRequest, { file: GeneratedMedia }, MediaPreview>;

export type MediaViewActions = { openProviders(): void; setDefaultModel(kindId: MediaKind["id"], model: ModelRef): void };

// The voice the model uses when none is named.
const ownVoiceValue = "";

/**
 * Draws the form, the progress and the result of one media kind once, and then updates them in place. Which inputs the
 * form has follows from `kind.fields`.
 */
export function createMediaView(kind: MediaKind, store: MediaStore, admin: RouterAdminPort, actions: MediaViewActions, { translate, locale }: Translator) {
	const hasText = kind.fields.includes("text");
	const hasVoice = kind.fields.includes("voice");
	const hasRecording = kind.fields.includes("audioFile");
	const resultRowKey = `${kind.id}-result`;
	const texts: JobTexts & Record<"startLabel" | "inputMissing", MessageKey> = {
		startLabel: `studio.${kind.id}.start`,
		inputMissing: `studio.${kind.id}.inputMissing`,
		announceRunning: `studio.${kind.id}.working`,
		announceFinished: `studio.${kind.id}.finished`,
		failed: `studio.${kind.id}.failed`,
		mayClose: "studio.mayClose",
		cancelled: "studio.cancelled",
		lost: "studio.lost",
	};
	const voicesByModel = new Map<string, string[]>();
	const askedVoiceModels = new Set<string>();
	let panelState: PanelState | undefined;
	let choice: MediaModelChoice = { status: "loading" };
	let chosenModel: ModelRef | undefined;
	let hasLoadedJob = false;

	const formatCount = (count: number) => count.toLocaleString(locale);
	const textInput = createTextArea({ placeholder: hasText ? translate(`studio.${kind.id}.placeholder` as MessageKey) : "", rows: 3, onInput: syncForm });
	const recordingField = createRecordingField(admin, translate, syncForm);
	const modelSelect = createSelect({ value: "", options: [], onChange: chooseModel });
	const voiceSelect = createSelect({ value: ownVoiceValue, options: [{ value: ownVoiceValue, label: translate("studio.ownVoice") }] });
	const modelField = createField({ label: translate("images.model"), control: modelSelect });
	const recordingNote = createNote("");
	recordingNote.setAttribute("role", "status");
	const formError = createNote("", "danger");
	const startControls = createStartControls(translate, { startLabel: translate(texts.startLabel), onStart: start, onCancel: () => void store.cancel() });
	const form = createCard(
		...(hasText ? [createField({ label: translate(`studio.${kind.id}.text` as MessageKey), control: textInput })] : []),
		...(hasRecording ? [recordingField.element] : []),
		createElement("router-field-pair", modelField, ...(hasVoice ? [createField({ label: translate("studio.voice"), control: voiceSelect })] : [])),
		createNote(translate(hasRecording ? "studio.recordingModelHint" : "studio.modelHint")),
		recordingNote,
		formError,
		createElement("router-image-start", createElement("router-image-estimate"), ...startControls.buttons),
	);
	const blocker = createElement("router-image-blocker");
	const progress = createElement("router-image-result");
	const preview = createElement("router-media-preview");
	const description = createElement("router-media-description");
	const fileCard = createCard(preview, description);
	const announcer = createPhaseAnnouncer(texts, translate);
	const element = createElement("router-images", blocker, form, progress, fileCard, announcer.element);

	const syncBlocker = createRedraw(blocker, createBlockerContent);
	const syncProgress = createRedraw(progress, createProgressContent);
	// Apart from the description, because redrawing a sound that is playing would stop it.
	const syncPreview = createRedraw(preview, createPreviewContent);
	const syncDescription = createRedraw(description, createDescriptionContent);
	const syncModelOptions = createSelectSync(modelSelect);
	const syncVoiceOptions = createSelectSync(voiceSelect);

	const isRunning = () => store.getState().job?.phase === "running";
	const getShownModelName = ({ providerId, model }: ModelRef) => getModelName(panelState?.config?.modelNames ?? {}, providerId, model);

	function chooseModel(value: string) {
		chosenModel = parseModelValue(value);
		actions.setDefaultModel(kind.id, chosenModel);
		sync();
	}

	function findFormError(): string | undefined {
		const { length } = textInput.value;
		if (length > maxMediaTextLength) return translate("images.promptTooLong", { length: formatCount(length), limit: formatCount(maxMediaTextLength) });
		return panelState?.rowErrors[getMediaModelRowKey(kind.id)];
	}

	function showFormError(text: string | undefined) {
		formError.hidden = text === undefined;
		if (formError.textContent !== (text ?? "")) formError.textContent = text ?? "";
	}

	const isInputMissing = () => (hasText && textInput.value.trim() === "") || (hasRecording && !recordingField.getRecording());

	function start() {
		if (textInput.value.length > maxMediaTextLength) return textInput.focus();
		if (isInputMissing()) {
			showFormError(translate(texts.inputMissing));
			return hasText ? textInput.focus() : recordingField.focus();
		}
		if (choice.status !== "ready") return;
		const { providerId, model } = choice;
		const audioPath = recordingField.getRecording()?.path;
		void store.start({
			providerId,
			model,
			...(hasText && { text: textInput.value.trim() }),
			...(hasVoice && voiceSelect.value !== ownVoiceValue && { voice: voiceSelect.value }),
			...(hasRecording && { audioPath, sourcePath: audioPath }),
		});
		startControls.focusCancel();
	}

	function syncForm() {
		showFormError(findFormError());
		startControls.sync({ isRunning: isRunning(), canStart: choice.status === "ready" && !recordingField.isChoosing() });
		syncRecordingNote();
	}

	/** Says who gets the recording when it leaves this computer, and is undefined when it stays. */
	function findLeavingText() {
		if (choice.status !== "ready" || recordingField.getRecording() === undefined) return undefined;
		const { providerId, model } = choice;
		const provider = panelState?.config?.providers.find(({ id }) => id === providerId);
		if (!provider) return undefined;
		if (!isLoopbackBaseUrl(provider.baseUrl)) {
			const leaving = translate("studio.recordingLeavesComputer", { provider: provider.name, address: formatAddress(provider.baseUrl) });
			return isReadableOnNetwork(provider.baseUrl) ? `${leaving} ${translate("studio.recordingReadableOnNetwork")}` : leaving;
		}
		const isRemote = panelState?.catalogs?.find((catalog) => catalog.providerId === providerId)?.models.find(({ id }) => id === model)?.isRemote;
		return isRemote ? translate("studio.recordingGoesToCloud", { provider: provider.name }) : undefined;
	}

	function syncRecordingNote() {
		const text = findLeavingText();
		recordingNote.hidden = text === undefined;
		if (text !== undefined && recordingNote.textContent !== text) recordingNote.textContent = text;
	}

	function syncModels() {
		const { config, catalogs } = panelState!;
		if (!config) return;
		const model = choice.status === "ready" || choice.status === "unavailable" ? { providerId: choice.providerId, model: choice.model } : undefined;
		const able = listAbleModels(kind, config, catalogs);
		const listed = model && !able.some((candidate) => isSameModel(candidate, model)) ? [model, ...able] : able;
		const hasManyProviders = new Set(listed.map(({ providerId }) => providerId)).size > 1;
		const getProviderName = (providerId: string) => config.providers.find(({ id }) => id === providerId)?.name ?? providerId;
		const options = listed.map((candidate) => ({ value: createModelValue(candidate), label: hasManyProviders ? `${getShownModelName(candidate)} · ${getProviderName(candidate.providerId)}` : getShownModelName(candidate) }));
		syncModelOptions(options, model ? createModelValue(model) : "");
		modelSelect.title = model?.model ?? "";
		modelSelect.disabled = options.length === 0;
	}

	async function loadVoices(model: ModelRef) {
		const key = createModelValue(model);
		if (askedVoiceModels.has(key)) return;
		askedVoiceModels.add(key);
		try {
			voicesByModel.set(key, await admin.listVoices(model));
		} catch {
			// The model still has a voice of its own, and the next look at the form asks again.
			askedVoiceModels.delete(key);
		}
		syncVoices();
	}

	/** `wantedVoice` is one a used file brought, which stays selected until the list of the model is there. */
	let wantedVoice: string | undefined;
	function syncVoices() {
		const voices = choice.status === "ready" ? voicesByModel.get(createModelValue(choice)) : undefined;
		const voice = wantedVoice ?? voiceSelect.value;
		const listed = voices ?? (voice === ownVoiceValue ? [] : [voice]);
		const options: SelectOption[] = [{ value: ownVoiceValue, label: translate("studio.ownVoice") }, ...listed.map((name) => ({ value: name, label: name }))];
		syncVoiceOptions(options, listed.includes(voice) ? voice : ownVoiceValue);
		if (voices) wantedVoice = undefined;
	}

	function createBlockerContent(): Node[] {
		if (choice.status === "loading") return [createNote(translate("studio.loadingModels"))];
		if (choice.status === "noneAble") return [createNoteWithButton(translate("studio.noModel"), translate("images.openProviders"), actions.openProviders)];
		if (choice.status === "ready") return [];
		return [createNoteWithButton(translate("images.modelUnavailable", { model: getShownModelName(choice), provider: choice.providerName }), translate("images.openProviders"), actions.openProviders)];
	}

	function createProgressContent(): Node[] {
		const state = store.getState();
		const content = createStatusNotes(state, texts, () => void store.refresh(), translate);
		if (isRunning()) content.push(createProgressCard(texts, state.isCancelling, translate));
		return content;
	}

	function syncElapsed() {
		const { job, startedAtMs, isCancelling } = store.getState();
		if (job?.phase !== "running") return;
		const seconds = Math.floor(Math.max(0, Date.now() - startedAtMs) / 1000);
		if (isCancelling) showProgress(progress, translate("images.cancelling"), "");
		else if (job.isWaiting) showProgress(progress, translate("images.queued", { seconds }), translate("images.queuedNote"));
		else showProgress(progress, translate("studio.running", { work: translate(texts.announceRunning), seconds }), translate("studio.runningNote"));
	}

	function createPreviewContent(): Node[] {
		const { preview: shown, selectedPath } = store.getState();
		if (selectedPath === null) return [];
		if (shown.status === "loading") return [createNote(translate("studio.loadingPreview"))];
		if (shown.status === "missing") return [createNote(translate("images.fileGone"), "danger")];
		if (shown.status === "failed") return [createNote(translate("studio.previewFailed", { error: shown.error }), "danger")];
		return [createMediaPreviewElement(shown, getImageNameFromPath(selectedPath), translate)];
	}

	function describeFile({ soundSeconds, seconds, model }: GeneratedMedia, providerId: string | undefined): string {
		const length = soundSeconds === undefined || kind.preview !== "sound" ? [] : [formatPlayingTime(soundSeconds)];
		return [...length, getShownModelName({ providerId: providerId ?? "", model }), translate("studio.madeIn", { seconds })].join(" · ");
	}

	function createDescriptionContent(): Node[] {
		const { selectedPath: path, preview: shown, actionResult } = store.getState();
		if (path === null) return [];
		const finishedJob = store.findFinishedJob(path);
		const caption = createElement("ds-meta router-image-result__caption");
		caption.textContent = finishedJob ? describeFile(finishedJob.file, finishedJob.providerId) : getImageNameFromPath(path);
		const copyTextButton = createButton({ label: translate("studio.copyText"), onClick: () => void store.runAction(path, admin.copyTranscript, translate("studio.textCopied")) });
		const buttons = shown.status === "missing" ? [] : [...(kind.preview === "text" ? [setFocusKey(copyTextButton, resultRowKey, "text")] : []), ...createFileButtons(store, path, resultRowKey, translate)];
		return [
			caption,
			...(finishedJob?.file.note === undefined ? [] : [createNote(translate("studio.drawingCleaned"))]),
			createElement("router-image-actions", ...buttons),
			...(actionResult ? [createActionResultNote(actionResult)] : []),
		];
	}

	const createRecording = (path: string | undefined) => (path === undefined ? undefined : { path, name: path.slice(path.lastIndexOf("/") + 1) });

	function fillInputs({ text = "", voice, sourcePath }: { text?: string; voice?: string; sourcePath?: string }) {
		if (hasText) textInput.value = text;
		if (hasVoice) {
			wantedVoice = voice ?? ownVoiceValue;
			syncVoices();
		}
		if (hasRecording) recordingField.setRecording(createRecording(sourcePath));
	}

	const chooseAbleModel = (wanted: Partial<ModelRef>) => {
		const { config = null, catalogs = null } = panelState ?? {};
		chosenModel = (config && listAbleModels(kind, config, catalogs).find((candidate) => isSameModel(candidate, wanted))) ?? chosenModel;
	};

	/** After the panel was closed the form shows what the remembered file was asked for. */
	function restoreForm() {
		const { job } = store.getState();
		if (hasLoadedJob || job === null || !panelState?.catalogs) return;
		hasLoadedJob = true;
		if (job.phase === "idle" || textInput.value !== "" || recordingField.getRecording()) return;
		chooseAbleModel(job);
		fillInputs(job);
	}

	/** Fills the form with what a file was made from, so it can be made again or changed first. */
	function fillForm(details: MediaDetails) {
		chooseAbleModel(details);
		fillInputs(details);
		sync();
		if (hasText) textInput.focus({ preventScroll: true });
		else recordingField.focus();
		element.scrollIntoView({ block: "start" });
		startControls.lock();
	}

	function sync() {
		if (!panelState) return;
		restoreForm();
		const { config, catalogs } = panelState;
		const { job, preview: shown, selectedPath, actionResult, jobError, startError, isResultLost, isCancelling } = store.getState();
		choice = findMediaModelChoice(kind, config, catalogs, chosenModel);
		form.hidden = choice.status === "noneAble";
		fileCard.hidden = selectedPath === null;
		syncModels();
		if (hasVoice && choice.status === "ready") void loadVoices(choice);
		syncVoices();
		syncForm();
		syncBlocker([choice, config?.modelNames]);
		// Without the elapsed time, which only changes the text of the card that is already drawn.
		syncProgress([job?.phase === "running" ? { ...job, elapsedMs: 0 } : job, jobError, startError, isResultLost, isCancelling]);
		syncPreview([selectedPath, shown]);
		syncDescription([selectedPath, shown.status, actionResult, config?.modelNames, job?.phase]);
		syncElapsed();
		announcer.announce(startError === null ? job?.phase : "failed");
	}

	recordingField.start();

	return {
		element,
		sync,
		syncElapsed,
		fillForm,
		showPanelState(nextPanelState: PanelState) {
			panelState = nextPanelState;
			sync();
		},
	};
}
