import assert from "node:assert/strict";
import { test } from "node:test";
import { calculateDrawnSize, calculateEditedSize, calculateEnlargement, findDrawingLimits, isImageSize, maxImageSidePx } from "./image-size.mjs";

const drawnSizes = [
	["1920x1080", "1920x1088"],
	["1080x1920", "1088x1920"],
	["1024x1024", "1024x1024"],
	["2560x1440", "2048x1152"],
	["3840x2160", "2048x1152"],
	["2160x3840", "1152x2048"],
	["100x100", "256x256"],
	["8192x100", "2048x256"],
	["1x8192", "256x2048"],
];
const reportedLimits = { min_side: 256, max_side: 4096, max_pixels: 4_435_968, multiple_of: 16 };
const drawnSizesWithReportedLimits = [
	["1920x1080", "1920x1088"],
	["2560x1440", "2560x1440"],
	["3840x2160", "2560x1440"],
	["2160x3840", "1440x2560"],
	["4096x1024", "4096x1024"],
	["1024x1024", "1024x1024"],
	["8192x8192", "2096x2096"],
	["8192x100", "4096x256"],
];

for (const [size, drawnSize] of drawnSizes) {
	test(`${size} is drawn at ${drawnSize}`, () => assert.equal(calculateDrawnSize(size), drawnSize));
}

for (const [size, drawnSize] of drawnSizesWithReportedLimits) {
	test(`${size} is drawn at ${drawnSize} within the limits a provider reports`, () => assert.equal(calculateDrawnSize(size, findDrawingLimits(reportedLimits)), drawnSize));
}

const usualLimits = { min_side: 256, max_side: 2048, max_pixels: 2048 * 2048, multiple_of: 16 };
const oddLimits = { min_side: 300, max_side: 3000, max_pixels: 1_500_000, multiple_of: 64 };
const uncountableSideLimits = { min_side: 51, max_side: 687, max_pixels: 2048 * 2048, multiple_of: 120 };
const uncountableAreaLimits = { min_side: 51, max_side: 4000, max_pixels: 687 * 687, multiple_of: 120 };
for (const [name, limits] of Object.entries({ usualLimits, reportedLimits, oddLimits, uncountableSideLimits, uncountableAreaLimits })) {
	test(`every drawn size keeps to the side, the area and the step of ${name}, and nothing is drawn smaller without need`, () => {
		for (let widthPx = 1; widthPx <= maxImageSidePx; widthPx += 97) {
			for (let heightPx = 1; heightPx <= maxImageSidePx; heightPx += 101) {
				const size = `${widthPx}x${heightPx}`;
				const drawnSize = calculateDrawnSize(size, findDrawingLimits(limits));
				const sides = drawnSize.split("x").map(Number);
				const isAllowed = sides.every((sidePx) => sidePx % limits.multiple_of === 0 && sidePx >= limits.min_side && sidePx <= limits.max_side) && sides[0] * sides[1] <= limits.max_pixels;
				assert.ok(isAllowed, `${size} gave ${drawnSize}`);
				const covering = [widthPx, heightPx].map((sidePx) => Math.max(Math.ceil(sidePx / limits.multiple_of) * limits.multiple_of, limits.min_side));
				const isCoverable = Math.min(widthPx, heightPx) >= limits.min_side && Math.max(...covering) <= limits.max_side && covering[0] * covering[1] <= limits.max_pixels;
				if (isCoverable) assert.ok(calculateEnlargement(drawnSize, size) <= 1, `${size} gave ${drawnSize}`);
			}
		}
	});
}

test("sides that cannot be reached in whole steps are rounded down, also for an almost square image", () => {
	assert.equal(calculateDrawnSize("6842x6642", findDrawingLimits(uncountableSideLimits)), "600x600");
	assert.equal(calculateDrawnSize("6842x6642", findDrawingLimits(uncountableAreaLimits)), "720x600");
});

test("limits that are missing, damaged or cannot be met count as not reported", () => {
	const bad = [undefined, null, {}, "2048", { ...reportedLimits, max_side: "4096" }, { ...reportedLimits, multiple_of: 0 }, { ...reportedLimits, min_side: 5000 }, { ...reportedLimits, max_pixels: 1000 }];
	for (const limits of bad) assert.equal(findDrawingLimits(limits), undefined, JSON.stringify(limits));
});

test("only two whole sides up to the limit are an image size", () => {
	for (const size of ["1920x1080", "1x1", "8192x8192"]) assert.equal(isImageSize(size), true, size);
	for (const size of ["", "auto", "0x10", "10x0", "8193x10", "1920X1080", "1920 x 1080", "-1x5", "1.5x2", undefined, 7]) assert.equal(isImageSize(size), false, String(size));
});

test("an edited image keeps the size of the photo unless the model cannot draw that many pixels", () => {
	const limits = { minSidePx: 256, maxSidePx: 2048, maxAreaPx: 1024 * 1024, stepPx: 32 };
	const calculate = (widthPx, heightPx) => calculateEditedSize({ widthPx, heightPx }, limits);
	assert.deepEqual([calculate(1000, 700), calculate(100, 50), calculate(4032, 3024), calculate(3024, 4032), calculate(20_000, 5000)], ["1000x700", "100x50", "1152x864", "864x1152", "2048x512"]);
	assert.equal(calculateEditedSize({ widthPx: 4032, heightPx: 3024 }), "2048x1536");
});
