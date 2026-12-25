import { randomInt } from "node:crypto";
import http from "node:http";
import https from "node:https";
import { dirname } from "node:path";
import { readAnswer } from "./bounded-answer.mjs";
import { ImageError } from "./image-error.mjs";
import { saveImageDetails } from "./image-details.mjs";
import { fitImage, getImageFormatFromPath, getImagesDir, isImage, prepareChosenPath, prepareDefaultPath, saveNewImage } from "./image-files.mjs";
import { fetchImageCatalog, findDefaultImageModel } from "./image-models.mjs";
import { assertImageStepsAreValid, findPinnedImageModel } from "./image-settings.mjs";
import { assertImageSizeIsValid, calculateDrawnSize, calculateEnlargement, isImageSize } from "./image-size.mjs";

// A provider can queue for minutes and then load the model; this only ends a request that will never answer.
const generationTimeoutMs = 15 * 60 * 1000;
// Far above any image a model draws, and below the longest text Node can hold.
const maxAnswerBytes = 256 * 1024 * 1024;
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

function assertCatalogHasImageModels({ imageModels, failures }, routes) {
	if (routes.providers.length === 0) throw new ImageError("noProvider", {}, "no provider is configured: add one in the Claude Router panel");
	if (imageModels.length > 0) return;
	const providerNames = routes.providers.map((provider) => provider.name).join(", ");
	if (failures.length === 0) throw new ImageError("noImageModelOffered", { providers: providerNames }, `no provider offers an image model (asked: ${providerNames})`);
	const failureList = failures.map(({ provider, reason }) => `${provider.name} (${provider.baseUrl}, ${reason})`).join("; ");
	throw new ImageError("noImageModelAvailable", { failures: failureList }, `no image model is available: ${describeFailures(failures)}`);
}

function getImageModel(catalog, routes, { model: requestedModel, providerId }) {
	assertCatalogHasImageModels(catalog, routes);
	const { imageModels, failures } = catalog;
	const defaultImageModel = findDefaultImageModel(imageModels, routes.imageSettings);
	const downNote = failures.length > 0 ? `. ${describeFailures(failures)}` : "";
	const modelNames = imageModels.map(({ model }) => model).join(", ");
	if (requestedModel !== undefined) {
		const isRequested = ({ model, provider }) => model === requestedModel && (providerId === undefined || provider.id === providerId);
		if (defaultImageModel && isRequested(defaultImageModel)) return defaultImageModel;
		const requested = imageModels.find(isRequested);
		if (!requested) throw new ImageError("imageModelGone", { model: requestedModel }, `there is no image model ${requestedModel}; available: ${modelNames}${downNote}`);
		return requested;
	}
	if (defaultImageModel) return defaultImageModel;
	const chosenModel = routes.imageSettings.defaultModel?.model;
	const advice = `pass model, one of ${modelNames}${downNote}`;
	if (chosenModel) throw new ImageError("defaultImageModelGone", { model: chosenModel }, `the default image model ${chosenModel} is not available: ${advice}`);
	throw new ImageError("noDefaultImageModel", {}, `there are several image models and no default: ${advice}`);
}

// Node's fetch gives up when response headers take longer than 300 s, and an image can queue that long.
function postJson(url, { apiKey, body, signal }) {
	const requestBytes = Buffer.from(JSON.stringify(body));
	const headers = { "content-type": "application/json", "content-length": String(requestBytes.length) };
	if (apiKey) headers.authorization = `Bearer ${apiKey}`;
	return new Promise((resolve, reject) => {
		const request = (url.startsWith("https:") ? https : http).request(url, { method: "POST", headers, signal }, (response) => {
			readAnswer(response, maxAnswerBytes).then((bytes) => resolve({ status: response.statusCode, text: bytes.toString("utf8") }), reject);
		});
		request.on("error", reject);
		request.end(requestBytes);
	});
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

async function requestImage(provider, { apiKey, body, signal, getNowMs }) {
	const startedAtMs = getNowMs();
	const timeoutSignal = AbortSignal.timeout(generationTimeoutMs);
	let answer;
	try {
		answer = await postJson(`${provider.baseUrl.replace(/\/$/, "")}/v1/images/generations`, { apiKey, body, signal: AbortSignal.any([signal, timeoutSignal]) });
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
	if (!isImage(bytes)) {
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
	const defaultImageModel = findDefaultImageModel(catalog.imageModels, imageSettings);
	const models = catalog.imageModels
		.map((imageModel) => ({
			model: imageModel.model,
			provider: imageModel.provider.name,
			isDefault: imageModel === defaultImageModel,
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
 * same image can be made again. `providerId` tells apart two providers with a model of the same name.
 */
export async function generateImage(input, { routes, homeDir, findApiKey, fetch, providerId, signal, getNowMs = Date.now }) {
	assertImageInputIsValid(input);
	const { prompt, seed = randomInt(maxSeed), output_path: outputPath, size = routes.imageSettings.defaultSize } = input;
	const catalog = await fetchImageCatalog(routes, { findApiKey, fetch, signal });
	const imageModel = getImageModel(catalog, routes, { model: input.model, providerId });
	const chosenPath = await (outputPath === undefined ? prepareDefaultPath({ homeDir, prompt, at: new Date(getNowMs()) }) : prepareChosenPath(outputPath));
	const format = getImageFormatFromPath(chosenPath);
	const requestedDrawnSize = calculateDrawnSize(size, imageModel.drawingLimits);
	const requestedSteps = input.steps ?? findPinnedImageModel(routes.imageSettings, toModelRef(imageModel))?.steps;
	const { provider, model } = imageModel;
	const image = await requestImage(provider, {
		apiKey: findApiKey(provider),
		body: { model, prompt, n: 1, seed, size: requestedDrawnSize, steps: requestedSteps, output_format: format, response_format: "b64_json" },
		signal,
		getNowMs,
	});
	const { bytes, size: savedSize, drawnSize, note } = await fitOrKeepImage(image, { format, size, requestedDrawnSize });
	const { seconds, steps = requestedSteps } = image;
	const path = await saveNewImage(chosenPath, bytes);
	if (dirname(path) === getImagesDir(homeDir)) {
		await recordImageDetails(path, { prompt, providerId: provider.id, model, size: savedSize, drawnSize, seed, steps, seconds });
	}
	return { path, seed, model, provider: provider.name, size: savedSize, drawnSize, steps, seconds, note };
}
