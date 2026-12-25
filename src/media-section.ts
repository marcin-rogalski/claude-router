import { createTabs } from "orca-plugin-ui";
import type { MessageKey, Translator } from "../runtime/i18n/translator.mjs";
import { getMediaLibrary, listKindsInLibrary, type MediaKind, type MediaKindId, type MediaLibraryId } from "../runtime/media-kinds.mjs";
import { getModelName } from "../model-names.mjs";
import { openFileDialog, type FileFact } from "./file-dialog.ts";
import { formatImageName, formatPlayingTime, formatSavedAt } from "./format.ts";
import { createJobStore } from "./job-store.ts";
import { createLibraryStore, type LibraryPort } from "./library-store.ts";
import { createLibraryView, type LibraryTexts } from "./library-view.ts";
import { createMediaPreviewElement } from "./media-elements.ts";
import { createMediaView, type MediaStore, type MediaViewActions } from "./media-view.ts";
import { createElement } from "./panel-elements.ts";
import type { PanelState } from "./panel-store.ts";
import type { MediaDetails, MediaFile, MediaPreview, ModelNames } from "./protocol.ts";
import type { RouterAdminPort } from "./router-admin-port.ts";
import type { SectionMemory } from "./section-memory.ts";
import type { StudioSection } from "./studio-section.ts";

// Each drawing travels whole, so a few at a time keep the panel quick.
const drawingsPerAnswer = 4;

const createTexts = (libraryId: MediaLibraryId): LibraryTexts => ({
	title: `library.${libraryId}.title`,
	empty: `library.${libraryId}.empty`,
	loading: "library.loadingFiles",
	loadFailed: "library.filesLoadFailed",
	nothingFound: "library.noFileFound",
	showFile: "library.showFile",
	selectFile: "library.selectFile",
	trashTitle: "library.trashFilesTitle",
});

function createPort(admin: RouterAdminPort, libraryId: MediaLibraryId, hasPictures: boolean): LibraryPort<MediaFile, MediaPreview> {
	const listThumbnails = (paths: string[]) =>
		Promise.all(paths.slice(0, drawingsPerAnswer).map(async (path) => ({ path, thumbnailUrl: (await admin.findMediaPreview(path).catch(() => null))?.previewUrl ?? null })));
	return {
		listFiles: (request) => admin.listMedia({ libraryId, ...request }),
		...(hasPictures && { listThumbnails }),
		findPreview: (path) => admin.findMediaPreview(path),
		showInFinder: (path) => admin.showMediaInFinder(path),
		copyPath: (path) => admin.copyMediaPath(path),
		moveToTrash: (paths) => admin.moveMediaToTrash(paths),
	};
}

