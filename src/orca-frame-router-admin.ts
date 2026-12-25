import { omitUndefinedKeys } from "../json-message.mjs";
import type { ChosenPhotos } from "./protocol.ts";
import type { RouterAdminPort } from "./router-admin-port.ts";

export type OrcaFramePlugin = {
	request(name: string, input?: unknown, options?: { timeoutMs?: number }): Promise<unknown>;
};

// Each provider gets 5 s, and oMLX needs two more admin calls to tell chat models apart.
const slowRequestTimeoutMs = 30 * 1000;
// The worker reads up to 100 MB of photos and hands them to the router. Orca allows no more than this.
const photosRequestTimeoutMs = 60 * 1000;

export function createOrcaFrameRouterAdmin(plugin: OrcaFramePlugin): RouterAdminPort {
	const ask = <Answer>(name: string, input?: unknown, options?: { timeoutMs?: number }) =>
		plugin.request(name, omitUndefinedKeys(input), options) as Promise<Answer>;

	/** The window can stay open longer than one request may take. */
	async function choosePhotos(): Promise<ChosenPhotos> {
		for (let isWaiting = false; ; isWaiting = true) {
			const { photos, problems } = await ask<ChosenPhotos | { photos: null; problems?: undefined }>("images.choosePhotos", { isWaiting }, { timeoutMs: photosRequestTimeoutMs });
			if (photos) return { photos, problems };
		}
	}

	return {
		getRouterState: () => ask("models.list", undefined, { timeoutMs: slowRequestTimeoutMs }),
		pinModel: (providerId, model) => ask("models.pin", { providerId, model }),
		unpinModel: (model) => ask("models.unpin", { model }),
		renameModel: (providerId, model, name) => ask("models.rename", { providerId, model, name }),
		setModelTasks: (providerId, model, tasks) => ask("models.setTasks", { providerId, model, tasks }),
		checkProvider: (provider) => ask("providers.check", provider, { timeoutMs: slowRequestTimeoutMs }),
		addProvider: (provider) => ask("providers.add", provider),
		updateProvider: (provider) => ask("providers.update", provider),
		removeProvider: (providerId) => ask("providers.remove", { providerId }),
		setDefaultProvider: (providerId) => ask("providers.setDefault", { providerId }),
		setHaikuRoute: (haikuRoute) => ask("haiku.set", haikuRoute ?? {}),
		pinImageModel: ({ providerId, model, isEditOnly }) => ask("imageModels.pin", { providerId, model, isEditOnly }),
		unpinImageModel: ({ providerId, model }) => ask("imageModels.unpin", { providerId, model }),
		setDefaultImageModel: ({ providerId, model }) => ask("imageModels.setDefault", { providerId, model }),
		setImageModelSteps: ({ providerId, model }, steps) => ask("imageModels.setSteps", { providerId, model, steps }),
		addImageSize: ({ size, name }) => ask("imageSizes.add", { size, name }),
		updateImageSize: (previousSize, { size, name }) => ask("imageSizes.update", { previousSize, size, name }),
		removeImageSize: (size) => ask("imageSizes.remove", { size }),
		setDefaultImageSize: (size) => ask("imageSizes.setDefault", { size }),
		restartRouter: () => ask("router.restart"),
		getImageJob: () => ask("images.getJob"),
		startImageJob: (request) => ask("images.startJob", request, { timeoutMs: photosRequestTimeoutMs }),
		cancelImageJob: () => ask("images.cancelJob"),
		choosePhotos,
		listPhotos: (paths) => ask("images.listPhotos", { paths }, { timeoutMs: photosRequestTimeoutMs }),
		listImages: (request) => ask("images.list", request, { timeoutMs: slowRequestTimeoutMs }),
		listImageThumbnails: (paths) => ask("images.listThumbnails", { paths }, { timeoutMs: slowRequestTimeoutMs }),
		findImagePreview: (path) => ask("images.findPreview", { path }),
		showImageInFinder: (path) => ask("images.showInFinder", { path }),
		copyImagePath: (path) => ask("images.copyPath", { path }),
		moveImagesToTrash: (paths) => ask("images.moveToTrash", { paths }, { timeoutMs: slowRequestTimeoutMs }),
	};
}
