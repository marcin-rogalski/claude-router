import { randomInt } from "node:crypto";
import { dirname } from "node:path";
import { assertAgentsCanSendPhotos, canAgentsSendPhotos } from "./photo-consent.mjs";
import { recordImageDetails } from "./image-details.mjs";
import { findImageFormat, fitImage, getImageFormatFromPath, getImagesDir, imageExtensions } from "./image-files.mjs";
import { assertProviderWasInTime, fetchImageCatalog, findDefaultEditingModel, findDefaultGeneratingModel } from "./image-models.mjs";
import { assertImageStepsAreValid, findPinnedImageModel } from "./image-settings.mjs";
import { assertImageSizeIsValid, calculateDrawnSize, calculateEditedSize, calculateEnlargement, isImageSize } from "./image-size.mjs";
import { assertPhotoPathsAreValid, getPhotoSize, readPhotos } from "./photos.mjs";
import { MediaError } from "./media-error.mjs";
import { isLoopbackBaseUrl } from "./provider-address.mjs";
import { createJsonBody, createMultipartBody, findJson, postToProvider } from "./provider-request.mjs";
import { prepareChosenPath, prepareDefaultPath, saveNewFile } from "./saved-files.mjs";

const maxSeed = 2 ** 31 - 1;
const inputNames = ["prompt", "output_path", "size", "steps", "seed", "model"];

function describeFailures(failures) {
	return failures.map(({ provider, reason }) => `${provider.name} at ${provider.baseUrl} does not answer (${reason})`).join("; ");
}

/** Checks what needs no provider, so a wrong input is refused before any wait. */
export function assertImageInputIsValid(input) {
	const unknownName = Object.keys(input).find((name) => !inputNames.includes(name));
	if (unknownName) throw new Error(`there is no input ${unknownName}; use ${inputNames.join(", ")}`);
	const { prompt, size, steps, seed, model, output_path: outputPath } = input;
	if (typeof prompt !== "string" || prompt.trim() === "") throw new MediaError("emptyPrompt", {}, "prompt must be a text that is not empty");
	if (size !== undefined) assertImageSizeIsValid(size);
	if (steps !== undefined) assertImageStepsAreValid(steps);
	if (seed !== undefined && (!Number.isInteger(seed) || seed < 0 || seed > maxSeed)) {
		throw new MediaError("invalidSeed", { max: maxSeed }, `seed must be a whole number from 0 to ${maxSeed}`);
	}
	if (model !== undefined && typeof model !== "string") throw new Error("model must be a text");
	if (outputPath !== undefined && typeof outputPath !== "string") throw new Error("output_path must be a text");
}

/** Checks the input of an edit, and that every file in it is an image, before any wait. */
export async function assertEditInputIsValid({ image_paths: imagePaths, ...input }, { signal }) {
	assertPhotoPathsAreValid(imagePaths);
	assertImageInputIsValid(input);
	await readPhotos(imagePaths, { signal });
}

function assertCatalogHasImageModels({ imageModels, failures }, routes) {
	if (routes.providers.length === 0) throw new MediaError("noProvider", {}, "no provider is configured: add one in the Claude Router panel");
	if (imageModels.length > 0) return;
	const providerNames = routes.providers.map((provider) => provider.name).join(", ");
	if (failures.length === 0) throw new MediaError("noImageModelOffered", { providers: providerNames }, `no provider offers an image model (asked: ${providerNames})`);
	assertProviderWasInTime(failures);
	const failureList = failures.map(({ provider, reason }) => `${provider.name} (${provider.baseUrl}, ${reason})`).join("; ");
	throw new MediaError("noImageModelAvailable", { failures: failureList }, `no image model is available: ${describeFailures(failures)}`);
}

