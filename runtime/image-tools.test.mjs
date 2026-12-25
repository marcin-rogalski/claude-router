import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import fsPromises from "node:fs/promises";
import http from "node:http";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, beforeEach, test } from "node:test";
import { getImageSize } from "./image-files.mjs";
import { listImageDetails } from "./image-details.mjs";
import { en } from "./i18n/en.mjs";
import { createImageTools } from "./image-tools.mjs";
import { createMediaQueue } from "./media-queue.mjs";
import { createDefaultStudioSettings } from "./studio-settings.mjs";
import { findFreePort, startTestRouter } from "./router-harness.mjs";

const anthropicCredential = "sk-ant-oat01-must-not-leave";
const omlxApiKey = "omlx-test-key";
const imageBytes = readFileSync(new URL("../assets/icon.png", import.meta.url));
const chatModel = { id: "chat", model_type: "vlm" };
const createImageModel = (id, tasks = ["generation"]) => ({ id, model_type: "image", engine_type: "image", tasks });

const provider = { requests: [], closedCount: 0 };
let router;
let outputDir;

function answerImageRequest(response) {
	if (provider.waiting) {
		provider.waiting.push(() => sendImage(response));
		return;
	}
	if (provider.isSilent) {
		response.on("close", () => (provider.closedCount += 1));
		return;
	}
	sendImage(response);
}

function sendImage(response) {
	const { status = 200, body = { data: [{ b64_json: imageBytes.toString("base64"), size: "512x512", steps: 12 }] } } = provider.imageAnswer ?? {};
	response.writeHead(status, { "content-type": "application/json" });
	response.end(JSON.stringify(body));
}

async function readRequestBody({ headers }, bytes) {
	if (bytes.length === 0) return undefined;
	if (!headers["content-type"].startsWith("multipart/form-data")) return JSON.parse(bytes.toString("utf8"));
	const form = await new Response(bytes, { headers: { "content-type": headers["content-type"] } }).formData();
	const images = await Promise.all(form.getAll("image").map(async (file) => ({ name: file.name, type: file.type, bytes: Buffer.from(await file.arrayBuffer()) })));
	form.delete("image");
	return { ...Object.fromEntries(form), images };
}

const createRoutes = (changes) => ({
	providers: [{ id: "omlx", name: "oMLX", kind: "omlx", baseUrl: `http://127.0.0.1:${provider.port}` }],
	defaultProviderId: "omlx",
	providerIdsByModel: {},
	...changes,
});

before(async () => {
	provider.server = http.createServer((request, response) => {
		const chunks = [];
		request.on("data", (chunk) => chunks.push(chunk));
		request.on("end", async () => {
			const bytes = Buffer.concat(chunks);
			provider.requests.push({ path: request.url, headers: request.headers, bytes, body: await readRequestBody(request, bytes) });
			if (request.url === "/v1/images/generations" || request.url === "/v1/images/edits") return answerImageRequest(response);
			response.writeHead(200, { "content-type": "application/json" });
			return response.end(JSON.stringify({ data: provider.models }));
		});
	});
	await new Promise((resolve) => provider.server.listen(0, "127.0.0.1", resolve));
	provider.port = provider.server.address().port;
	router = await startTestRouter({ omlxApiKey, routes: createRoutes() });
});

beforeEach(() => {
	Object.assign(provider, { models: [chatModel, createImageModel("painter")], imageAnswer: undefined, isSilent: false, waiting: undefined });
	provider.requests.length = 0;
	router.saveRoutes(createRoutes());
	outputDir = mkdtempSync(join(tmpdir(), "image-tools-"));
});

after(() => {
	router?.stop();
	provider.server?.close();
});

const postMessage = (message, options = {}) =>
	fetch(`http://127.0.0.1:${router.port}/mcp`, {
		method: "POST",
		headers: { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: `Bearer ${anthropicCredential}`, "x-api-key": anthropicCredential },
		body: JSON.stringify({ jsonrpc: "2.0", ...message }),
		...options,
	});

async function callTool(name, input = {}) {
	const text = await (await postMessage({ id: 1, method: "tools/call", params: { name, arguments: input } })).text();
	return JSON.parse(text.split("\n").find((line) => line.startsWith("data: ")).slice(6)).result;
}

