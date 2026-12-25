import { randomInt, randomUUID } from "node:crypto";
import http from "node:http";
import https from "node:https";
import { dirname } from "node:path";
import { Readable } from "node:stream";
import { setImmediate as waitForEvents, setTimeout as waitMs } from "node:timers/promises";
import { readAnswer } from "./bounded-answer.mjs";
import { ImageError } from "./image-error.mjs";
import { saveImageDetails } from "./image-details.mjs";
import { findImageFormat, fitImage, getImageFormatFromPath, getImagesDir, prepareChosenPath, prepareDefaultPath, saveNewImage } from "./image-files.mjs";
import { fetchImageCatalog, findDefaultEditingModel, findDefaultGeneratingModel } from "./image-models.mjs";
import { assertImageStepsAreValid, findPinnedImageModel } from "./image-settings.mjs";
import { assertImageSizeIsValid, calculateDrawnSize, calculateEditedSize, calculateEnlargement, isImageSize } from "./image-size.mjs";
import { assertPhotoPathsAreValid, getPhotoSize, readPhotos } from "./photos.mjs";
import { isLoopbackBaseUrl } from "./provider-address.mjs";
import { hasPhotoConsent } from "./providers.mjs";

// A provider can queue for minutes and then load the model; this only ends a request that will never answer.
const generationTimeoutMs = 15 * 60 * 1000;
// Far above any image a model draws, and below the longest text Node can hold.
const maxAnswerBytes = 256 * 1024 * 1024;
const sentPartBytes = 64 * 1024;
const earlyRefusalWaitMs = 100;
const maxSeed = 2 ** 31 - 1;
const maxErrorDetailLength = 500;
const inputNames = ["prompt", "output_path", "size", "steps", "seed", "model"];

function describeFailures(failures) {
	return failures.map(({ provider, reason }) => `${provider.name} at ${provider.baseUrl} does not answer (${reason})`).join("; ");
}

/** Checks what needs no provider, so a wrong input is refused before any wait. */
export function assertImageInputIsValid(input) {
	const unknownName = Object.keys(input).find((name) => !inputNames.includes(name));
	if (unknownName) throw new Error(`there is no input ${unknownName}; use ${inputNames.join(", ")}`);
	const { prompt, size, steps, seed, model, output_path: outputPath } = input;
	if (typeof prompt !== "string" || prompt.trim() === "") throw new ImageError("emptyPrompt", {}, "prompt must be a text that is not empty");
	if (size !== undefined) assertImageSizeIsValid(size);
	if (steps !== undefined) assertImageStepsAreValid(steps);
	if (seed !== undefined && (!Number.isInteger(seed) || seed < 0 || seed > maxSeed)) {
		throw new ImageError("invalidSeed", { max: maxSeed }, `seed must be a whole number from 0 to ${maxSeed}`);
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
	if (routes.providers.length === 0) throw new ImageError("noProvider", {}, "no provider is configured: add one in the Claude Router panel");
	if (imageModels.length > 0) return;
	const providerNames = routes.providers.map((provider) => provider.name).join(", ");
	if (failures.length === 0) throw new ImageError("noImageModelOffered", { providers: providerNames }, `no provider offers an image model (asked: ${providerNames})`);
	const failureList = failures.map(({ provider, reason }) => `${provider.name} (${provider.baseUrl}, ${reason})`).join("; ");
	throw new ImageError("noImageModelAvailable", { failures: failureList }, `no image model is available: ${describeFailures(failures)}`);
}

function getImageModel(catalog, routes, { model: requestedModel, providerId, isEdit }) {
	assertCatalogHasImageModels(catalog, routes);
	const { failures } = catalog;
	const imageModels = catalog.imageModels.filter(({ canEdit, canGenerate }) => (isEdit ? canEdit : canGenerate));
	const downNote = failures.length > 0 ? `. ${describeFailures(failures)}` : "";
	if (imageModels.length === 0) {
		if (isEdit) throw new ImageError("noEditingModel", {}, `no image model can edit an image${downNote}`);
		throw new ImageError("noGeneratingModel", {}, `the image models can only edit an image${downNote}`);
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
			if (isEdit) throw new ImageError("modelCannotEdit", { model: requestedModel }, `${requestedModel} cannot edit an image; these can: ${modelNames}${downNote}`);
			throw new ImageError("modelCannotGenerate", { model: requestedModel }, `${requestedModel} can only edit an image; these can make one: ${modelNames}${downNote}`);
		}
		if (!requested) throw new ImageError("imageModelGone", { model: requestedModel }, `there is no image model ${requestedModel}; available: ${modelNames}${downNote}`);
		return requested;
	}
	if (defaultImageModel) return defaultImageModel;
	const chosenModel = routes.imageSettings.defaultModel?.model;
	const advice = `pass model, one of ${modelNames}${downNote}`;
	if (missingModel) throw new ImageError("editingModelGone", { model: missingModel.model }, `the pinned image model ${missingModel.model} is not available, so no photo was sent: ${advice}`);
	if (isEdit) throw new ImageError("noPinnedEditingModel", {}, `no pinned image model can edit an image: ${advice}`);
	if (chosenModel) throw new ImageError("defaultImageModelGone", { model: chosenModel }, `the default image model ${chosenModel} is not available: ${advice}`);
	throw new ImageError("noDefaultImageModel", {}, `there are several image models and no default: ${advice}`);
}

