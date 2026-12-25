import type { DrawingLimits } from "../runtime/image-size.mjs";
import type { CatalogImageModel, ImageModelRef, ProviderCatalog, RouterConfig } from "./protocol.ts";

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

function findOfferedModel(catalogs: ProviderCatalog[] | null, { providerId, model }: Partial<ImageModelRef>): CatalogImageModel | undefined {
	const catalog = catalogs?.find((candidate) => candidate.providerId === providerId);
	return catalog?.isReachable ? catalog.imageModels.find(({ id }) => id === model) : undefined;
}

export const findDrawingLimitsOfModel = (catalogs: ProviderCatalog[] | null, imageModel: Partial<ImageModelRef>): DrawingLimits | undefined => findOfferedModel(catalogs, imageModel)?.drawingLimits;

/** The pinned models to offer. One whose provider does not answer stays for a new image, but nobody knows that it edits. */
export function listChoosableImageModels(config: RouterConfig, catalogs: ProviderCatalog[] | null, { isEdit }: ImageTask): ImageModelRef[] {
	return config.imageSettings.pinnedModels.filter((pinned) => {
		const offered = findOfferedModel(catalogs, pinned);
		return isEdit ? offered?.canEdit === true : offered?.canGenerate !== false;
	});
}

/** The model the next image is asked of: `chosen` while it can be chosen, else the default, else the first that can do it. */
export function findImageModelChoice(config: RouterConfig | null, catalogs: ProviderCatalog[] | null, chosen: ImageModelRef | undefined, task: ImageTask): ImageModelChoice {
	if (!config) return { status: "loading" };
	const { pinnedModels, defaultModel } = config.imageSettings;
	if (pinnedModels.length === 0) return { status: "nothingPinned" };
	if (!catalogs) return { status: "loading" };
	const findModel = (imageModels: ImageModelRef[], wanted: ImageModelRef | undefined) => imageModels.find((imageModel) => isSameImageModel(imageModel, wanted));
	const choosable = listChoosableImageModels(config, catalogs, task);
	const unreachable = pinnedModels.filter(({ providerId }) => catalogs.some((catalog) => catalog.providerId === providerId && !catalog.isReachable));
	const imageModel = [choosable, unreachable].map((models) => findModel(models, chosen) ?? findModel(models, defaultModel) ?? models[0]).find((found) => found !== undefined);
	if (!imageModel) return { status: "noneAble" };
	const { providerId, model } = imageModel;
	if (findOfferedModel(catalogs, imageModel)) return { status: "ready", providerId, model };
	const providerName = config.providers.find((provider) => provider.id === providerId)?.name ?? providerId;
	return { status: "unavailable", providerId, model, providerName };
}
