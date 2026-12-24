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

/** Names the owner chose, by provider ID and then model ID. A model without one shows its default name. */
export type ModelNames = Record<string, Record<string, string>>;

export type HaikuRoute = { providerId: string; model: string };

/** Without a model the only image model is the default. Size and steps apply to the default model alone. */
export type ImageDefaults = { providerId?: string; model?: string; size?: string; steps?: number };

export type RouterConfig = {
	providers: Provider[];
	providerKinds: ProviderKind[];
	pinnedModels: PinnedModel[];
	modelNames: ModelNames;
	haikuRoute: HaikuRoute | null;
	imageDefaults: ImageDefaults | null;
	isRestartPending: boolean;
};

export type CatalogModel = {
	id: string;
	sizeBytes?: number;
	isLoaded?: boolean;
};

export type ProviderCapabilities = { canChat: boolean; canGenerateImages: boolean };

export type ProviderCatalog =
	| {
			providerId: string;
			isReachable: true;
			capabilities: ProviderCapabilities;
			models: CatalogModel[];
			imageModels: { id: string }[];
			/** Why the chat models are missing while the image models are there. */
			chatModelsError?: string;
	  }
	| { providerId: string; isReachable: false; error: string; models: [] };

export type RouterState = RouterConfig & { catalogs: ProviderCatalog[]; refreshedAtMs: number };

export type NewProvider = { kind: string; name: string; baseUrl: string; apiKey: string };

/** What the dialog sends to test an address. `providerId` lets an edited provider fall back to its stored key. */
export type ProviderCheck = { providerId?: string; kind: string; baseUrl: string; apiKey: string };

/** An empty `apiKey` keeps the stored key. */
export type UpdatedProvider = { providerId: string; name: string; baseUrl: string; apiKey: string };

export type ImageRequest = { prompt: string; size?: string; seed?: number };

export type GeneratedImage = { path: string; seed: number; model: string; provider: string; size?: string; steps?: number; seconds: number };

/** The router runs one image at a time and remembers the last one until it restarts. */
export type ImageJob =
	| { phase: "idle" }
	| ({ phase: "running"; elapsedMs: number } & ImageRequest)
	| ({ phase: "finished"; image: GeneratedImage } & ImageRequest)
	| ({ phase: "failed"; error: string; /** Names a dictionary text for `error`, which is written for agents. */ errorCode?: string; errorParams?: Record<string, string | number> } & ImageRequest)
	| ({ phase: "cancelled" } & ImageRequest);

export type RecentImage = { path: string; name: string; savedAtMs: number; thumbnailUrl: string | null };