const canAgentsSendPhotos = (provider) => isLoopbackBaseUrl(provider.baseUrl) || hasPhotoConsent(provider);

function assertAgentsCanSendPhotos(provider) {
	if (canAgentsSendPhotos(provider)) return;
	const { name, baseUrl } = provider;
	throw new Error(
		`${name} at ${baseUrl} is not on this computer, and the owner has not allowed agents to send photos there, so no photo was sent. Ask the owner to open the "Providers" tab of the Claude Router panel, edit ${name}, and set "Photos from agents" to "Allow" (the panel may show these words in another language). A model that list_image_models marks with canEdit and canAgentsSendPhotos needs no change.`,
	);
}

// A provider can refuse a large body by its headers and close: writing on would fail and lose its answer.
async function* splitRequest(requestBytes) {
	if (requestBytes.length > sentPartBytes) await waitMs(earlyRefusalWaitMs);
	for (let start = 0; start < requestBytes.length; start += sentPartBytes) {
		yield requestBytes.subarray(start, start + sentPartBytes);
		await waitForEvents();
	}
}

// Node's fetch gives up when response headers take longer than 300 s, and an image can queue that long.
function post(url, { apiKey, contentType, requestBytes, signal }) {
	const headers = { "content-type": contentType, "content-length": String(requestBytes.length) };
	if (apiKey) headers.authorization = `Bearer ${apiKey}`;
	return new Promise((resolve, reject) => {
		let hasResponse = false;
		const request = (url.startsWith("https:") ? https : http).request(url, { method: "POST", headers, signal }, (response) => {
			hasResponse = true;
			readAnswer(response, maxAnswerBytes).then((bytes) => {
				resolve({ status: response.statusCode, text: bytes.toString("utf8") });
				if (!request.writableFinished) request.destroy();
			}, reject);
		});
		request.on("error", (error) => {
			if (!hasResponse) reject(error);
		});
		request.flushHeaders();
		Readable.from(splitRequest(requestBytes)).pipe(request);
	});
}

const createJsonBody = (fields) => ({ contentType: "application/json", requestBytes: Buffer.from(JSON.stringify(fields)) });

/**
 * The photos go under neutral names, because a file name can say more than the owner wants to share.
 * `FormData` would turn every line break of the prompt into CRLF.
 */