/** Draws the Studio tab of one library: the form of every kind kept in it, and the library below. */
export function createMediaSection(libraryId: MediaLibraryId, admin: RouterAdminPort, actions: MediaViewActions, sections: SectionMemory, translator: Translator): StudioSection {
	const { translate, locale } = translator;
	const kinds = listKindsInLibrary(getMediaLibrary(libraryId).id);
	const hasPictures = kinds.every(({ preview }) => preview === "picture");
	let modelNames: ModelNames = {};

	const libraryStore = createLibraryStore(createPort(admin, libraryId, hasPictures), translate, {
		trashIncompleteText: "library.trashFilesIncomplete",
		onMovedToTrash: (paths) => parts.forEach(({ store }) => store.forget(paths)),
	});
	const createPart = (kind: MediaKind) => {
		const store: MediaStore = createJobStore(
			{
				getJob: () => admin.getMediaJob(kind.id),
				startJob: (request) => admin.startMediaJob(kind.id, request),
				cancelJob: () => admin.cancelMediaJob(kind.id),
				getPath: ({ file }) => file.path,
				findPreview: (path) => admin.findMediaPreview(path),
				showInFinder: (path) => admin.showMediaInFinder(path),
				copyPath: (path) => admin.copyMediaPath(path),
			},
			translate,
			{ onFileMade: () => void libraryStore.refresh() },
		);
		const view = createMediaView(kind, store, admin, actions, translator);
		store.subscribe(view.sync);
		return { kind, store, view };
	};
	const parts = kinds.map(createPart);

	const describeModel = ({ providerId, model }: MediaDetails) => getModelName(modelNames, providerId, model);

	function getFileName({ name, details }: MediaFile): string {
		const firstLine = details?.text.split("\n").find((line) => line.trim() !== "");
		return hasPictures || firstLine === undefined ? formatImageName(name) : firstLine.trim().slice(0, 200);
	}

	function describeFile(file: MediaFile) {
		const { details, kindId } = file;
		const extra = details?.kindId === "speech" && details.soundSeconds !== undefined ? formatPlayingTime(details.soundSeconds) : translate(`studio.${kindId}.fileKind`);
		return { name: getFileName(file), tooltip: details?.text.slice(0, 200) ?? file.name, caption: [...(details ? [describeModel(details)] : []), extra].join(", ") };
	}

	function reuse(details: MediaDetails) {
		showKind(details.kindId);
		parts.find(({ kind }) => kind.id === details.kindId)?.view.fillForm(details);
	}

	function openFile(file: MediaFile, requestTrash: (onMoved: () => void, onCancel: () => void) => void) {
		const { path, details, kindId, savedAtMs } = file;
		const { preview, fields } = kinds.find(({ id }) => id === kindId)!;
		const listFacts = (): FileFact[] => [
			...(fields.includes("text") ? [{ label: translate(`studio.${kindId}.text` as MessageKey), value: details?.text }] : []),
			{ label: translate("library.madeFrom"), value: details?.sourcePath?.split("/").at(-1), title: details?.sourcePath },
			{ label: translate("images.model"), value: details ? describeModel(details) : undefined },
			{ label: translate("studio.voice"), value: details?.voice },
			{ label: translate("studio.length"), value: details?.soundSeconds === undefined ? undefined : formatPlayingTime(details.soundSeconds) },
			{ label: translate("library.duration"), value: details?.seconds === undefined ? undefined : translate("library.seconds", { seconds: details.seconds }) },
			{ label: translate("library.date"), value: formatSavedAt(savedAtMs, locale) },
		];
		openFileDialog(translator, {
			path,
			name: getFileName(file),
			listFacts,
			createPreviewElement: (found) => createMediaPreviewElement(found, getFileName(file), translate),
			loadingText: translate("studio.loadingPreview"),
			noDetailsText: details ? undefined : translate("library.noFileDetails"),
			fileActions: preview === "text" ? [{ label: translate("studio.copyText"), run: () => admin.copyTranscript(path), staysOpen: true, successText: translate("studio.textCopied") }] : [],
			reuse: () => details && reuse(details),
			findPreview: libraryStore.findPreview,
			showInFinder: libraryStore.showInFinder,
			copyPath: libraryStore.copyPath,
			requestTrash,
		});
	}

	const libraryView = createLibraryView(libraryStore, { sectionId: `library-${libraryId}`, texts: createTexts(libraryId), layout: hasPictures ? "tiles" : "rows", describeFile, openFile }, sections, translator);
	libraryStore.subscribe(libraryView.sync);

	const kindTabs = createTabs({
		label: translate("studio.kindLabel"),
		semantics: "radiogroup",
		value: kinds[0].id,
		items: kinds.map(({ id }) => ({ id, label: translate(`studio.${id}.name`) })),
		onChange: (kindId) => showKindView(kindId as MediaKindId),
	});
	function showKindView(kindId: MediaKindId) {
		for (const { kind, view } of parts) view.element.hidden = kind.id !== kindId;
	}
	function showKind(kindId: MediaKindId) {
		kindTabs.setValue(kindId);
	}
	showKindView(kinds[0].id);

	const element = createElement("router-media", ...(kinds.length > 1 ? [kindTabs.element] : []), ...parts.map(({ view }) => view.element), libraryView.element);

	/** A panel opened while a job runs shows the form of that job first. */
	let hasLookedForJob = false;
	async function refreshJobs() {
		await Promise.all(parts.map(({ store }) => store.refresh()));
		if (hasLookedForJob) return;
		hasLookedForJob = true;
		const running = parts.find(({ store }) => store.getState().job?.phase === "running");
		if (running) showKind(running.kind.id);
	}

	return {
		element,
		refresh() {
			void refreshJobs();
			void libraryStore.refresh();
		},
		clearStartErrors: () => parts.forEach(({ store }) => store.clearStartError()),
		pollJobs() {
			for (const { store, view } of parts) {
				view.syncElapsed();
				void store.pollRunningJob();
			}
		},
		showPanelState(state) {
			for (const { view } of parts) view.showPanelState(state);
			modelNames = state.config?.modelNames ?? {};
			libraryView.sync();
		},
	};
}
