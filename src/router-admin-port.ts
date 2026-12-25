import type { MediaKindId } from "../runtime/media-kinds.mjs";
import type { ModelTask } from "../runtime/model-tasks.mjs";
import type {
	ChosenPhotos,
	FilePageRequest,
	HaikuRoute,
	ImageJob,
	ImageModelRef,
	ImagePage,
	ImagePreview,
	ImageRequest,
	ImageThumbnail,
	MediaJob,
	MediaPage,
	MediaPageRequest,
	MediaPreview,
	MediaRequest,
	ModelRef,
	NamedImageSize,
	NewPinnedImageModel,
	NewProvider,
	Photo,
	ProviderCheck,
	Recording,
	RouterConfig,
	RouterState,
	UpdatedProvider,
} from "./protocol.ts";

/** What the panel asks of the router plugin's worker. Every write answers with the new config. */
export type RouterAdminPort = {
	getRouterState(): Promise<RouterState>;
	pinModel(providerId: string, model: string): Promise<RouterConfig>;
	unpinModel(model: string): Promise<RouterConfig>;
	/** An empty name gives the model its default name back. */
	renameModel(providerId: string, model: string, name: string): Promise<RouterConfig>;
	/** Without `tasks` the model counts as a chat model again. */
	setModelTasks(providerId: string, model: string, tasks: ModelTask[] | undefined): Promise<RouterConfig>;
	checkProvider(provider: ProviderCheck): Promise<{ modelCount: number }>;
	addProvider(provider: NewProvider): Promise<RouterConfig>;
	updateProvider(provider: UpdatedProvider): Promise<RouterConfig>;
	removeProvider(providerId: string): Promise<RouterConfig>;
	setDefaultProvider(providerId: string): Promise<RouterConfig>;
	setHaikuRoute(haikuRoute: HaikuRoute | undefined): Promise<RouterConfig>;
	pinImageModel(imageModel: NewPinnedImageModel): Promise<RouterConfig>;
	/** Unpinning the default makes the first model left that makes images the default. */
	unpinImageModel(imageModel: ImageModelRef): Promise<RouterConfig>;
	setDefaultImageModel(imageModel: ImageModelRef): Promise<RouterConfig>;
	/** Without `steps` the provider decides. */
	setImageModelSteps(imageModel: ImageModelRef, steps: number | undefined): Promise<RouterConfig>;
	addImageSize(imageSize: NamedImageSize): Promise<RouterConfig>;
	updateImageSize(previousSize: string, imageSize: NamedImageSize): Promise<RouterConfig>;
	/** Rejects for the last size. Removing the default makes the first size left the default. */
	removeImageSize(size: string): Promise<RouterConfig>;
	setDefaultImageSize(size: string): Promise<RouterConfig>;
	restartRouter(): Promise<RouterConfig>;
	getImageJob(): Promise<ImageJob>;
	/** Rejects while another image is being made. The image goes on when the panel closes. */
	startImageJob(request: ImageRequest): Promise<ImageJob>;
	cancelImageJob(): Promise<ImageJob>;
	/** Lets the owner choose files on this computer. Answers with none when they cancel. */
	choosePhotos(): Promise<ChosenPhotos>;
	/** Leaves out a file that is gone, is no image, or that the owner never chose. */
	listPhotos(paths: string[]): Promise<Photo[]>;
	listImages(request: FilePageRequest): Promise<ImagePage>;
	/** May answer for fewer paths than asked, so that the answer stays small. Ask again for the rest. */
	listImageThumbnails(paths: string[]): Promise<ImageThumbnail[]>;
	/** Answers null when the file is gone. */
	findImagePreview(path: string): Promise<ImagePreview | null>;
	showImageInFinder(path: string): Promise<void>;
	copyImagePath(path: string): Promise<void>;
	/** Answers with the paths of the files that could not be moved. */
	moveImagesToTrash(paths: string[]): Promise<{ remainingPaths: string[] }>;
	/** The model agents get for this kind when they name none. */
	setDefaultMediaModel(kindId: MediaKindId, model: ModelRef): Promise<RouterConfig>;
	getMediaJob(kindId: MediaKindId): Promise<MediaJob>;
	/** Rejects while another job of this kind runs. The job goes on when the panel closes. */
	startMediaJob(kindId: MediaKindId, request: MediaRequest): Promise<MediaJob>;
	cancelMediaJob(kindId: MediaKindId): Promise<MediaJob>;
	/** Lets the owner choose a recording on this computer. Answers null when they cancel. */
	chooseRecording(): Promise<Recording | null>;
	/** Empty when the provider names no voices. */
	listVoices(model: ModelRef): Promise<string[]>;
	listMedia(request: MediaPageRequest): Promise<MediaPage>;
	/** Answers null when the file is gone. */
	findMediaPreview(path: string): Promise<MediaPreview | null>;
	showMediaInFinder(path: string): Promise<void>;
	copyMediaPath(path: string): Promise<void>;
	copyTranscript(path: string): Promise<void>;
	/** Answers with the paths of the files that could not be moved. */
	moveMediaToTrash(paths: string[]): Promise<{ remainingPaths: string[] }>;
};
