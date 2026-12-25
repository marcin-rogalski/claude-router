import type { Translate } from "../runtime/i18n/translator.mjs";
import { maxPhotoCount } from "../runtime/photo-limits.mjs";
import { getErrorMessage, getImageNameFromPath } from "./format.ts";
import type { Photo } from "./protocol.ts";
import type { RouterAdminPort } from "./router-admin-port.ts";

export type PhotosState = {
	photos: Photo[];
	/** The macOS window for choosing files is open. */
	isChoosing: boolean;
	isLoading: boolean;
	error: string | null;
};

export type PhotosStore = ReturnType<typeof createPhotosStore>;

/** The photos the next image is made from. */
export function createPhotosStore(admin: RouterAdminPort, translate: Translate, { onFirstPhotoAdded = () => {} }: { onFirstPhotoAdded?: () => void } = {}) {
	let state: PhotosState = { photos: [], isChoosing: false, isLoading: false, error: null };
	const listeners = new Set<() => void>();
	// Counts what replaces the whole list, so photos asked for before that are not added to it.
	let revision = 0;
	let loadingCount = 0;

	function change(patch: Partial<PhotosState>) {
		state = { ...state, ...patch };
		for (const listener of listeners) listener();
	}

	function append(added: Photo[]) {
		const isFirst = state.photos.length === 0 && added.length > 0;
		const newPhotos = added.filter(({ path }) => !state.photos.some((photo) => photo.path === path));
		const photos = [...state.photos, ...newPhotos];
		const isTooMany = photos.length > maxPhotoCount;
		change({ photos: photos.slice(0, maxPhotoCount), ...(isTooMany && { error: translate("images.photosFailed", { error: translate("mediaError.tooManyPhotos", { max: maxPhotoCount }) }) }) });
		return isFirst;
	}

	async function load(paths: string[], onAdded: () => void = () => {}): Promise<void> {
		if (paths.length === 0) return;
		const ownRevision = revision;
		loadingCount += 1;
		change({ isLoading: true, error: null });
		try {
			const photos = await admin.listPhotos(paths);
			if (ownRevision !== revision) return;
			if (append(photos)) onAdded();
			const missing = paths.filter((path) => !photos.some((photo) => photo.path === path));
			if (missing.length > 0) change({ error: translate("images.photosGone", { names: missing.map(getImageNameFromPath).join(", ") }) });
		} catch (error) {
			if (ownRevision === revision) change({ error: translate("images.photosFailed", { error: getErrorMessage(error) }) });
		} finally {
			loadingCount -= 1;
			change({ isLoading: loadingCount > 0 });
		}
	}

	return {
		getState: () => state,
		subscribe(listener: () => void) {
			listeners.add(listener);
			return () => listeners.delete(listener);
		},
		async choose(): Promise<void> {
			if (state.isChoosing) return;
			const ownRevision = revision;
			change({ isChoosing: true, error: null });
			try {
				const { photos, problems } = await admin.choosePhotos();
				if (ownRevision === revision) {
					if (append(photos)) onFirstPhotoAdded();
					if (problems.length > 0) change({ error: translate("images.photosFailed", { error: problems.join("; ") }) });
				} else if (photos.length + problems.length > 0) change({ error: translate("images.chosenPhotosLeftOut") });
			} catch (error) {
				change({ error: translate("images.photosFailed", { error: getErrorMessage(error) }) });
			}
			change({ isChoosing: false });
		},
		add: (path: string) => (state.photos.some((photo) => photo.path === path) ? Promise.resolve() : load([path], onFirstPhotoAdded)),
		remove: (path: string) => change({ photos: state.photos.filter((photo) => photo.path !== path), error: null }),
		replaceAll(paths: string[]): Promise<void> {
			revision += 1;
			change({ photos: [], error: null });
			return load(paths);
		},
	};
}
