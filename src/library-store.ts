import type { Translate } from "../runtime/i18n/translator.mjs";
import { getErrorMessage } from "./format.ts";
import type { ImageTiming, LibraryImage } from "./protocol.ts";
import type { RouterAdminPort } from "./router-admin-port.ts";

export const imagesPerBatch = 24;
const thumbnailsPerRequest = 12;
// Orca refuses a request from the panel over 64 KiB.
const pathsPerTrashRequest = 100;

export type LibraryState = {
	images: LibraryImage[] | null;
	query: string;
	matchCount: number;
	totalCount: number;
	hasMore: boolean;
	timings: ImageTiming[];
	/** By `getThumbnailKey`. Null when the image cannot be drawn small, missing while it is being made. */
	thumbnailUrls: Record<string, string | null>;
	loadError: string | null;
	isSelecting: boolean;
	selectedPaths: string[];
	isMovingToTrash: boolean;
	trashError: string | null;
};

export type LibraryStore = ReturnType<typeof createLibraryStore>;

export const getThumbnailKey = ({ path, savedAtMs }: LibraryImage) => `${savedAtMs}:${path}`;

export function createLibraryStore(admin: RouterAdminPort, translate: Translate, { onMovedToTrash }: { onMovedToTrash(paths: string[]): void }) {
	let state: LibraryState = {
		images: null,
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

	function change(patch: Partial<LibraryState>) {
		state = { ...state, ...patch };
		for (const listener of listeners) listener();
	}

	function findImageWithoutThumbnail(): LibraryImage[] {
		return (state.images ?? []).filter((image) => !Object.hasOwn(state.thumbnailUrls, getThumbnailKey(image))).slice(0, thumbnailsPerRequest);
	}

	async function loadThumbnails(): Promise<void> {
		if (isLoadingThumbnails) return;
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
		for (let missing = findImageWithoutThumbnail(); missing.length > 0; missing = findImageWithoutThumbnail()) {
			const answers = await admin.listImageThumbnails(missing.map(({ path }) => path));
			const urlsByPath = new Map(answers.map(({ path, thumbnailUrl }) => [path, thumbnailUrl]));
			// An answer without any of them means that the files are gone or cannot be read, so asking again would never end.
			const answered = urlsByPath.size === 0 ? missing : missing.filter(({ path }) => urlsByPath.has(path));
			const added = Object.fromEntries(answered.map((image) => [getThumbnailKey(image), urlsByPath.get(image.path) ?? null]));
			change({ thumbnailUrls: { ...state.thumbnailUrls, ...added } });
		}
	}

	/** Reads the library again from the newest image until at least `count` images are there. */
	async function load(count: number, query = state.query): Promise<void> {
		revision += 1;
		const ownRevision = revision;
		try {
			const images: LibraryImage[] = [];
			for (;;) {
				const last = images.at(-1);
				const page = await admin.listImages({ query, limit: count - images.length, ...(last && { after: { path: last.path, savedAtMs: last.savedAtMs } }) });
				if (ownRevision !== revision) return;
				images.push(...page.images);
				if (page.hasMore && page.images.length > 0 && images.length < count) continue;
				const listedPaths = new Set(images.map(({ path }) => path));
				const listedKeys = new Set(images.map(getThumbnailKey));
				const { matchCount, totalCount, hasMore, timings } = page;
				change({
					images,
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

	const refresh = () => load(Math.max(imagesPerBatch, state.images?.length ?? 0));

	return {
		getState: () => state,
		subscribe(listener: () => void) {
			listeners.add(listener);
			return () => listeners.delete(listener);
		},
		refresh,
		loadMore: () => load((state.images?.length ?? 0) + imagesPerBatch),
		search(query: string): Promise<void> {
			change({ query });
			return load(imagesPerBatch);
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
					const remainingPaths = new Set((await admin.moveImagesToTrash(requestedPaths)).remainingPaths);
					movedPaths.push(...requestedPaths.filter((path) => !remainingPaths.has(path)));
				}
				const remainingCount = paths.length - movedPaths.length;
				if (remainingCount > 0) trashError = translate("library.trashIncomplete", { count: remainingCount });
			} catch (error) {
				trashError = translate("library.trashFailed", { error: getErrorMessage(error) });
			}
			if (movedPaths.length > 0) onMovedToTrash(movedPaths);
			await refresh();
			change({ isMovingToTrash: false, trashError, ...(trashError === null && { isSelecting: false, selectedPaths: [] }) });
			return trashError === null;
		},
		findPreview: (path: string) => admin.findImagePreview(path),
		showInFinder: (path: string) => admin.showImageInFinder(path),
		copyPath: (path: string) => admin.copyImagePath(path),
	};
}
