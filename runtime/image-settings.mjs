import { assertImageSizeIsValid, calculateDrawnSize, isImageSize } from "./image-size.mjs";
import { ProviderError } from "./provider-error.mjs";

const maxSizeNameLength = 40;
/** More than any image model needs. A mistyped number would keep the machine busy for hours. */
export const maxImageSteps = 150;
// These have no name here: the panel names them in the owner's language until the owner does.
const startingSizes = ["1920x1080", "2560x1440", "3840x2160", "1024x1024", "1080x1920"];

/**
 * What the owner chose for images. `defaultModel` is one of `pinnedModels` that is not `isEditOnly`, `defaultSize`
 * one of `sizes`, and `sizes` is never empty. A size is known by its pixels, so no two entries have the same.
 * @typedef {{ providerId: string, model: string }} ImageModelRef
 * @typedef {ImageModelRef & { steps?: number, isEditOnly?: true }} PinnedImageModel
 * @typedef {{ size: string, name?: string }} NamedImageSize
 * @typedef {{ pinnedModels: PinnedImageModel[], defaultModel?: ImageModelRef, sizes: NamedImageSize[], defaultSize: string }} ImageSettings
 */

const isSameModel = (left, right) => left?.providerId === right?.providerId && left?.model === right?.model;

const isImageStepCount = (steps) => Number.isInteger(steps) && steps >= 1 && steps <= maxImageSteps;

export function assertImageStepsAreValid(steps) {
	if (!isImageStepCount(steps)) throw new ProviderError("invalidImageSteps", { text: String(steps), max: maxImageSteps });
}

/** @returns {ImageSettings} */
export function createDefaultImageSettings() {
	return { pinnedModels: [], sizes: startingSizes.map((size) => ({ size })), defaultSize: startingSizes[0] };
}

function withPinnedModels(settings, pinnedModels) {
	const { defaultModel, ...rest } = settings;
	const generatingModels = pinnedModels.filter(({ isEditOnly }) => !isEditOnly);
	const nextDefault = generatingModels.find((pinned) => isSameModel(pinned, defaultModel)) ?? generatingModels[0];
	return { ...rest, pinnedModels, ...(nextDefault && { defaultModel: { providerId: nextDefault.providerId, model: nextDefault.model } }) };
}

function withSizes(settings, sizes) {
	const isDefaultKept = sizes.some(({ size }) => size === settings.defaultSize);
	return { ...settings, sizes, defaultSize: isDefaultKept ? settings.defaultSize : sizes[0].size };
}

function listValidPinnedModels(pinnedModels, providers) {
	const valid = [];
	for (const { providerId, model, steps, isEditOnly } of Array.isArray(pinnedModels) ? pinnedModels.filter(Boolean) : []) {
		const isKnown = typeof model === "string" && model !== "" && providers.some((provider) => provider.id === providerId);
		if (!isKnown || valid.some((pinned) => isSameModel(pinned, { providerId, model }))) continue;
		valid.push({ providerId, model, ...(isImageStepCount(steps) && { steps }), ...(isEditOnly === true && { isEditOnly }) });
	}
	return valid;
}

function listValidSizes(sizes) {
	const valid = [];
	for (const { size, name } of Array.isArray(sizes) ? sizes.filter(Boolean) : []) {
		if (!isImageSize(size) || valid.some((known) => known.size === size)) continue;
		valid.push({ size, ...(typeof name === "string" && name.trim() !== "" && { name: name.trim().slice(0, maxSizeNameLength) }) });
	}
	return valid;
}

function findValidOwnSettings(saved, providers) {
	const defaults = createDefaultImageSettings();
	if (!saved) return defaults;
	const sizes = listValidSizes(saved.sizes);
	const settings = { ...defaults, defaultSize: saved.defaultSize, defaultModel: saved.defaultModel };
	return withPinnedModels(withSizes(settings, sizes.length > 0 ? sizes : defaults.sizes), listValidPinnedModels(saved.pinnedModels, providers));
}

/**
 * Joins the saved settings with `imageDefaults` of the routes file, all that 0.11.0 knows. This version writes both,
 * so where they differ 0.11.0 wrote last: its default model and steps win. Its size never does.
 * @returns {ImageSettings}
 */
export function findValidImageSettings({ saved, imageDefaults }, providers) {
	const settings = findValidOwnSettings(saved, providers);
	const [chosen] = listValidPinnedModels([imageDefaults], providers);
	if (!chosen || findPinnedImageModel(settings, chosen)?.isEditOnly) return settings;
	// 0.11.0 clears the steps when the default model changes, so only for the same model are missing steps a choice.
	const areStepsChosen = chosen.steps !== undefined || isSameModel(chosen, settings.defaultModel);
	const withModel = pinImageModel(settings, chosen);
	return setDefaultImageModel(areStepsChosen ? setImageModelSteps(withModel, chosen) : withModel, chosen);
}

