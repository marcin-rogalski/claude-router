import { ProviderError } from "./provider-error.mjs";

/** @typedef {{ minSidePx: number, maxSidePx: number, maxAreaPx: number, stepPx: number }} DrawingLimits */

// For a provider that does not report `image_limits`. A larger image is drawn smaller and enlarged.
const usualDrawingLimits = { minSidePx: 256, maxSidePx: 2048, maxAreaPx: 2048 * 2048, stepPx: 16 };
// Below this share of the longest possible side, keeping the exact proportions would cost too much detail.
const minExactSideShare = 0.85;
/** The longest side of a file. It keeps an enlarged image from filling the memory. */
export const maxImageSidePx = 8192;
const imageSizePattern = /^([1-9]\d{0,4})x([1-9]\d{0,4})$/;

const parseSides = (size) => imageSizePattern.exec(size).slice(1).map(Number);

const clamp = (value, min, max) => Math.min(Math.max(value, min), max);

export function isImageSize(size) {
	return typeof size === "string" && imageSizePattern.test(size) && Math.max(...parseSides(size)) <= maxImageSidePx;
}

export function assertImageSizeIsValid(size) {
	if (!isImageSize(size)) throw new ProviderError("invalidImageSize", { text: String(size), max: maxImageSidePx });
}

/** @param {string} size @returns {{ widthPx: number, heightPx: number }} */
export function parseImageSize(size) {
	assertImageSizeIsValid(size);
	const [widthPx, heightPx] = parseSides(size);
	return { widthPx, heightPx };
}

/**
 * Reads `image_limits` of a model in /v1/models. Undefined when the provider reports none, or none that can be met.
 * @returns {DrawingLimits | undefined}
 */
export function findDrawingLimits(imageLimits) {
	const { min_side: minSidePx, max_side: maxSidePx, max_pixels: maxAreaPx, multiple_of: stepPx } = imageLimits ?? {};
	if (![minSidePx, maxSidePx, maxAreaPx, stepPx].every((value) => Number.isSafeInteger(value) && value > 0)) return undefined;
	const shortestPx = Math.ceil(minSidePx / stepPx) * stepPx;
	if (shortestPx > maxSidePx || shortestPx * shortestPx > maxAreaPx) return undefined;
	return { minSidePx, maxSidePx, maxAreaPx, stepPx };
}

function calculateGreatestCommonDivisor(left, right) {
	return right === 0 ? left : calculateGreatestCommonDivisor(right, left % right);
}

/** The largest size with exactly these proportions that the limits allow, or undefined when there is none. */
function findExactSides(sides, { minSidePx, maxSidePx, maxAreaPx, stepPx }) {
	const divisor = calculateGreatestCommonDivisor(...sides);
	const [widthStepPx, heightStepPx] = sides.map((sidePx) => (sidePx / divisor) * stepPx);
	const count = Math.floor(Math.min(maxSidePx / Math.max(widthStepPx, heightStepPx), Math.sqrt(maxAreaPx / (widthStepPx * heightStepPx))));
	return Math.min(widthStepPx, heightStepPx) * count >= minSidePx ? [widthStepPx * count, heightStepPx * count] : undefined;
}

/**
 * The size to ask the model for, so that the file can be cut or enlarged to `size`: close to its
 * proportions, and at least as large as it wherever the model allows that.
 * @param {string} size
 * @param {DrawingLimits} [limits]
 * @returns {string}
 */
export function calculateDrawnSize(size, limits = usualDrawingLimits) {
	const { minSidePx, maxSidePx, maxAreaPx, stepPx } = limits;
	const { widthPx, heightPx } = parseImageSize(size);
	const sides = [widthPx, heightPx];
	const coveringSides = sides.map((sidePx) => Math.ceil(sidePx / stepPx) * stepPx);
	const isWithinLimits = Math.min(...sides) >= minSidePx && Math.max(...coveringSides) <= maxSidePx && coveringSides[0] * coveringSides[1] <= maxAreaPx;
	if (isWithinLimits) return coveringSides.join("x");

	const longestPx = Math.max(...sides);
	const shortestPx = Math.min(...sides);
	const largestScale = Math.min(maxSidePx / longestPx, Math.sqrt(maxAreaPx / (widthPx * heightPx)));
	const scale = Math.min(largestScale, Math.max(1, minSidePx / shortestPx));
	const exactSides = scale === largestScale ? findExactSides(sides, limits) : undefined;
	if (exactSides && Math.max(...exactSides) >= longestPx * scale * minExactSideShare) return exactSides.join("x");

	const roundDown = (sidePx) => Math.floor(sidePx / stepPx) * stepPx;
	const lowestPx = Math.ceil(minSidePx / stepPx) * stepPx;
	const drawnShortestPx = clamp(Math.round((shortestPx * scale) / stepPx) * stepPx, lowestPx, roundDown(Math.min(maxSidePx, Math.sqrt(maxAreaPx))));
	const drawnLongestPx = clamp(Math.round((longestPx * scale) / stepPx) * stepPx, lowestPx, roundDown(Math.min(maxSidePx, maxAreaPx / drawnShortestPx)));
	return (widthPx >= heightPx ? [drawnLongestPx, drawnShortestPx] : [drawnShortestPx, drawnLongestPx]).join("x");
}

/**
 * The size of an edited image that nobody chose a size for: that of the photo, or the closest the model draws when the photo is larger.
 * @param {{ widthPx: number, heightPx: number }} photoSize
 * @param {DrawingLimits} [limits]
 * @returns {string}
 */
export function calculateEditedSize({ widthPx, heightPx }, limits) {
	const scale = Math.min(1, maxImageSidePx / Math.max(widthPx, heightPx));
	const size = [widthPx, heightPx].map((sidePx) => Math.max(1, Math.round(sidePx * scale))).join("x");
	const drawnSize = calculateDrawnSize(size, limits);
	return calculateEnlargement(drawnSize, size) > 1 ? drawnSize : size;
}

/** How much the drawn image has to grow to cover `size`. Up to 1 it loses pixels and gains none. */
export function calculateEnlargement(drawnSize, size) {
	const drawn = parseImageSize(drawnSize);
	const wanted = parseImageSize(size);
	return Math.max(wanted.widthPx / drawn.widthPx, wanted.heightPx / drawn.heightPx);
}
