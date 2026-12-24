import { findDefaultImageModel } from "../runtime/image-models.mjs";
import type { Provider, ProviderCatalog, RouterConfig } from "./protocol.ts";

export type ImageModelChoice =
	| { status: "loading" }
	| { status: "ready"; providerId: string; model: string }
	| { status: "noProvider" }
	| { status: "providerDown"; providers: Provider[] }
	| { status: "noDefault" }
	| { status: "defaultGone"; providerId: string; model: string };

/** The model the router will use when a request names none, or why there is none. */
export function findImageModelChoice(config: RouterConfig | null, catalogs: ProviderCatalog[] | null): ImageModelChoice {
	if (!config || !catalogs) return { status: "loading" };
	const imageModels = catalogs.flatMap((catalog) =>
		catalog.isReachable ? catalog.imageModels.map(({ id }) => ({ model: id, provider: { id: catalog.providerId } })) : [],
	);
	const defaultImageModel: (typeof imageModels)[number] | undefined = findDefaultImageModel(imageModels, config.imageDefaults ?? undefined);
	if (defaultImageModel) return { status: "ready", providerId: defaultImageModel.provider.id, model: defaultImageModel.model };
	const { providerId, model } = config.imageDefaults ?? {};
	if (providerId !== undefined && model !== undefined) return { status: "defaultGone", providerId, model };
	if (imageModels.length > 0) return { status: "noDefault" };
	const downIds = new Set(catalogs.filter((catalog) => !catalog.isReachable).map((catalog) => catalog.providerId));
	const providers = config.providers.filter((provider) => downIds.has(provider.id));
	return providers.length > 0 ? { status: "providerDown", providers } : { status: "noProvider" };
}
