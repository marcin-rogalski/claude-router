import { randomInt } from "node:crypto";
import http from "node:http";
import https from "node:https";
import { ImageError } from "./image-error.mjs";
import { getImageFormatFromPath, prepareChosenPath, prepareDefaultPath, saveNewImage } from "./image-files.mjs";
import { fetchImageCatalog, findDefaultImageModel } from "./image-models.mjs";
import { assertImageSizeIsValid, assertImageStepsAreValid } from "./providers.mjs";

// A provider can queue for minutes and then load the model; this only ends a request that will never answer.
const generationTimeoutMs = 15 * 60 * 1000;
const maxSeed = 2 ** 31 - 1;
const maxErrorDetailLength = 500;
const inputNames = ["prompt", "output_path", "size", "steps", "seed", "model"];

function describeFailures(failures) {
	return failures.map(({ provider, reason }) => `${provider.name} at ${provider.baseUrl} does not answer (${reason})`).join("; ");
}

function assertInputIsValid(input) {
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

function getImageModel(catalog, routes, requestedModel) {
	assertCatalogHasImageModels(catalog, routes);
	const { imageModels, failures } = catalog;
	const defaultImageModel = findDefaultImageModel(imageModels, routes.imageDefaults);
	const downNote = failures.length > 0 ? `. ${describeFailures(failures)}` : "";
	const modelNames = imageModels.map(({ model }) => model).join(", ");
	if (requestedModel !== undefined) {
		if (defaultImageModel?.model === requestedModel) return defaultImageModel;
		const requested = imageModels.find(({ model }) => model === requestedModel);
		if (!requested) throw new Error(`there is no image model ${requestedModel}; available: ${modelNames}${downNote}`);
		return requested;
	}
	if (defaultImageModel) return defaultImageModel;
	const chosenModel = routes.imageDefaults?.model;
	const advice = `pass model, one of ${modelNames}${downNote}`;
	if (chosenModel) throw new ImageError("defaultImageModelGone", { model: chosenModel }, `the default image model ${chosenModel} is not available: ${advice}`);
	throw new ImageError("noDefaultImageModel", {}, `there are several image models and no default: ${advice}`);
}

// Node's fetch gives up when response headers take longer than 300 s, and an image can queue that long.
function postJson(url, { apiKey, body, signal }) {
	const bytes = Buffer.from(JSON.stringify(body));
	const headers = { "content-type": "application/json", "content-length": String(bytes.length) };
	if (apiKey) headers.authorization = `Bearer ${apiKey}`;
	return new Promise((resolve, reject) => {
		const request = (url.startsWith("https:") ? https : http).request(url, { method: "POST", headers, signal }, (response) => {
			const chunks = [];
			response.on("data", (chunk) => chunks.push(chunk));
			response.on("error", reject);
			response.on("end", () => resolve({ status: response.statusCode, text: Buffer.concat(chunks).toString("utf8") }));
		});
		request.on("error", reject);
		request.end(bytes);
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
		const reason = error.code ?? error.message;
		throw new ImageError("stoppedAnswering", { provider: name, address: baseUrl, reason }, `${name} at ${baseUrl} stopped answering (${reason})`);
	}
	const seconds = Math.round((getNowMs() - startedAtMs) / 1000);
	if (answer.status !== 200) throw createRefusal(provider, answer, { apiKey, seconds });
	const image = findJson(answer.text)?.data?.[0];
	if (typeof image?.b64_json !== "string" || image.b64_json === "") {
		throw new ImageError("noImageInAnswer", { provider: provider.name }, `${provider.name} answered without an image`);
	}
	return { bytes: Buffer.from(image.b64_json, "base64"), size: image.size, steps: image.steps, seconds };
}

/** Lists every image model, the default first, and the providers that did not answer. */
export async function listImageModels({ routes, findApiKey, fetch }) {
	const catalog = await fetchImageCatalog(routes, { findApiKey, fetch });
	assertCatalogHasImageModels(catalog, routes);
	const defaultImageModel = findDefaultImageModel(catalog.imageModels, routes.imageDefaults);
	const { size, steps } = routes.imageDefaults ?? {};
	const models = catalog.imageModels
		.map((imageModel) => {
			const isDefault = imageModel === defaultImageModel;
			return { model: imageModel.model, provider: imageModel.provider.name, isDefault, ...(isDefault && { defaultSize: size, defaultSteps: steps }) };
		})
		.sort((left, right) => Number(right.isDefault) - Number(left.isDefault));
	return { models, notAnswering: catalog.failures.map(({ provider, reason }) => ({ provider: provider.name, reason })) };
}

/** Makes one image and saves it as a new file. The seed is always known, so the same image can be made again. */
export async function generateImage(input, { routes, homeDir, findApiKey, fetch, signal, getNowMs = Date.now }) {
	assertInputIsValid(input);
	const { prompt, seed = randomInt(maxSeed), output_path: outputPath } = input;
	const catalog = await fetchImageCatalog(routes, { findApiKey, fetch, signal });
	const imageModel = getImageModel(catalog, routes, input.model);
	const defaults = imageModel === findDefaultImageModel(catalog.imageModels, routes.imageDefaults) ? routes.imageDefaults : undefined;
	const path = await (outputPath === undefined ? prepareDefaultPath({ homeDir, prompt, at: new Date(getNowMs()) }) : prepareChosenPath(outputPath));
	const { provider, model } = imageModel;
	const image = await requestImage(provider, {
		apiKey: findApiKey(provider),
		body: {
			model,
			prompt,
			n: 1,
			seed,
			size: input.size ?? defaults?.size ?? "auto",
			steps: input.steps ?? defaults?.steps,
			output_format: getImageFormatFromPath(path),
			response_format: "b64_json",
		},
		signal,
		getNowMs,
	});
	const { bytes, ...details } = image;
	return { path: await saveNewImage(path, bytes), seed, model, provider: provider.name, ...details };
}