function getImageModel(catalog, routes, { model: requestedModel, providerId, isEdit }) {
	assertCatalogHasImageModels(catalog, routes);
	const { failures } = catalog;
	const imageModels = catalog.imageModels.filter(({ canEdit, canGenerate }) => (isEdit ? canEdit : canGenerate));
	const downNote = failures.length > 0 ? `. ${describeFailures(failures)}` : "";
	if (imageModels.length === 0) {
		assertProviderWasInTime(failures);
		if (isEdit) throw new MediaError("noEditingModel", {}, `no image model can edit an image${downNote}`);
		throw new MediaError("noGeneratingModel", {}, `the image models can only edit an image${downNote}`);
	}
	const { imageModel: defaultImageModel, missingModel } = isEdit
		? findDefaultEditingModel(catalog.imageModels, routes.imageSettings)
		: { imageModel: findDefaultGeneratingModel(catalog.imageModels, routes.imageSettings) };
	const modelNames = imageModels.map(({ model }) => model).join(", ");
	if (requestedModel !== undefined) {
		const isRequested = ({ model, provider }) => model === requestedModel && (providerId === undefined || provider.id === providerId);
		if (defaultImageModel && isRequested(defaultImageModel)) return defaultImageModel;
		const requested = imageModels.find(isRequested);
		if (!requested && catalog.imageModels.some(isRequested)) {
			if (isEdit) throw new MediaError("modelCannotEdit", { model: requestedModel }, `${requestedModel} cannot edit an image; these can: ${modelNames}${downNote}`);
			throw new MediaError("modelCannotGenerate", { model: requestedModel }, `${requestedModel} can only edit an image; these can make one: ${modelNames}${downNote}`);
		}
		if (!requested) assertProviderWasInTime(failures, providerId);
		if (!requested) throw new MediaError("imageModelGone", { model: requestedModel }, `there is no image model ${requestedModel}; available: ${modelNames}${downNote}`);
		return requested;
	}
	if (defaultImageModel) return defaultImageModel;
	const chosenModel = routes.imageSettings.defaultModel?.model;
	const missingChoice = missingModel ?? (isEdit ? undefined : routes.imageSettings.defaultModel);
	if (missingChoice) assertProviderWasInTime(failures, missingChoice.providerId);
	const advice = `pass model, one of ${modelNames}${downNote}`;
	if (missingModel) throw new MediaError("editingModelGone", { model: missingModel.model }, `the pinned image model ${missingModel.model} is not available, so no photo was sent: ${advice}`);
	if (isEdit) throw new MediaError("noPinnedEditingModel", {}, `no pinned image model can edit an image: ${advice}`);
	if (chosenModel) throw new MediaError("defaultImageModelGone", { model: chosenModel }, `the default image model ${chosenModel} is not available: ${advice}`);
	throw new MediaError("noDefaultImageModel", {}, `there are several image models and no default: ${advice}`);
}

const toFormFile = ({ bytes }, index) => {
	const format = findImageFormat(bytes);
	return { field: "image", name: `image-${index + 1}.${format}`, contentType: `image/${format}`, bytes };
};

async function requestImage(provider, { apiKey, fields, photos, signal, getNowMs }) {
	const isEdit = photos.length > 0;
	const { bytes: answerBytes, seconds } = await postToProvider(provider, {
		path: isEdit ? "/v1/images/edits" : "/v1/images/generations",
		apiKey,
		body: isEdit ? createMultipartBody(fields, photos.map(toFormFile)) : createJsonBody(fields),
		signal,
		getNowMs,
	});
	const image = findJson(answerBytes)?.data?.[0];
	if (typeof image?.b64_json !== "string" || image.b64_json === "") {
		throw new MediaError("noImageInAnswer", { provider: provider.name }, `${provider.name} answered without an image`);
	}
	const bytes = Buffer.from(image.b64_json, "base64");
	if (!findImageFormat(bytes)) {
		throw new MediaError("notAnImage", { provider: provider.name }, `${provider.name} sent something that is not a PNG, JPEG or WebP image, so nothing was saved`);
	}
	return { bytes, size: image.size, steps: image.steps, seconds };
}

const toModelRef = ({ model, provider }) => ({ providerId: provider.id, model });

/** Lists every image model, the default first, the sizes the owner keeps, and the providers that did not answer. */
export async function listImageModels({ routes, findApiKey, fetch }) {
	const catalog = await fetchImageCatalog(routes, { findApiKey, fetch });
	assertCatalogHasImageModels(catalog, routes);
	const { imageSettings } = routes;
	const defaultImageModel = findDefaultGeneratingModel(catalog.imageModels, imageSettings);
	const { imageModel: defaultEditingModel } = findDefaultEditingModel(catalog.imageModels, imageSettings);
	const models = catalog.imageModels
		.map((imageModel) => ({
			model: imageModel.model,
			provider: imageModel.provider.name,
			isDefault: imageModel === defaultImageModel,
			canGenerate: imageModel.canGenerate,
			canEdit: imageModel.canEdit,
			isDefaultForEditing: imageModel === defaultEditingModel,
			isOnThisComputer: isLoopbackBaseUrl(imageModel.provider.baseUrl),
			canAgentsSendPhotos: canAgentsSendPhotos(imageModel.provider),
			defaultSteps: findPinnedImageModel(imageSettings, toModelRef(imageModel))?.steps,
		}))
		.sort((left, right) => Number(right.isDefault) - Number(left.isDefault));
	return {
		models,
		defaultSize: imageSettings.defaultSize,
		sizes: imageSettings.sizes,
		notAnswering: catalog.failures.map(({ provider, reason }) => ({ provider: provider.name, reason })),
	};
}

