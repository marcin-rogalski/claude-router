import type { DrawingLimits } from "../runtime/image-size.mjs";
import type { MediaKindId, MediaLibraryId } from "../runtime/media-kinds.mjs";
import type { ChosenModelTasks, ModelTask } from "../runtime/model-tasks.mjs";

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
	/** The owner's choice for an address away from this computer. A provider on this computer needs none. */
	canAgentsSendPhotos: boolean;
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

export type ModelRef = { providerId: string; model: string };

export type ImageModelRef = ModelRef;

/** `size` is written `1920x1080`. A starting size has no name until the owner gives it one. */
export type NamedImageSize = { size: string; name?: string };

/** An `isEditOnly` model makes no new images, so it is never the default. */
export type NewPinnedImageModel = ImageModelRef & { isEditOnly?: boolean };

/** `defaultModel` and `defaultSize` also serve agents that name none. `sizes` is never empty. */
export type ImageSettings = {
	pinnedModels: (NewPinnedImageModel & { steps?: number })[];
	defaultModel?: ImageModelRef;
	sizes: NamedImageSize[];
	defaultSize: string;
};

export type RouterConfig = {
	providers: Provider[];
	providerKinds: ProviderKind[];
	pinnedModels: PinnedModel[];
	modelNames: ModelNames;
	haikuRoute: HaikuRoute | null;
	imageSettings: ImageSettings;
	/** What the owner set for models their providers do not describe. */
	chosenModelTasks: ChosenModelTasks[];
	/** The model of each media kind that the form offers first and agents use when they name none. */
	defaultMediaModels: Partial<Record<MediaKindId, ModelRef>>;
	isRestartPending: boolean;
};

/** Without `drawingLimits` the provider did not report what sizes an image model draws. */
export type CatalogModel = {
	id: string;
	tasks: ModelTask[];
	/** The provider says nothing about this model, so the owner may set what it does. */
	canOwnerSetTasks?: boolean;
	sizeBytes?: number;
	isLoaded?: boolean;
	drawingLimits?: DrawingLimits;
	/** The provider passes what the model gets on to another computer. */
	isRemote?: boolean;
};

export type ProviderCatalog =
	| {
			providerId: string;
			isReachable: true;
			models: CatalogModel[];
			/** Why the chat models are missing while the models for images and audio are there. */
			chatModelsError?: string;
	  }
	| { providerId: string; isReachable: false; error: string; models: [] };

export type RouterState = RouterConfig & { catalogs: ProviderCatalog[]; refreshedAtMs: number };

export type NewProvider = { kind: string; name: string; baseUrl: string; apiKey: string; canAgentsSendPhotos: boolean };

/** What the dialog sends to test an address. `providerId` lets an edited provider fall back to its stored key. */
export type ProviderCheck = { providerId?: string; kind: string; baseUrl: string; apiKey: string };

/** An empty `apiKey` keeps the stored key. */
export type UpdatedProvider = { providerId: string; name: string; baseUrl: string; apiKey: string; canAgentsSendPhotos: boolean };

/** With `photoPaths` the model edits those files, and without `size` the image gets the size of the first one. */
export type ImageRequest = { prompt: string; size?: string; seed?: number; photoPaths?: string[] } & Partial<ImageModelRef>;

/** An image given to a model to edit. `size` is the one it is shown with. */
export type Photo = { path: string; name: string; previewUrl: string; size: { widthPx: number; heightPx: number } };

/** `problems` say why other chosen files were left out. */
export type ChosenPhotos = { photos: Photo[]; problems: string[] };

/** `drawnSize` is there when the model drew another size than the file has. */
export type GeneratedImage = { path: string; seed: number; model: string; provider: string; size?: string; drawnSize?: string; steps?: number; seconds: number };

/** `errorCode` names a dictionary text for `error`, which is written for agents. */
export type JobFailure = { error: string; errorCode?: string; errorParams?: Record<string, string | number> };

/** The router runs one job of a kind at a time and remembers the last one until it restarts. */
export type Job<Request, Result> =
	| { phase: "idle" }
	| ({ phase: "running"; elapsedMs: number; /** Another job of the router runs first. */ isWaiting?: true } & Request)
	| ({ phase: "finished" } & Result & Request)
	| ({ phase: "failed" } & JobFailure & Request)
	| ({ phase: "cancelled" } & Request);

export type ImageJob = Job<ImageRequest, { image: GeneratedImage }>;

/** How an image was made, kept on its file. */
export type ImageDetails = ImageModelRef & { prompt: string; size: string; drawnSize?: string; seed?: number; steps?: number; seconds?: number; photoPaths?: string[] };

/** `details` is null for an image made elsewhere, or before the router kept them. */
export type LibraryImage = { path: string; name: string; savedAtMs: number; details: ImageDetails | null };

export type ImageTiming = ImageModelRef & { drawnSize: string; steps?: number; seconds: number; isEdit: boolean };

/** One page holds the files after `after`, the newest first. Without `after` it is the first page. */
export type FilePageRequest = { query: string; after?: { path: string; savedAtMs: number }; limit: number };

export type ImagePage = {
	images: LibraryImage[];
	/** How many images fit the query, and how many there are. */
	matchCount: number;
	totalCount: number;
	hasMore: boolean;
	/** How long the latest images took, the newest first. */
	timings: ImageTiming[];
};

export type ImageThumbnail = { path: string; thumbnailUrl: string | null };

export type ImagePreview = { previewUrl: string; /** The pixels of the file, null when it cannot be read. */ size: string | null };

/** `audioPath` names a recording the owner chose, and the router answers with it as `sourcePath`. */
export type MediaRequest = { text?: string; voice?: string; audioPath?: string; sourcePath?: string } & Partial<ModelRef>;

/** `note` says, for agents, what was left out of a drawing because it was not safe. */
export type GeneratedMedia = { path: string; model: string; provider: string; voice?: string; soundSeconds?: number; seconds: number; note?: string };

export type MediaJob = Job<MediaRequest, { file: GeneratedMedia }>;

/** How a file was made, kept on it. `text` is what was asked for, or how a transcript begins. */
export type MediaDetails = ModelRef & { kindId: MediaKindId; text: string; seconds?: number; voice?: string; soundSeconds?: number; sourcePath?: string };

export type MediaFile = { path: string; name: string; savedAtMs: number; kindId: MediaKindId; details: MediaDetails | null };

export type MediaPageRequest = FilePageRequest & { libraryId: MediaLibraryId };

export type MediaPage = { files: MediaFile[]; matchCount: number; totalCount: number; hasMore: boolean };

/** Depends on the kind: a drawing has a `previewUrl`, a transcript a `text` and a sound a `soundUrl`. */
export type MediaPreview = { previewUrl?: string; text?: string; soundUrl?: string };

export type Recording = { path: string; name: string };