function createMultipartBody(fields, photos) {
	const boundary = `----claude-router-${randomUUID()}`;
	const parts = Object.entries(fields)
		.filter(([, value]) => value !== undefined)
		.map(([name, value]) => ({ disposition: `name="${name}"`, content: String(value) }));
	photos.forEach(({ bytes }, index) => {
		const format = findImageFormat(bytes);
		parts.push({ disposition: `name="image"; filename="image-${index + 1}.${format}"\r\nContent-Type: image/${format}`, content: bytes });
	});
	const encodedParts = parts.flatMap(({ disposition, content }) => [
		Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; ${disposition}\r\n\r\n`),
		Buffer.from(content),
		Buffer.from("\r\n"),
	]);
	return { contentType: `multipart/form-data; boundary=${boundary}`, requestBytes: Buffer.concat([...encodedParts, Buffer.from(`--${boundary}--\r\n`)]) };
}

function findJson(text) {
	try {
		return JSON.parse(text);
	} catch {
		return undefined;
	}
}

function getErrorDetail(text, apiKey) {
	const body = findJson(text);
	const detail = body?.error?.message ?? body?.detail ?? body?.message ?? body?.error ?? text;
	const detailText = typeof detail === "string" ? detail : JSON.stringify(detail);
	const maskedText = apiKey ? detailText.replaceAll(apiKey, "***") : detailText;
	return maskedText.slice(0, maxErrorDetailLength) || "no details";
}

function createRefusal(provider, { status, text }, { apiKey, seconds }) {
	const { name } = provider;
	const detail = getErrorDetail(text, apiKey);
	if (status === 507) return new ImageError("outOfMemory", { provider: name, seconds, detail }, `${name} got no memory for the image model after ${seconds} s: ${detail}`);
	if (status === 400 || status === 422) return new ImageError("requestRefused", { provider: name, detail }, `${name} refused the request: ${detail}`);
	if (status === 401 || status === 403) return new ImageError("apiKeyRefused", { provider: name, status }, `${name} refused the API key of this provider (HTTP ${status})`);
	return new ImageError("badStatus", { provider: name, status, detail }, `${name} answered HTTP ${status}: ${detail}`);
}

async function requestImage(provider, { apiKey, fields, photos, signal, getNowMs }) {
	const isEdit = photos.length > 0;
	const body = isEdit ? createMultipartBody(fields, photos) : createJsonBody(fields);
	const startedAtMs = getNowMs();
	const timeoutSignal = AbortSignal.timeout(generationTimeoutMs);
	let answer;
	try {
		answer = await post(`${provider.baseUrl.replace(/\/$/, "")}/v1/images/${isEdit ? "edits" : "generations"}`, { apiKey, ...body, signal: AbortSignal.any([signal, timeoutSignal]) });
	} catch (error) {
		if (signal.aborted) throw new Error("the image was cancelled");
		const { name, baseUrl } = provider;
		const minutes = generationTimeoutMs / 60_000;
		if (timeoutSignal.aborted) throw new ImageError("timedOut", { provider: name, minutes }, `${name} did not finish the image in ${minutes} minutes`);
		if (error.code === "ANSWER_TOO_LARGE") {
			const maxMegabytes = maxAnswerBytes / 1024 ** 2;
			throw new ImageError("answerTooLarge", { provider: name, maxMegabytes }, `${name} sent an answer over ${maxMegabytes} MB, so nothing was saved`);
		}
		const reason = error.code ?? error.message;
		throw new ImageError("stoppedAnswering", { provider: name, address: baseUrl, reason }, `${name} at ${baseUrl} stopped answering (${reason})`);
	}
	const seconds = Math.round((getNowMs() - startedAtMs) / 1000);
	if (answer.status !== 200) throw createRefusal(provider, answer, { apiKey, seconds });
	const image = findJson(answer.text)?.data?.[0];
	if (typeof image?.b64_json !== "string" || image.b64_json === "") {
		throw new ImageError("noImageInAnswer", { provider: provider.name }, `${provider.name} answered without an image`);
	}
	const bytes = Buffer.from(image.b64_json, "base64");
	if (!findImageFormat(bytes)) {
		throw new ImageError("notAnImage", { provider: provider.name }, `${provider.name} sent something that is not a PNG, JPEG or WebP image, so nothing was saved`);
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

async function recordImageDetails(path, details) {
	try {
		await saveImageDetails(path, details);
	} catch (error) {
		console.error(`cannot save the details of ${path}: ${error.message}`);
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
	const chosenPath = await (outputPath === undefined ? prepareDefaultPath({ homeDir, prompt, at: new Date(getNowMs()) }) : prepareChosenPath(outputPath));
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
	const path = await saveNewImage(chosenPath, bytes);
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
