import { en } from "../runtime/i18n/en.mjs";
import type { MessageKey, Translate } from "../runtime/i18n/translator.mjs";
import { calculateDrawnSize, calculateEnlargement, isImageSize, type DrawingLimits } from "../runtime/image-size.mjs";
import type { SelectOption } from "./form-controls.ts";
import type { ImageTiming, NamedImageSize } from "./protocol.ts";

const comparedTimings = 5;

export const formatImageSize = (size: string) => size.replace("x", " × ");

/** The owner's name for a size, or the panel's own for a starting size nobody has named. */
export function findImageSizeName({ size, name }: NamedImageSize, translate: Translate): string | undefined {
	const key = `imageSize.${size}`;
	return name ?? (Object.hasOwn(en, key) ? translate(key as MessageKey) : undefined);
}

/** `otherSizes` are sizes to offer although they are not on the owner's list. */
export function listImageSizeOptions(sizes: NamedImageSize[], otherSizes: string[], translate: Translate): SelectOption[] {
	const listedSizes = new Set(sizes.map(({ size }) => size));
	const unlisted = [...new Set(otherSizes)].filter((size) => !listedSizes.has(size)).map((size) => ({ size }));
	return [...sizes, ...unlisted].map((imageSize) => {
		const name = findImageSizeName(imageSize, translate);
		const pixels = formatImageSize(imageSize.size);
		return { value: imageSize.size, label: name === undefined ? pixels : `${name}, ${pixels}` };
	});
}

/** The smaller size the model draws, when the file of `size` can only be reached by enlarging. */
export function findSizeBeforeEnlarging(size: string | undefined, limits: DrawingLimits | undefined): string | undefined {
	if (!isImageSize(size)) return undefined;
	const drawnSize = calculateDrawnSize(size!, limits);
	return calculateEnlargement(drawnSize, size!) > 1 ? drawnSize : undefined;
}

/** How long the latest images of this model took at the size it would draw now. Undefined when there were none. */
export function findUsualSeconds(timings: ImageTiming[], request: { providerId: string; model: string; size: string; steps?: number; limits?: DrawingLimits; isEdit: boolean }): number | undefined {
	if (!isImageSize(request.size)) return undefined;
	const drawnSize = calculateDrawnSize(request.size, request.limits);
	const seconds = timings
		.filter((timing) => timing.providerId === request.providerId && timing.model === request.model && timing.drawnSize === drawnSize && timing.isEdit === request.isEdit)
		.filter((timing) => request.steps === undefined || timing.steps === request.steps)
		.slice(0, comparedTimings)
		.map((timing) => timing.seconds)
		.sort((left, right) => left - right);
	return seconds[Math.floor(seconds.length / 2)];
}
