import { canModelMake, type MediaKind } from "../runtime/media-kinds.mjs";
import { isSameModel } from "./model-value.ts";
import type { ModelRef, ProviderCatalog, RouterConfig } from "./protocol.ts";

export type MediaModelChoice = { status: "loading" } | { status: "noneAble" } | ({ status: "ready" } & ModelRef) | ({ status: "unavailable"; providerName: string } & ModelRef);

/** The offered models that make this kind. The pinned chat models come first, because the owner uses those. */
export function listAbleModels(kind: MediaKind, { pinnedModels }: RouterConfig, catalogs: ProviderCatalog[] | null): ModelRef[] {
	const able = (catalogs ?? []).flatMap(({ providerId, models }) => models.filter((model) => canModelMake(kind, model)).map(({ id }) => ({ providerId, model: id })));
	const isPinned = (model: ModelRef) => pinnedModels.some((pinned) => isSameModel(pinned, model));
	return [...able.filter(isPinned), ...able.filter((model) => !isPinned(model))];
}

/**
 * The model the next file is asked of: `chosen`, else the default, else the first one there is. One that is not
 * available has no substitute, so a recording never goes to another provider by itself.
 */
export function findMediaModelChoice(kind: MediaKind, config: RouterConfig | null, catalogs: ProviderCatalog[] | null, chosen: ModelRef | undefined): MediaModelChoice {
	if (!config || !catalogs) return { status: "loading" };
	const able = listAbleModels(kind, config, catalogs);
	const wanted = chosen ?? config.defaultMediaModels[kind.id];
	if (!wanted) return able.length === 0 ? { status: "noneAble" } : { status: "ready", ...able[0] };
	const { providerId, model } = wanted;
	if (able.some((candidate) => isSameModel(candidate, wanted))) return { status: "ready", providerId, model };
	return { status: "unavailable", providerId, model, providerName: config.providers.find(({ id }) => id === providerId)?.name ?? providerId };
}
