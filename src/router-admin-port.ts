import type { HaikuRoute, NewProvider, RouterConfig, RouterState } from "./protocol.ts";

/** What the panel asks of the router plugin's worker. Every write answers with the new config. */
export type RouterAdminPort = {
	getRouterState(): Promise<RouterState>;
	pinModel(providerId: string, model: string): Promise<RouterConfig>;
	unpinModel(model: string): Promise<RouterConfig>;
	checkProvider(provider: Omit<NewProvider, "name">): Promise<{ modelCount: number }>;
	addProvider(provider: NewProvider): Promise<RouterConfig>;
	removeProvider(providerId: string): Promise<RouterConfig>;
	setDefaultProvider(providerId: string): Promise<RouterConfig>;
	setHaikuRoute(haikuRoute: HaikuRoute | undefined): Promise<RouterConfig>;
	restartRouter(): Promise<RouterConfig>;
};
