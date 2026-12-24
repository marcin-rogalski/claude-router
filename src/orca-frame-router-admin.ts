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
		setImageDefaults: (imageDefaults) => ask("images.setDefaults", imageDefaults),
		restartRouter: () => ask("router.restart"),
		getImageJob: () => ask("images.getJob"),
		startImageJob: (request) => ask("images.startJob", request),
		cancelImageJob: () => ask("images.cancelJob"),
		listRecentImages: () => ask("images.listRecent"),
		findImagePreview: (path) => ask("images.findPreview", { path }),
		showImageInFinder: (path) => ask("images.showInFinder", { path }),
		copyImagePath: (path) => ask("images.copyPath", { path }),
	};
}
