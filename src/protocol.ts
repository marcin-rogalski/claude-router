export type ProviderKind = {
	kind: string;
	name: string;
	baseUrl: string;
	apiKeySource: "omlx-settings" | "routes";
};

export type Provider = {
	id: string;
	name: string;
	kind: string;
	baseUrl: string;
	isDefault: boolean;
	apiKeySource: "omlx" | "own" | "none";
};

export type PinnedModel = {
	model: string;
	label: string;
	providerId?: string;
	providerName?: string;
};

export type HaikuRoute = { providerId: string; model: string };

export type RouterConfig = {
	providers: Provider[];
	providerKinds: ProviderKind[];
	pinnedModels: PinnedModel[];
	haikuRoute: HaikuRoute | null;
	isRestartPending: boolean;
};

export type CatalogModel = {
	id: string;
	canChat: boolean;
	engineType?: string;
	sizeBytes?: number;
	isLoaded?: boolean;
};

export type ProviderCatalog =
	| { providerId: string; isReachable: true; models: CatalogModel[] }
	| { providerId: string; isReachable: false; error: string; models: [] };

export type RouterState = RouterConfig & { catalogs: ProviderCatalog[]; refreshedAtMs: number };

export type NewProvider = { kind: string; name: string; baseUrl: string; apiKey: string };
