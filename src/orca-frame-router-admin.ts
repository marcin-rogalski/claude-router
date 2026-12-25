import type { RouterAdminPort } from "./router-admin-port.ts";

export type OrcaFramePlugin = {
	request(name: string, input?: unknown, options?: { timeoutMs?: number }): Promise<unknown>;
};

// Each provider gets 5 s, and oMLX needs two more admin calls to tell chat models apart.
const slowRequestTimeoutMs = 30 * 1000;

export function createOrcaFrameRouterAdmin(plugin: OrcaFramePlugin): RouterAdminPort {
	const ask = <Answer>(name: string, input?: unknown, options?: { timeoutMs?: number }) =>
		plugin.request(name, input, options) as Promise<Answer>;
	return {
		getRouterState: () => ask("models.list", undefined, { timeoutMs: slowRequestTimeoutMs }),
		pinModel: (providerId, model) => ask("models.pin", { providerId, model }),
		unpinModel: (model) => ask("models.unpin", { model }),
		renameModel: (providerId, model, name) => ask("models.rename", { providerId, model, name }),
		checkProvider: (provider) => ask("providers.check", provider, { timeoutMs: slowRequestTimeoutMs }),
		addProvider: (provider) => ask("providers.add", provider),
		updateProvider: (provider) => ask("providers.update", provider),
		removeProvider: (providerId) => ask("providers.remove", { providerId }),
		setDefaultProvider: (providerId) => ask("providers.setDefault", { providerId }),
		setHaikuRoute: (haikuRoute) => ask("haiku.set", haikuRoute ?? {}),
		pinImageModel: ({ providerId, model }) => ask("imageModels.pin", { providerId, model }),
		unpinImageModel: ({ providerId, model }) => ask("imageModels.unpin", { providerId, model }),
		setDefaultImageModel: ({ providerId, model }) => ask("imageModels.setDefault", { providerId, model }),
		setImageModelSteps: ({ providerId, model }, steps) => ask("imageModels.setSteps", { providerId, model, steps }),
		addImageSize: ({ size, name }) => ask("imageSizes.add", { size, name }),
		updateImageSize: (previousSize, { size, name }) => ask("imageSizes.update", { previousSize, size, name }),
		removeImageSize: (size) => ask("imageSizes.remove", { size }),
		setDefaultImageSize: (size) => ask("imageSizes.setDefault", { size }),
		restartRouter: () => ask("router.restart"),
		getImageJob: () => ask("images.getJob"),
		startImageJob: (request) => ask("images.startJob", request),
		cancelImageJob: () => ask("images.cancelJob"),
		listImages: (request) => ask("images.list", request, { timeoutMs: slowRequestTimeoutMs }),
		listImageThumbnails: (paths) => ask("images.listThumbnails", { paths }, { timeoutMs: slowRequestTimeoutMs }),
		findImagePreview: (path) => ask("images.findPreview", { path }),
		showImageInFinder: (path) => ask("images.showInFinder", { path }),
		copyImagePath: (path) => ask("images.copyPath", { path }),
		moveImagesToTrash: (paths) => ask("images.moveToTrash", { paths }, { timeoutMs: slowRequestTimeoutMs }),
	};
}
