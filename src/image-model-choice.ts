import type { DrawingLimits } from "../runtime/image-size.mjs";
import type { ImageModelRef, ProviderCatalog, RouterConfig } from "./protocol.ts";

export type ImageModelChoice =
	| { status: "loading" }
	| { status: "nothingPinned" }
	| ({ status: "ready" } & ImageModelRef)
	| ({ status: "unavailable"; providerName: string } & ImageModelRef);

export const isSameImageModel = (left: Partial<ImageModelRef> | undefined, right: Partial<ImageModelRef> | undefined) =>
	left?.providerId === right?.providerId && left?.model === right?.model;

export function findDrawingLimitsOfModel(catalogs: ProviderCatalog[] | null, { providerId, model }: Partial<ImageModelRef>): DrawingLimits | undefined {
	const catalog = catalogs?.find((candidate) => candidate.providerId === providerId);
	return catalog?.isReachable ? catalog.imageModels.find(({ id }) => id === model)?.drawingLimits : undefined;
}

/** The model the next image is asked of: `chosen` while it is pinned, else the default. */
export function findImageModelChoice(config: RouterConfig | null, catalogs: ProviderCatalog[] | null, chosen: ImageModelRef | undefined): ImageModelChoice {
	if (!config) return { status: "loading" };
	const { pinnedModels, defaultModel } = config.imageSettings;
	const imageModel = pinnedModels.find((pinned) => isSameImageModel(pinned, chosen)) ?? defaultModel;
	if (!imageModel) return { status: "nothingPinned" };
	if (!catalogs) return { status: "loading" };
	const { providerId, model } = imageModel;
	const catalog = catalogs.find((candidate) => candidate.providerId === providerId);
	if (catalog?.isReachable && catalog.imageModels.some(({ id }) => id === model)) return { status: "ready", providerId, model };
	const providerName = config.providers.find((provider) => provider.id === providerId)?.name ?? providerId;
	return { status: "unavailable", providerId, model, providerName };
}