/** An image that took minutes is kept in the size the model drew when it cannot be fitted. */
async function fitOrKeepImage(image, { format, size, requestedDrawnSize }) {
	try {
		const { bytes, drawnSize } = await fitImage(image.bytes, { format, size });
		if (drawnSize === size) return { bytes, size };
		const note = calculateEnlargement(drawnSize, size) > 1 ? `The model drew ${drawnSize}. The file was enlarged to ${size}, so it holds no more detail than ${drawnSize}.` : undefined;
		return { bytes, size, drawnSize, note };
	} catch (error) {
		const keptSize = isImageSize(image.size) ? image.size : requestedDrawnSize;
		if (keptSize === size) return { bytes: image.bytes, size };
		return { bytes: image.bytes, size: keptSize, note: `The file has the size the model drew, not ${size}: ${error.message}` };
	}
}

/**
 * Makes one image in exactly the wanted size and saves it as a new file. The seed is always known, so the
 * same image can be made again. `providerId` tells apart two providers with a model of the same name. With
 * `photos` the model edits them. Photos the owner did not pick need consent: see `isOwnerRequest`.
 */
export async function generateImage(input, { routes, homeDir, findApiKey, fetch, providerId, photos = [], isOwnerRequest = false, signal, getNowMs = Date.now }) {
	assertImageInputIsValid(input);
	const { prompt, seed = randomInt(maxSeed), output_path: outputPath } = input;
	const isEdit = photos.length > 0;
	const catalog = await fetchImageCatalog(routes, { findApiKey, fetch, signal });
	const imageModel = getImageModel(catalog, routes, { model: input.model, providerId, isEdit });
	if (isEdit && !isOwnerRequest) assertAgentsCanSendPhotos(imageModel.provider);
	const size = input.size ?? (isEdit ? calculateEditedSize(await getPhotoSize(photos[0]), imageModel.drawingLimits) : routes.imageSettings.defaultSize);
	const chosenPath = await (outputPath === undefined ? prepareDefaultPath({ folder: getImagesDir(homeDir), text: prompt, fallbackName: "image", extension: ".png", at: new Date(getNowMs()), signal }) : prepareChosenPath(outputPath, imageExtensions, { signal }));
	const format = getImageFormatFromPath(chosenPath);
	const requestedDrawnSize = calculateDrawnSize(size, imageModel.drawingLimits);
	const requestedSteps = input.steps ?? findPinnedImageModel(routes.imageSettings, toModelRef(imageModel))?.steps;
	const { provider, model } = imageModel;
	const image = await requestImage(provider, {
		apiKey: findApiKey(provider),
		fields: { model, prompt, n: 1, seed, size: requestedDrawnSize, steps: requestedSteps, output_format: format, response_format: "b64_json" },
		photos,
		signal,
		getNowMs,
	});
	const { bytes, size: savedSize, drawnSize, note } = await fitOrKeepImage(image, { format, size, requestedDrawnSize });
	const { seconds, steps = requestedSteps } = image;
	const path = await saveNewFile(chosenPath, bytes, { signal, isOutside: outputPath !== undefined });
	if (dirname(path) === getImagesDir(homeDir)) {
		const photoPaths = isEdit ? photos.map((photo) => photo.path) : undefined;
		await recordImageDetails(path, { prompt, providerId: provider.id, model, size: savedSize, drawnSize, seed, steps, seconds, photoPaths });
	}
	return { path, seed, model, provider: provider.name, size: savedSize, drawnSize, steps, seconds, note };
}

/** Makes a new image from the files in `image_paths`. */
export async function editImage({ image_paths: imagePaths, ...input }, options) {
	assertPhotoPathsAreValid(imagePaths);
	return generateImage(input, { ...options, photos: await readPhotos(imagePaths, { signal: options.signal }) });
}
