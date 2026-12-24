import type { HaikuRoute, ImageDefaults, ImageJob, ImageRequest, NewProvider, ProviderCheck, RecentImage, RouterConfig, RouterState, UpdatedProvider } from "./protocol.ts";

/** What the panel asks of the router plugin's worker. Every write answers with the new config. */
export type RouterAdminPort = {
	getRouterState(): Promise<RouterState>;
	pinModel(providerId: string, model: string): Promise<RouterConfig>;
	unpinModel(model: string): Promise<RouterConfig>;
	/** An empty name gives the model its default name back. */
	renameModel(providerId: string, model: string, name: string): Promise<RouterConfig>;
	checkProvider(provider: ProviderCheck): Promise<{ modelCount: number }>;
	addProvider(provider: NewProvider): Promise<RouterConfig>;
	updateProvider(provider: UpdatedProvider): Promise<RouterConfig>;
	removeProvider(providerId: string): Promise<RouterConfig>;
	setDefaultProvider(providerId: string): Promise<RouterConfig>;
	setHaikuRoute(haikuRoute: HaikuRoute | undefined): Promise<RouterConfig>;
	setImageDefaults(imageDefaults: ImageDefaults): Promise<RouterConfig>;
	restartRouter(): Promise<RouterConfig>;
	getImageJob(): Promise<ImageJob>;
	/** Rejects while another image is being made. The image goes on when the panel closes. */
	startImageJob(request: ImageRequest): Promise<ImageJob>;
	cancelImageJob(): Promise<ImageJob>;
	listRecentImages(): Promise<RecentImage[]>;
	/** Answers null when the file is gone. */
	findImagePreview(path: string): Promise<{ previewUrl: string } | null>;
	showImageInFinder(path: string): Promise<void>;
	copyImagePath(path: string): Promise<void>;
};
