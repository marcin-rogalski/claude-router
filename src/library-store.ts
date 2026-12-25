import type { MessageKey, Translate } from "../runtime/i18n/translator.mjs";
import { getErrorMessage } from "./format.ts";
import type { FilePageRequest, ImagePreview, ImageTiming, LibraryImage } from "./protocol.ts";
import type { RouterAdminPort } from "./router-admin-port.ts";

export const filesPerBatch = 24;
const thumbnailsPerRequest = 12;
// Orca refuses a request from the panel over 64 KiB.
const pathsPerTrashRequest = 100;

export type LibraryFile = { path: string; name: string; savedAtMs: number };

/** What a library asks of the worker. */
export type LibraryPort<File, Preview> = {
	listFiles(request: FilePageRequest): Promise<{ files: File[]; matchCount: number; totalCount: number; hasMore: boolean; timings?: ImageTiming[] }>;
	/** May answer for fewer paths than asked. Left out for files that have no picture. */
	listThumbnails?(paths: string[]): Promise<{ path: string; thumbnailUrl: string | null }[]>;
	/** Answers null when the file is gone. */
	findPreview(path: string): Promise<Preview | null>;
	showInFinder(path: string): Promise<void>;
	copyPath(path: string): Promise<void>;
	/** Answers with the paths of the files that could not be moved. */
	moveToTrash(paths: string[]): Promise<{ remainingPaths: string[] }>;
};

export type LibraryState<File> = {
	files: File[] | null;
	query: string;
	matchCount: number;
	totalCount: number;
	hasMore: boolean;
	timings: ImageTiming[];
	/** By `getThumbnailKey`. Null when the file cannot be drawn small, missing while it is being made. */
	thumbnailUrls: Record<string, string | null>;
	loadError: string | null;
	isSelecting: boolean;
	selectedPaths: string[];
	isMovingToTrash: boolean;
	trashError: string | null;
};

export type LibraryStore<File extends LibraryFile, Preview> = ReturnType<typeof createLibraryStore<File, Preview>>;

export const getThumbnailKey = ({ path, savedAtMs }: LibraryFile) => `${savedAtMs}:${path}`;

export const createImageLibraryPort = (admin: RouterAdminPort): LibraryPort<LibraryImage, ImagePreview> => ({
	async listFiles(request) {
		const { images, ...page } = await admin.listImages(request);
		return { files: images, ...page };
	},
	listThumbnails: (paths) => admin.listImageThumbnails(paths),
	findPreview: (path) => admin.findImagePreview(path),
	showInFinder: (path) => admin.showImageInFinder(path),
	copyPath: (path) => admin.copyImagePath(path),
	moveToTrash: (paths) => admin.moveImagesToTrash(paths),
});

export type LibraryStoreOptions = {
	/** Takes the `count` of files that stayed. */
	trashIncompleteText: MessageKey;
	onMovedToTrash(paths: string[]): void;
};

