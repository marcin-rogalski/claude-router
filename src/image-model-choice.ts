import type { DrawingLimits } from "../runtime/image-size.mjs";
import { canMakeOrEditImages, hasTask } from "../runtime/model-tasks.mjs";
import type { CatalogModel, ImageModelRef, ProviderCatalog, RouterConfig } from "./protocol.ts";

export type ImageModelChoice =
	| { status: "loading" }
	| { status: "nothingPinned" }
	/** Models are pinned, and none of them does what is asked. */
	| { status: "noneAble" }
	| ({ status: "ready" } & ImageModelRef)
	| ({ status: "unavailable"; providerName: string } & ImageModelRef);

type ImageTask = { isEdit: boolean };

export const isSameImageModel = (left: Partial<ImageModelRef> | undefined, right: Partial<ImageModelRef> | undefined) =>
	left?.providerId === right?.providerId && left?.model === right?.model;

function findOfferedModel(catalogs: ProviderCatalog[] | null, { providerId, model }: Partial<ImageModelRef>): CatalogModel | undefined {
	const catalog = catalogs?.find((candidate) => candidate.providerId === providerId);
	return catalog?.models.find((candidate) => candidate.id === model && canMakeOrEditImages(candidate));
}

export const findDrawingLimitsOfModel = (catalogs: ProviderCatalog[] | null, imageModel: Partial<ImageModelRef>): DrawingLimits | undefined => findOfferedModel(catalogs, imageModel)?.drawingLimits;

/** The pinned models to offer. One whose provider does not answer stays for a new image, but nobody knows that it edits. */
export function listChoosableImageModels(config: RouterConfig, catalogs: ProviderCatalog[] | null, { isEdit }: ImageTask): ImageModelRef[] {
	return config.imageSettings.pinnedModels.filter((pinned) => {
		const offered = findOfferedModel(catalogs, pinned);
		return offered === undefined ? !isEdit : hasTask(offered, isEdit ? "imageToImage" : "textToImage");
	});
}

/**
 * The model the next image is asked of: `chosen`, else the default, else the next pinned one, without those that cannot
 * do it. One that is not available has no substitute, so photos never move to another provider by themselves.
 */
export function findImageModelChoice(config: RouterConfig | null, catalogs: ProviderCatalog[] | null, chosen: ImageModelRef | undefined, { isEdit }: ImageTask): ImageModelChoice {
	if (!config) return { status: "loading" };
	const { pinnedModels, defaultModel } = config.imageSettings;
	if (pinnedModels.length === 0) return { status: "nothingPinned" };
	if (!catalogs) return { status: "loading" };
	const canDoTask = (imageModel: ImageModelRef) => {
		const offered = findOfferedModel(catalogs, imageModel);
		return offered === undefined || hasTask(offered, isEdit ? "imageToImage" : "textToImage");
	};
	const inOrder = [chosen, defaultModel, ...pinnedModels].flatMap((wanted) => pinnedModels.find((pinned) => isSameImageModel(pinned, wanted)) ?? []);
	const imageModel = inOrder.find(canDoTask);
	if (!imageModel) return { status: "noneAble" };
	const { providerId, model } = imageModel;
	if (findOfferedModel(catalogs, imageModel)) return { status: "ready", providerId, model };
	const providerName = config.providers.find((provider) => provider.id === providerId)?.name ?? providerId;
	return { status: "unavailable", providerId, model, providerName };
}