/** `imageDefaults` for 0.11.0, which asks the model for exactly this size. Undefined without a default model. */
export function findImageDefaults(settings) {
	const pinned = settings.defaultModel && findPinnedImageModel(settings, settings.defaultModel);
	return pinned && { ...pinned, size: calculateDrawnSize(settings.defaultSize) };
}

export function findPinnedImageModel(settings, imageModel) {
	return settings.pinnedModels.find((pinned) => isSameModel(pinned, imageModel));
}

const withoutEditOnlyMark = ({ isEditOnly: _isEditOnly, ...pinned }) => pinned;

function assertImageModelIsPinned(settings, imageModel) {
	if (!findPinnedImageModel(settings, imageModel)) throw new ProviderError("imageModelNotPinned", { model: imageModel.model });
}

/** The first pinned model that is not `isEditOnly` becomes the default: versions up to 0.12.0 ask it for new images. */
export function pinImageModel(settings, { providerId, model, isEditOnly }) {
	if (findPinnedImageModel(settings, { providerId, model })) return settings;
	return withPinnedModels(settings, [...settings.pinnedModels, { providerId, model, ...(isEditOnly === true && { isEditOnly }) }]);
}

/** When the default is unpinned, the first model left that makes images becomes the default. */
export function unpinImageModel(settings, imageModel) {
	return withPinnedModels(settings, settings.pinnedModels.filter((pinned) => !isSameModel(pinned, imageModel)));
}

export function unpinProviderImageModels(settings, providerId) {
	return withPinnedModels(settings, settings.pinnedModels.filter((pinned) => pinned.providerId !== providerId));
}

/** The caller has checked that the model makes images, so the mark `isEditOnly` goes. */
export function setDefaultImageModel(settings, { providerId, model }) {
	assertImageModelIsPinned(settings, { providerId, model });
	const pinnedModels = settings.pinnedModels.map((pinned) => (isSameModel(pinned, { providerId, model }) ? withoutEditOnlyMark(pinned) : pinned));
	return { ...settings, pinnedModels, defaultModel: { providerId, model } };
}

/** Without `steps` the provider decides. */
export function setImageModelSteps(settings, { providerId, model, steps }) {
	assertImageModelIsPinned(settings, { providerId, model });
	if (steps !== undefined) assertImageStepsAreValid(steps);
	const withSteps = ({ steps: _steps, ...pinned }) => ({ ...pinned, ...(steps !== undefined && { steps }) });
	return { ...settings, pinnedModels: settings.pinnedModels.map((pinned) => (isSameModel(pinned, { providerId, model }) ? withSteps(pinned) : pinned)) };
}

function assertImageSizeIsListed(settings, size) {
	if (!settings.sizes.some((listed) => listed.size === size)) throw new ProviderError("noSuchImageSize", { size });
}

function createNamedSize(otherSizes, { name, size }) {
	assertImageSizeIsValid(size);
	const trimmedName = typeof name === "string" ? name.trim() : "";
	if (trimmedName === "") throw new ProviderError("imageSizeNameMissing");
	if (otherSizes.some((listed) => listed.size === size)) throw new ProviderError("imageSizeTaken", { size });
	return { size, name: trimmedName.slice(0, maxSizeNameLength) };
}

export function addImageSize(settings, namedSize) {
	return { ...settings, sizes: [...settings.sizes, createNamedSize(settings.sizes, namedSize)] };
}

/** A changed default stays the default under its new pixels. */
export function updateImageSize(settings, previousSize, namedSize) {
	assertImageSizeIsListed(settings, previousSize);
	const updated = createNamedSize(settings.sizes.filter(({ size }) => size !== previousSize), namedSize);
	return {
		...settings,
		sizes: settings.sizes.map((listed) => (listed.size === previousSize ? updated : listed)),
		defaultSize: settings.defaultSize === previousSize ? updated.size : settings.defaultSize,
	};
}

/** When the default is removed, the first size left becomes the default. The last size stays. */
export function removeImageSize(settings, removedSize) {
	assertImageSizeIsListed(settings, removedSize);
	if (settings.sizes.length === 1) throw new ProviderError("cannotRemoveLastImageSize");
	return withSizes(settings, settings.sizes.filter(({ size }) => size !== removedSize));
}

export function setDefaultImageSize(settings, size) {
	assertImageSizeIsListed(settings, size);
	return { ...settings, defaultSize: size };
}