export function createLibraryStore<File extends LibraryFile, Preview>(port: LibraryPort<File, Preview>, translate: Translate, { trashIncompleteText, onMovedToTrash }: LibraryStoreOptions) {
	let state: LibraryState<File> = {
		files: null,
		query: "",
		matchCount: 0,
		totalCount: 0,
		hasMore: false,
		timings: [],
		thumbnailUrls: {},
		loadError: null,
		isSelecting: false,
		selectedPaths: [],
		isMovingToTrash: false,
		trashError: null,
	};
	const listeners = new Set<() => void>();
	// Only the answer to the latest question counts: an older query may answer last.
	let revision = 0;
	let isLoadingThumbnails = false;

	function change(patch: Partial<LibraryState<File>>) {
		state = { ...state, ...patch };
		for (const listener of listeners) listener();
	}

	function listFilesWithoutThumbnail(): File[] {
		return (state.files ?? []).filter((file) => !Object.hasOwn(state.thumbnailUrls, getThumbnailKey(file))).slice(0, thumbnailsPerRequest);
	}

	async function loadThumbnails(): Promise<void> {
		if (isLoadingThumbnails || !port.listThumbnails) return;
		isLoadingThumbnails = true;
		try {
			await loadMissingThumbnails();
		} catch {
			// The tiles stay without a thumbnail, and the next load asks again.
		} finally {
			isLoadingThumbnails = false;
		}
	}

	async function loadMissingThumbnails(): Promise<void> {
		for (let missing = listFilesWithoutThumbnail(); missing.length > 0; missing = listFilesWithoutThumbnail()) {
			const answers = await port.listThumbnails!(missing.map(({ path }) => path));
			const urlsByPath = new Map(answers.map(({ path, thumbnailUrl }) => [path, thumbnailUrl]));
			// An answer without any of them means that the files are gone or cannot be read, so asking again would never end.
			const answered = urlsByPath.size === 0 ? missing : missing.filter(({ path }) => urlsByPath.has(path));
			const added = Object.fromEntries(answered.map((file) => [getThumbnailKey(file), urlsByPath.get(file.path) ?? null]));
			change({ thumbnailUrls: { ...state.thumbnailUrls, ...added } });
		}
	}

	/** Reads the library again from the newest file until at least `count` files are there. */
	async function load(count: number, query = state.query): Promise<void> {
		revision += 1;
		const ownRevision = revision;
		try {
			const files: File[] = [];
			for (;;) {
				const last = files.at(-1);
				const page = await port.listFiles({ query, limit: count - files.length, ...(last && { after: { path: last.path, savedAtMs: last.savedAtMs } }) });
				if (ownRevision !== revision) return;
				files.push(...page.files);
				if (page.hasMore && page.files.length > 0 && files.length < count) continue;
				const listedPaths = new Set(files.map(({ path }) => path));
				const listedKeys = new Set(files.map(getThumbnailKey));
				const { matchCount, totalCount, hasMore, timings = [] } = page;
				change({
					files,
					matchCount,
					totalCount,
					hasMore,
					timings,
					loadError: null,
					selectedPaths: state.selectedPaths.filter((path) => listedPaths.has(path)),
					thumbnailUrls: Object.fromEntries(Object.entries(state.thumbnailUrls).filter(([key]) => listedKeys.has(key))),
				});
				break;
			}
		} catch (error) {
			if (ownRevision === revision) change({ loadError: getErrorMessage(error) });
			return;
		}
		void loadThumbnails();
	}

	const refresh = () => load(Math.max(filesPerBatch, state.files?.length ?? 0));

	return {
		getState: () => state,
		subscribe(listener: () => void) {
			listeners.add(listener);
			return () => listeners.delete(listener);
		},
		refresh,
		loadMore: () => load((state.files?.length ?? 0) + filesPerBatch),
		search(query: string): Promise<void> {
			change({ query });
			return load(filesPerBatch);
		},
		startSelecting: () => change({ isSelecting: true, selectedPaths: [] }),
		stopSelecting: () => change({ isSelecting: false, selectedPaths: [] }),
		toggleSelected(path: string) {
			const { selectedPaths } = state;
			change({ selectedPaths: selectedPaths.includes(path) ? selectedPaths.filter((selected) => selected !== path) : [...selectedPaths, path] });
		},
		/** Resolves to whether every file went to the Trash. */
		async moveToTrash(paths: string[]): Promise<boolean> {
			change({ isMovingToTrash: true, trashError: null });
			const movedPaths: string[] = [];
			let trashError: string | null = null;
			try {
				for (let start = 0; start < paths.length; start += pathsPerTrashRequest) {
					const requestedPaths = paths.slice(start, start + pathsPerTrashRequest);
					const remainingPaths = new Set((await port.moveToTrash(requestedPaths)).remainingPaths);
					movedPaths.push(...requestedPaths.filter((path) => !remainingPaths.has(path)));
				}
				const remainingCount = paths.length - movedPaths.length;
				if (remainingCount > 0) trashError = translate(trashIncompleteText, { count: remainingCount });
			} catch (error) {
				trashError = translate("library.trashFailed", { error: getErrorMessage(error) });
			}
			if (movedPaths.length > 0) onMovedToTrash(movedPaths);
			await refresh();
			change({ isMovingToTrash: false, trashError, ...(trashError === null && { isSelecting: false, selectedPaths: [] }) });
			return trashError === null;
		},
		findPreview: (path: string) => port.findPreview(path),
		showInFinder: (path: string) => port.showInFinder(path),
		copyPath: (path: string) => port.copyPath(path),
	};
}
