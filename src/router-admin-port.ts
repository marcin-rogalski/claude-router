import type { HaikuRoute, NewProvider, ProviderCheck, RouterConfig, RouterState, UpdatedProvider } from "./protocol.ts";

/** What the panel asks of the router plugin's worker. Every write answers with the new config. */
export type RouterAdminPort = {
	getRouterState(): Promise<RouterState>;
	pinModel(providerId: string, model: string): Promise<RouterConfig>;
	unpinModel(model: string): Promise<RouterConfig>;
	checkProvider(provider: ProviderCheck): Promise<{ modelCount: number }>;
	addProvider(provider: NewProvider): Promise<RouterConfig>;
	updateProvider(provider: UpdatedProvider): Promise<RouterConfig>;
	removeProvider(providerId: string): Promise<RouterConfig>;
	setDefaultProvider(providerId: string): Promise<RouterConfig>;
	setHaikuRoute(haikuRoute: HaikuRoute | undefined): Promise<RouterConfig>;
	restartRouter(): Promise<RouterConfig>;
};