async function getToolError(name, input) {
	const result = await callTool(name, input);
	assert.equal(result.isError, true);
	return result.content[0].text;
}

const countImageRequests = () => provider.requests.filter((request) => request.path === "/v1/images/generations").length;

async function waitFor(check) {
	for (let attempt = 0; attempt < 200 && !check(); attempt += 1) await new Promise((resolve) => setTimeout(resolve, 10));
	assert.ok(check());
}

const getLastImageRequest = () => provider.requests.findLast((request) => request.path === "/v1/images/generations");

test("the handshake names the server and lists its tools", async () => {
	const response = await postMessage({ id: 0, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1" } } });
	assert.ok(response.headers.get("mcp-session-id"));
	const { result } = await response.json();
	assert.deepEqual([result.protocolVersion, result.serverInfo.name, result.capabilities], ["2025-06-18", "claude-router", { tools: {} }]);
	assert.equal((await postMessage({ method: "notifications/initialized" })).status, 202);
	const { tools } = (await (await postMessage({ id: 1, method: "tools/list" })).json()).result;
	assert.deepEqual(tools.map((tool) => tool.name), ["generate_image", "edit_image", "list_image_models", "generate_speech", "transcribe_audio", "generate_vector", "list_media_models"]);
	for (const { description } of tools.slice(0, 2).map((tool) => tool.inputSchema.properties.prompt)) {
		assert.match(description, /in English/);
		assert.match(description, /text .*visible in the image .*original language/i);
	}
});

test("an image is saved at the given path and comes back with its details and a preview", async () => {
	const outputPath = join(outputDir, "new", "fox.png");
	const { content, isError } = await callTool("generate_image", { prompt: "a fox", output_path: outputPath, seed: 7, size: "512x512", steps: 4 });
	assert.equal(isError, undefined);
	const image = JSON.parse(content[0].text);
	assert.deepEqual([image.path, image.seed, image.model, image.provider, typeof image.seconds], [outputPath, 7, "painter", "oMLX", "number"]);
	assert.ok(readFileSync(outputPath).equals(imageBytes));
	const { body } = getLastImageRequest();
	assert.deepEqual([body.model, body.seed, body.size, body.steps, body.output_format, body.n], ["painter", 7, "512x512", 4, "png", 1]);
	if (process.platform === "darwin") {
		const preview = Buffer.from(content[1].data, "base64");
		assert.deepEqual([content[1].mimeType, preview.subarray(0, 3).toString("hex")], ["image/jpeg", "ffd8ff"]);
		assert.ok(preview.length < 100_000);
	} else assert.match(content[1].text, /preview could not be made/);
});

test("without a path the image goes to the pictures folder, with a seed the agent can reuse", async () => {
	const image = JSON.parse((await callTool("generate_image", { prompt: "Żółty kot, 2 koty!" })).content[0].text);
	assert.match(image.path, /Pictures\/claude-router\/\d{4}-\d{2}-\d{2}-\d{6}-zolty-kot-2-koty\.png$/);
	assert.ok(image.path.startsWith(router.homeDir));
	assert.equal(getLastImageRequest().body.seed, image.seed);
	assert.equal(getLastImageRequest().body.size, "1920x1088", "Full HD, on the grid the model draws on");
	if (process.platform !== "darwin") return;
	assert.equal(await getImageSize(image.path), "1920x1080");
	const details = (await listImageDetails([image.path])).get(image.path);
	assert.deepEqual([details.prompt, details.providerId, details.model, details.size, details.drawnSize, details.seed], ["Żółty kot, 2 koty!", "omlx", "painter", "1920x1080", "512x512", image.seed]);
});

test("an image larger than the model draws is enlarged to the exact size, and the answer says so", { skip: process.platform !== "darwin" }, async () => {
	for (const [size, extension] of [["3840x2160", "png"], ["700x300", "jpg"]]) {
		const outputPath = join(outputDir, `large.${extension}`);
		const image = JSON.parse((await callTool("generate_image", { prompt: "x", size, output_path: outputPath })).content[0].text);
		assert.deepEqual([image.size, image.drawnSize, await getImageSize(outputPath)], [size, "512x512", size]);
		assert.match(image.note, new RegExp(`drew 512x512.*enlarged to ${size}`));
		assert.equal((await listImageDetails([outputPath])).size, 0, "only images of the library carry their details");
	}
	assert.equal(provider.requests.filter(({ path }) => path === "/v1/images/generations")[0].body.size, "2048x1152");
});

test("the limits a provider reports for its model decide the size asked of it", async () => {
	const image_limits = { min_side: 256, max_side: 4096, max_pixels: 4_435_968, multiple_of: 16 };
	for (const [models, askedSize] of [[[createImageModel("painter")], "2048x1152"], [[{ ...createImageModel("painter"), image_limits }], "2560x1440"]]) {
		provider.models = models;
		await callTool("generate_image", { prompt: "x", size: "2560x1440" });
		assert.equal(getLastImageRequest().body.size, askedSize);
	}
});

test("an image that only loses its edges is not called enlarged", { skip: process.platform !== "darwin" }, async () => {
	const outputPath = join(outputDir, "cut.png");
	const image = JSON.parse((await callTool("generate_image", { prompt: "x", size: "500x400", output_path: outputPath })).content[0].text);
	assert.deepEqual([await getImageSize(outputPath), image.note], ["500x400", undefined]);
});

test("a file that cannot be fitted keeps the drawn image and says so", async () => {
	const outputPath = join(outputDir, "fox.webp");
	const image = JSON.parse((await callTool("generate_image", { prompt: "x", size: "640x480", output_path: outputPath })).content[0].text);
	assert.ok(readFileSync(outputPath).equals(imageBytes));
	assert.equal(image.size, "512x512");
	assert.match(image.note, /has the size the model drew, not 640x480/);
});

test("an existing file, a relative path, an unknown extension and an unknown input are refused before the provider is asked for an image", async () => {
	const existingPath = join(outputDir, "kept.png");
	writeFileSync(existingPath, "kept");
	assert.match(await getToolError("generate_image", { prompt: "x", output_path: existingPath }), /already exists/);
	assert.equal(readFileSync(existingPath, "utf8"), "kept");
	assert.match(await getToolError("generate_image", { prompt: "x", output_path: "fox.png" }), /must be absolute/);
	assert.match(await getToolError("generate_image", { prompt: "x", output_path: join(outputDir, "fox.sh") }), /must end in \.png/);
	assert.match(await getToolError("generate_image", { prompt: "x", size: "big" }), /not an image size/);
	assert.match(await getToolError("generate_image", { prompt: "x", path: "/tmp/fox.png" }), /there is no input path; use prompt, output_path/);
	assert.equal(getLastImageRequest(), undefined);
});

test("the provider gets its own key, never the Anthropic credential", async () => {
	await callTool("generate_image", { prompt: "x" });
	assert.equal(provider.requests.length, 2);
	for (const { headers } of provider.requests) {
		assert.equal(headers.authorization, `Bearer ${omlxApiKey}`);
		assert.equal(JSON.stringify(headers).includes(anthropicCredential), false);
	}
});

test("the default model and size serve agents that name none, and each pinned model brings its own steps", async () => {
	provider.models = [createImageModel("painter"), createImageModel("sketcher")];
	assert.match(await getToolError("generate_image", { prompt: "x" }), /several image models and no default: pass model, one of painter, sketcher/);
	const sketcher = { providerId: "omlx", model: "sketcher" };
	const sizes = [{ size: "1024x1024" }, { size: "768x512", name: "Small" }];
	const imageSettings = { pinnedModels: [{ ...sketcher, steps: 9 }, { providerId: "omlx", model: "painter", steps: 3 }], defaultModel: sketcher, sizes, defaultSize: "768x512" };
	router.saveRoutes(createRoutes({ imageSettings }));
	const getAsked = () => [getLastImageRequest().body.model, getLastImageRequest().body.size, getLastImageRequest().body.steps];
	await callTool("generate_image", { prompt: "x" });
	assert.deepEqual(getAsked(), ["sketcher", "768x512", 9]);
	await callTool("generate_image", { prompt: "x", model: "painter" });
	assert.deepEqual(getAsked(), ["painter", "768x512", 3]);
	await callTool("generate_image", { prompt: "x", steps: 5, size: "1024x1024" });
	assert.deepEqual(getAsked(), ["sketcher", "1024x1024", 5]);
	const list = JSON.parse((await callTool("list_image_models")).content[0].text);
	assert.deepEqual(list.models, [
		{ model: "sketcher", provider: "oMLX", isDefault: true, canGenerate: true, canEdit: false, isDefaultForEditing: false, isOnThisComputer: true, canAgentsSendPhotos: true, defaultSteps: 9 },
		{ model: "painter", provider: "oMLX", isDefault: false, canGenerate: true, canEdit: false, isDefaultForEditing: false, isOnThisComputer: true, canAgentsSendPhotos: true, defaultSteps: 3 },
	]);
	assert.deepEqual([list.defaultSize, list.sizes], ["768x512", sizes]);
});

test("each refusal of the provider says what happened and hides its key", async () => {
	const refuse = (status, message) => {
		provider.imageAnswer = { status, body: { error: { message } } };
		return getToolError("generate_image", { prompt: "x" });
	};
	assert.match(await refuse(400, "sides must be 256 to 2048"), /oMLX refused the request: sides must be 256 to 2048/);
	assert.match(await refuse(507, "Waited 300 s to load 'painter'"), /oMLX got no memory for the model after \d+ s: Waited 300 s/);
	assert.match(await refuse(500, `bad key ${omlxApiKey}`), /answered HTTP 500: bad key \*\*\*$/);
	assert.match(await refuse(401, `bad key ${omlxApiKey}`), /refused the API key of this provider \(HTTP 401\)$/);
});

test("no provider, no image model, an unknown model and a provider that is down are told apart", async () => {
	assert.match(await getToolError("generate_image", { prompt: "x", model: "gone" }), /no image model gone; available: painter/);
	provider.models = [chatModel];
	assert.match(await getToolError("generate_image", { prompt: "x" }), /no provider offers an image model \(asked: oMLX\)/);
	router.saveRoutes({ providers: [], providerIdsByModel: {} });
	assert.match(await getToolError("list_image_models"), /no provider is configured/);
	const providers = [{ id: "omlx", name: "oMLX", kind: "omlx", baseUrl: `http://127.0.0.1:${await findFreePort()}` }];
	router.saveRoutes(createRoutes({ providers }));
	assert.match(await getToolError("generate_image", { prompt: "x" }), /oMLX at .* does not answer \(ECONNREFUSED\)/);
});

test("bytes that are not an image are refused, and no file is left", async () => {
	for (const text of ["#!/bin/sh\necho not an image\n", "<svg xmlns='http://www.w3.org/2000/svg'/>", "RIFF____WAVE", "\x89PNG"]) {
		provider.imageAnswer = { body: { data: [{ b64_json: Buffer.from(text, "latin1").toString("base64") }] } };
		assert.match(await getToolError("generate_image", { prompt: "x", output_path: join(outputDir, "x.png") }), /not a PNG, JPEG or WebP image/);
	}
	assert.deepEqual(readdirSync(outputDir), []);
});

test("a number of steps no model needs is refused before any request", async () => {
	assert.match(await getToolError("generate_image", { prompt: "x", steps: 1_000_000_000 }), /whole number from 1 to 150/);
	assert.equal(provider.requests.length, 0);
});

test("images are made one after another, and one that failed does not hold up the next", async () => {
	provider.waiting = [];
	const makeImage = (name) => callTool("generate_image", { prompt: name, output_path: join(outputDir, `${name}.png`), size: "512x512" });
	const calls = ["a", "b", "c"].map(makeImage);
	provider.imageAnswer = { status: 500, body: {} };
	for (let done = 0; done < 3; done += 1) {
		await waitFor(() => provider.waiting.length === done + 1);
		await new Promise((resolve) => setTimeout(resolve, 50));
		assert.equal(countImageRequests(), done + 1, "a second image was asked for while one was being made");
		provider.waiting[done]();
		provider.imageAnswer = undefined;
	}
	const results = await Promise.all(calls);
	assert.equal(results.filter((result) => result.isError).length, 1);
	assert.equal(readdirSync(outputDir).length, 2);
});

test("a wrong input is refused at once, also while another image is being made", async () => {
	provider.waiting = [];
	const call = callTool("generate_image", { prompt: "a", output_path: join(outputDir, "a.png"), size: "512x512" });
	await waitFor(() => provider.waiting.length === 1);
	assert.match(await getToolError("generate_image", { prompt: "" }), /prompt must be/);
	provider.waiting[0]();
	assert.equal((await call).isError, undefined);
});

test("a call that was cancelled while it waited is never sent to the provider", async () => {
	provider.waiting = [];
	const first = callTool("generate_image", { prompt: "a", output_path: join(outputDir, "a.png"), size: "512x512" });
	await waitFor(() => provider.waiting.length === 1);
	const headers = { "content-type": "application/json", "mcp-session-id": "s" };
	const waitingCall = await postMessage({ id: 9, method: "tools/call", params: { name: "generate_image", arguments: { prompt: "b" } } }, { headers });
	await postMessage({ method: "notifications/cancelled", params: { requestId: 9 } }, { headers });
	assert.doesNotMatch(await waitingCall.text(), /"result"/);
	provider.waiting[0]();
	await first;
	assert.equal((await callTool("list_image_models")).isError, undefined);
	assert.equal(countImageRequests(), 1);
});

test("when the client leaves, the request to the provider is closed", async () => {
	provider.isSilent = true;
	const controller = new AbortController();
	const response = await postMessage({ id: 5, method: "tools/call", params: { name: "generate_image", arguments: { prompt: "x" } } }, { signal: controller.signal });
	await waitFor(() => getLastImageRequest() !== undefined);
	assert.equal(provider.closedCount, 0);
	controller.abort();
	await waitFor(() => provider.closedCount === 1);
	// Reading it here keeps it alive until now: a collected response closes its connection early.
	assert.equal(response.status, 200);
});

const getLastEditRequest = () => provider.requests.findLast((request) => request.path === "/v1/images/edits");
const jpegBytes = Buffer.from("ffd8ffe000104a464946", "hex");

const toOmlxRef = (model) => ({ providerId: "omlx", model });

/** Settings of an owner who pinned these models, the first as the default. */
const createPinnedSettings = (...pinnedModels) => ({ pinnedModels, defaultModel: pinnedModels[0], sizes: [{ size: "512x512" }], defaultSize: "512x512" });

function savePhoto(name, bytes = imageBytes) {
	const path = join(outputDir, name);
	writeFileSync(path, bytes);
	return path;
}

test("an edit sends the images and the text, saves a new file and leaves the first ones as they were", async () => {
	provider.models = [createImageModel("painter", ["generation", "edit"])];
	router.saveRoutes(createRoutes({ imageSettings: createPinnedSettings(toOmlxRef("painter")) }));
	const photoPaths = [savePhoto("Jan Kowalski.png"), savePhoto("second.jpg", jpegBytes)];
	const outputPath = join(outputDir, "winter.png");
	const { content, isError } = await callTool("edit_image", { prompt: "Zima, „śnieg”", image_paths: photoPaths, output_path: outputPath, size: "512x512", seed: 7, steps: 4 });
	assert.equal(isError, undefined, content[0].text);
	const { headers, body } = getLastEditRequest();
	const { images, ...fields } = body;
	assert.deepEqual(fields, { model: "painter", prompt: "Zima, „śnieg”", n: "1", seed: "7", size: "512x512", steps: "4", output_format: "png", response_format: "b64_json" });
	assert.deepEqual(images, [{ name: "image-1.png", type: "image/png", bytes: imageBytes }, { name: "image-2.jpeg", type: "image/jpeg", bytes: jpegBytes }]);
	assert.equal(headers.authorization, `Bearer ${omlxApiKey}`);
	assert.equal(JSON.stringify(headers).includes(anthropicCredential), false);
	assert.deepEqual(photoPaths.map((path) => readFileSync(path)), [imageBytes, jpegBytes]);
	assert.ok(readFileSync(outputPath).equals(imageBytes));
	assert.deepEqual([JSON.parse(content[0].text).path, JSON.parse(content[0].text).seed], [outputPath, 7]);
});

test("without a size an edit has the size of the first image, fitted to the limits of the model, and its details name the images", { skip: process.platform !== "darwin" }, async () => {
	const photoPath = savePhoto("fox.png");
	const createEditor = (max_side) => [{ ...createImageModel("painter", ["edit"]), image_limits: { min_side: 64, max_side, max_pixels: max_side ** 2, multiple_of: 16 } }];
	router.saveRoutes(createRoutes({ imageSettings: createPinnedSettings(toOmlxRef("painter")) }));
	for (const [maxSidePx, askedSize] of [[1024, "512x512"], [256, "256x256"]]) {
		provider.models = createEditor(maxSidePx);
		const image = JSON.parse((await callTool("edit_image", { prompt: "x", image_paths: [photoPath] })).content[0].text);
		assert.deepEqual([getLastEditRequest().body.size, image.size], [askedSize, askedSize]);
		assert.deepEqual((await listImageDetails([image.path])).get(image.path).photoPaths, [photoPath]);
	}
});

test("a file that is not an image never leaves this Mac, whatever its name and whatever link leads to it", async () => {
	provider.models = [createImageModel("painter", ["edit"])];
	router.saveRoutes(createRoutes({ imageSettings: createPinnedSettings(toOmlxRef("painter")) }));
	const secretPath = savePhoto("secret.txt", "api_key=1234");
	const linkPath = join(outputDir, "link.png");
	symlinkSync(secretPath, linkPath);
	const pipePath = join(outputDir, "pipe.png");
	execFileSync("mkfifo", [pipePath]);
	const cases = [
		[[savePhoto("renamed.png", "api_key=1234")], /renamed\.png is not a PNG, JPEG or WebP image/],
		[[savePhoto("good.png"), secretPath], /secret\.txt is not a PNG/],
		[[linkPath], /link\.png is not a PNG/],
		[[outputDir], /is not a file/],
		[[pipePath], /is not a file/],
		[[join(outputDir, "gone.png")], /there is no file/],
		[["fox.png"], /absolute paths/],
		[[], /list of 1 to 16 absolute paths/],
		["/tmp/fox.png", /list of 1 to 16 absolute paths/],
		[Array(17).fill(savePhoto("many.png")), /at most 16 images/],
		[[savePhoto("huge.png", Buffer.concat([imageBytes, Buffer.alloc(25 * 1024 ** 2)]))], /huge\.png is over 25 MB/],
		[Array(5).fill(savePhoto("large.png", Buffer.concat([imageBytes, Buffer.alloc(24 * 1024 ** 2)]))), /together are over 100 MB/],
	];
	for (const [imagePaths, message] of cases) assert.match(await getToolError("edit_image", { prompt: "x", image_paths: imagePaths, size: "512x512" }), message);
	assert.equal(provider.requests.length, 0);
	const goodLinkPath = join(outputDir, "good-link.png");
	symlinkSync(join(outputDir, "good.png"), goodLinkPath);
	assert.equal((await callTool("edit_image", { prompt: "x", image_paths: [goodLinkPath], size: "512x512" })).isError, undefined);
});

test("only a model that says it edits gets an image, and the default gives way to a pinned one that can", async () => {
	const image_paths = [savePhoto("fox.png")];
	const edit = (input) => callTool("edit_image", { prompt: "x", image_paths, size: "512x512", ...input });
	const toRef = (model) => ({ providerId: "omlx", model });
	provider.models = [createImageModel("painter"), { id: "silent", model_type: "image" }];
	assert.match(await getToolError("edit_image", { prompt: "x", image_paths }), /no image model can edit/);
	provider.models = [createImageModel("painter"), createImageModel("editor", ["edit"]), createImageModel("both", ["generation", "edit"])];
	assert.match(await getToolError("edit_image", { prompt: "x", image_paths }), /no pinned image model can edit an image: pass model, one of editor, both$/);
	assert.match(await getToolError("edit_image", { prompt: "x", image_paths, model: "painter" }), /painter cannot edit an image; these can: editor, both/);
	assert.match(await getToolError("generate_image", { prompt: "x", model: "editor" }), /editor can only edit an image; these can make one: painter, both/);
	const pinnedModels = [toRef("painter"), toRef("both"), toRef("editor")];
	const sizes = [{ size: "512x512" }];
	const defaultSize = "512x512";
	router.saveRoutes(createRoutes({ imageSettings: { pinnedModels, defaultModel: toRef("painter"), sizes, defaultSize } }));
	await edit();
	assert.equal(getLastEditRequest().body.model, "both");
	await edit({ model: "editor" });
	assert.equal(getLastEditRequest().body.model, "editor");
	router.saveRoutes(createRoutes({ imageSettings: { pinnedModels, defaultModel: toRef("editor"), sizes, defaultSize } }));
	await callTool("generate_image", { prompt: "x" });
	assert.equal(getLastImageRequest().body.model, "painter");
	const { models } = JSON.parse((await callTool("list_image_models")).content[0].text);
	const listNames = (property) => models.filter((model) => model[property]).map(({ model }) => model).sort();
	assert.deepEqual(["canGenerate", "canEdit", "isDefault", "isDefaultForEditing"].map(listNames), [["both", "painter"], ["both", "editor"], ["painter"], ["editor"]]);
});

test("an edit waits in the same queue as a new image", async () => {
	provider.models = [createImageModel("painter", ["generation", "edit"])];
	router.saveRoutes(createRoutes({ imageSettings: createPinnedSettings(toOmlxRef("painter")) }));
	provider.waiting = [];
	const photoPath = savePhoto("fox.png");
	const generating = callTool("generate_image", { prompt: "a", output_path: join(outputDir, "a.png"), size: "512x512" });
	await waitFor(() => provider.waiting.length === 1);
	const editing = callTool("edit_image", { prompt: "b", image_paths: [photoPath], output_path: join(outputDir, "b.png"), size: "512x512" });
	await new Promise((resolve) => setTimeout(resolve, 100));
	assert.equal(getLastEditRequest(), undefined);
	provider.waiting[0]();
	await generating;
	await waitFor(() => provider.waiting.length === 2);
	provider.waiting[1]();
	assert.equal((await editing).isError, undefined);
});

// Not a loopback name, so it counts as another computer, yet the system connects it to this one.
const createRemoteRoutes = (changes) => {
	const baseUrl = `http://0.0.0.0:${provider.port}`;
	const imageSettings = createPinnedSettings({ providerId: "studio", model: "painter" });
	return createRoutes({ providers: [{ id: "studio", name: "Studio", kind: "ollama", baseUrl, ...changes }], defaultProviderId: "studio", imageSettings });
};

test("an agent sends no photo to another computer until the owner allows it for that provider", async () => {
	provider.models = [createImageModel("painter", ["generation", "edit"])];
	router.saveRoutes(createRoutes({ imageSettings: createPinnedSettings(toOmlxRef("painter")) }));
	const input = { prompt: "x", image_paths: [savePhoto("fox.png")], size: "512x512" };
	const readCanSend = async () => JSON.parse((await callTool("list_image_models")).content[0].text).models[0].canAgentsSendPhotos;
	const address = `http://0.0.0.0:${provider.port}`;
	for (const changes of [{}, { photoConsentBaseUrl: "http://192.0.2.10:11434" }, { photoConsentBaseUrl: true }]) {
		router.saveRoutes(createRemoteRoutes(changes));
		const message = await getToolError("edit_image", input);
		assert.ok(message.includes(`Studio at ${address} is not on this computer`), message);
		for (const label of ["panel.tab.providers", "dialog.agentPhotos", "dialog.agentPhotosAllowed"]) assert.ok(message.includes(`"${en[label]}"`), message);
		assert.equal(await readCanSend(), false);
	}
	assert.equal(getLastEditRequest(), undefined);
	assert.equal((await callTool("generate_image", { prompt: "x", size: "512x512" })).isError, undefined, "a description alone needs no consent");
	router.saveRoutes(createRemoteRoutes({ photoConsentBaseUrl: address }));
	assert.equal(await readCanSend(), true);
	assert.equal((await callTool("edit_image", input)).isError, undefined);
	assert.equal(getLastEditRequest().body.images.length, 1);
});

test("a photo never goes to another provider in place of a pinned model that is not available", async () => {
	const photoPath = savePhoto("fox.png");
	const input = { prompt: "x", image_paths: [photoPath] };
	const drawer = toOmlxRef("drawer");
	const localEditor = { providerId: "down", model: "local-editor" };
	const otherEditor = toOmlxRef("other-editor");
	const down = { id: "down", name: "Down", kind: "ollama", baseUrl: `http://127.0.0.1:${await findFreePort()}` };
	provider.models = [createImageModel("drawer"), createImageModel("other-editor", ["edit"])];
	for (const pinnedModels of [[drawer, localEditor, otherEditor], [drawer, localEditor], [localEditor, otherEditor], [toOmlxRef("deleted"), otherEditor]]) {
		const routes = createRoutes({ imageSettings: createPinnedSettings(...pinnedModels) });
		router.saveRoutes({ ...routes, providers: [...routes.providers, down] });
		assert.match(await getToolError("edit_image", input), /the pinned image model (local-editor|deleted) is not available.*pass model, one of other-editor/);
		const { models } = JSON.parse((await callTool("list_image_models")).content[0].text);
		assert.deepEqual(models.filter(({ isDefaultForEditing }) => isDefaultForEditing), []);
	}
	router.saveRoutes(createRoutes({ imageSettings: createPinnedSettings(drawer) }));
	assert.match(await getToolError("edit_image", input), /no pinned image model can edit an image: pass model, one of other-editor/);
	router.saveRoutes(createRoutes());
	assert.match(await getToolError("edit_image", input), /no pinned image model can edit an image/);
	assert.equal(getLastEditRequest(), undefined);
	assert.equal((await callTool("edit_image", { ...input, model: "other-editor", size: "512x512" })).isError, undefined);
});

test("a photo that never opens holds up neither a cancelled edit nor the image after it", async (context) => {
	provider.models = [createImageModel("painter", ["generation", "edit"])];
	const routes = { ...createRoutes({ imageSettings: createPinnedSettings(toOmlxRef("painter")) }), studioSettings: createDefaultStudioSettings() };
	const tools = createImageTools({ homeDir: outputDir, queue: createMediaQueue(), createOptions: () => ({ routes, homeDir: outputDir, findApiKey: () => undefined, fetch }) });
	const call = (name, input, signal) => tools.find(({ definition }) => definition.name === name).call(input, { signal });
	const { open } = fsPromises;
	const photoPath = savePhoto("slow.png");
	let openCount = 0;
	// The first look at the file, before the queue, still works.
	context.mock.method(fsPromises, "open", (...args) => (args[0] === photoPath && (openCount += 1) > 1 ? new Promise(() => {}) : open(...args)));
	syncBuiltinESMExports();
	try {
		const controller = new AbortController();
		const editing = call("edit_image", { prompt: "x", image_paths: [photoPath] }, controller.signal);
		editing.catch(() => {});
		await waitFor(() => openCount === 2);
		const generating = call("generate_image", { prompt: "x", output_path: join(outputDir, "next.png") }, new AbortController().signal);
		controller.abort(new Error("cancelled"));
		await assert.rejects(editing, /cancelled/);
		const answer = await Promise.race([generating, new Promise((resolve) => setTimeout(resolve, 5000, "still waiting"))]);
		assert.notEqual(answer, "still waiting");
	} finally {
		context.mock.restoreAll();
		syncBuiltinESMExports();
	}
});

test("the provider gets the description of an edit exactly as it was written", async () => {
	provider.models = [createImageModel("painter", ["edit"])];
	const prompt = 'first line\nsecond\r\nthird "quoted"\r\n--boundary\r\nContent-Disposition: form-data; name="model"\r\n\r\nother';
	assert.equal((await callTool("edit_image", { prompt, model: "painter", image_paths: [savePhoto("fox.png")], size: "512x512" })).isError, undefined);
	const { bytes, body } = getLastEditRequest();
	assert.ok(bytes.includes(`name="prompt"\r\n\r\n${prompt}\r\n--`));
	assert.equal(body.model, "painter");
});

test("the reason of a provider that refuses a large photo before it has read it reaches the agent", async (context) => {
	const refusing = http.createServer((request, response) => {
		if (request.method === "GET") return response.end(JSON.stringify({ data: [createImageModel("painter", ["edit"])] }));
		response.writeHead(413, { connection: "close", "content-type": "application/json" });
		response.end('{"detail":"Request body too large"}');
		return request.socket.destroySoon();
	});
	context.after(() => refusing.close());
	await new Promise((resolve) => refusing.listen(0, "127.0.0.1", resolve));
	const routes = createRoutes();
	router.saveRoutes({ ...routes, providers: [{ ...routes.providers[0], baseUrl: `http://127.0.0.1:${refusing.address().port}` }] });
	const photoPath = savePhoto("large.png", Buffer.concat([imageBytes, Buffer.alloc(20 * 1024 ** 2)]));
	for (let attempt = 0; attempt < 10; attempt += 1) {
		assert.match(await getToolError("edit_image", { prompt: "x", model: "painter", image_paths: [photoPath], size: "512x512" }), /HTTP 413: Request body too large/);
	}
});
