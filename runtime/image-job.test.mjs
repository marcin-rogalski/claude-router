import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import http from "node:http";
import { join } from "node:path";
import { after, before, beforeEach, test } from "node:test";
import { dictionariesByLanguage } from "./i18n/translator.mjs";
import { findFreePort, startTestRouter } from "./router-harness.mjs";

const omlxApiKey = "omlx-test-key";
const imageBytes = readFileSync(new URL("../assets/icon.png", import.meta.url));
const finishedAnswer = { status: 200, body: { data: [{ b64_json: imageBytes.toString("base64"), size: "1024x1024", steps: 12 }] } };
const createImageModel = (id, tasks) => ({ id, model_type: "image", tasks });
const photo = { path: "/somewhere/fox.png", base64: imageBytes.toString("base64") };
const provider = { waiting: [], imageRequests: [], closedCount: 0 };
let router;

before(async () => {
	provider.server = http.createServer((request, response) => {
		const chunks = [];
		request.on("data", (chunk) => chunks.push(chunk));
		request.on("end", () => {
			if (request.url === "/v1/images/generations" || request.url === "/v1/images/edits") {
				const bytes = Buffer.concat(chunks);
				provider.imageRequests.push(request.url.endsWith("edits") ? { bytes } : JSON.parse(bytes.toString("utf8")));
				provider.waiting.push(response);
				response.on("close", () => (provider.closedCount += 1));
				return;
			}
			response.writeHead(200, { "content-type": "application/json" });
			response.end(JSON.stringify({ data: provider.models }));
		});
	});
	await new Promise((resolve) => provider.server.listen(0, "127.0.0.1", resolve));
	const baseUrl = `http://127.0.0.1:${provider.server.address().port}`;
	provider.routes = { providers: [{ id: "omlx", name: "oMLX", kind: "omlx", baseUrl }], defaultProviderId: "omlx", providerIdsByModel: {} };
	router = await startTestRouter({ omlxApiKey, routes: provider.routes });
});

beforeEach(async () => {
	await askJob("DELETE");
	Object.assign(provider, { waiting: [], imageRequests: [], closedCount: 0, models: [createImageModel("painter")] });
	router.saveRoutes(provider.routes);
});

after(() => {
	router?.stop();
	provider.server?.close();
});

function askJob(method = "GET", body, headers = {}) {
	return new Promise((resolve, reject) => {
		const request = http.request({ host: "127.0.0.1", port: router.port, path: "/images/job", method, headers }, (response) => {
			const chunks = [];
			response.on("data", (chunk) => chunks.push(chunk));
			response.on("end", () => {
				const text = Buffer.concat(chunks).toString("utf8");
				resolve({ status: response.statusCode, body: text ? JSON.parse(text) : undefined });
			});
		});
		request.on("error", reject);
		request.end(body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body));
	});
}

async function waitFor(find) {
	for (let attempt = 0; attempt < 200; attempt += 1) {
		const found = await find();
		if (found) return found;
		await new Promise((resolve) => setTimeout(resolve, 10));
	}
	throw new Error("the condition never became true");
}

const waitForPhase = (phase) => waitFor(async () => ((await askJob()).body.phase === phase ? (await askJob()).body : undefined));

async function answerImage({ status, body }) {
	const response = await waitFor(() => provider.waiting.shift());
	response.writeHead(status, { "content-type": "application/json" });
	response.end(JSON.stringify(body));
}

test("a started image goes on after the caller has left, and a later caller finds it saved with its seed and time", async () => {
	const started = await askJob("POST", { prompt: "a fox", size: "512x512" });
	assert.equal(started.status, 202);
	assert.equal(started.body.phase, "running");
	assert.ok(started.body.elapsedMs >= 0);
	assert.equal((await askJob()).body.phase, "running");
	await answerImage(finishedAnswer);

	const { image, ...job } = await waitForPhase("finished");
	assert.deepEqual(job, { phase: "finished", prompt: "a fox", size: "512x512" });
	assert.ok(image.path.startsWith(join(router.homeDir, "Pictures", "claude-router")));
	assert.ok(readFileSync(image.path).equals(imageBytes));
	assert.equal(image.seed, provider.imageRequests[0].seed);
	assert.equal(typeof image.seconds, "number");
});

test("a second image is refused while the first one runs, and the first goes on", async () => {
	await askJob("POST", { prompt: "first" });
	const second = await askJob("POST", { prompt: "second" });
	assert.equal(second.status, 409);
	assert.equal((await askJob()).body.prompt, "first");
	await answerImage(finishedAnswer);
	await waitForPhase("finished");
	assert.equal(provider.imageRequests.length, 1);
});

test("a cancel closes the request to the provider, saves nothing and leaves room for the next image", async () => {
	await askJob("POST", { prompt: "cancelled picture" });
	await waitFor(() => provider.waiting.length === 1);
	assert.deepEqual((await askJob("DELETE")).body, { phase: "cancelled", prompt: "cancelled picture" });
	await waitFor(() => provider.closedCount === 1);
	const imagesDir = join(router.homeDir, "Pictures", "claude-router");
	assert.deepEqual((existsSync(imagesDir) ? readdirSync(imagesDir) : []).filter((name) => name.includes("cancelled")), []);
	assert.equal((await askJob("POST", { prompt: "next" })).status, 202);
});

test("a refusal of the provider ends in its own words, without its key", async () => {
	await askJob("POST", { prompt: "too big", size: "4096x4096" });
	await answerImage({ status: 400, body: { error: { message: `size is too large for ${omlxApiKey}` } } });
	const job = await waitForPhase("failed");
	assert.equal(job.error, "oMLX refused the request: size is too large for ***");
	assert.equal(job.prompt, "too big");
});

test("an empty prompt fails with the reason and never reaches the provider", async () => {
	await askJob("POST", { prompt: " " });
	assert.match((await waitForPhase("failed")).error, /prompt must be/);
	assert.equal(provider.imageRequests.length, 0);
});

test("every failure carries a code and the values that a dictionary needs", async () => {
	const refuse = (status, message) => ({ answer: { status, body: { error: { message } } } });
	const downUrl = `http://127.0.0.1:${await findFreePort()}`;
	const downProvider = { ...provider.routes.providers[0], baseUrl: downUrl };
	const twoModels = [createImageModel("painter"), createImageModel("sketcher")];
	const cases = [
		[{ request: { prompt: " " } }, "emptyPrompt", {}],
		[{ request: { prompt: "x", seed: -1 } }, "invalidSeed", { max: 2 ** 31 - 1 }],
		[{ request: { prompt: "x", size: "big" } }, "invalidImageSize", { text: "big", max: 8192 }],
		[{ routes: { providers: [], providerIdsByModel: {} } }, "noProvider", {}],
		[{ models: [] }, "noImageModelOffered", { providers: "oMLX" }],
		[{ routes: { ...provider.routes, providers: [downProvider] } }, "noImageModelAvailable", { failures: `oMLX (${downUrl}, ECONNREFUSED)` }],
		[{ models: twoModels }, "noDefaultImageModel", {}],
		[{ routes: { ...provider.routes, imageDefaults: { providerId: "omlx", model: "gone" } } }, "defaultImageModelGone", { model: "gone" }],
		[{ request: { prompt: "x", providerId: "omlx", model: "gone" } }, "imageModelGone", { model: "gone" }],
		[{ request: { prompt: "x", photos: [photo] } }, "noEditingModel", {}],
		[{ models: [createImageModel("editor", ["edit"])], request: { prompt: "x", photos: [photo] } }, "noPinnedEditingModel", {}],
		[{ models: [createImageModel("editor", ["edit"])], routes: { ...provider.routes, imageDefaults: { providerId: "omlx", model: "gone" } }, request: { prompt: "x", photos: [photo] } }, "editingModelGone", { model: "gone" }],
		[{ models: [createImageModel("editor", ["edit"])] }, "noGeneratingModel", {}],
		[{ models: [createImageModel("painter"), createImageModel("editor", ["edit"])], request: { prompt: "x", photos: [photo], model: "painter" } }, "modelCannotEdit", { model: "painter" }],
		[{ models: [createImageModel("painter"), createImageModel("editor", ["edit"])], request: { prompt: "x", model: "editor" } }, "modelCannotGenerate", { model: "editor" }],
		[refuse(507, "Waited"), "outOfMemory", { provider: "oMLX", seconds: 0, detail: "Waited" }],
		[refuse(422, `no ${omlxApiKey}`), "requestRefused", { provider: "oMLX", detail: "no ***" }],
		[refuse(403, "no"), "apiKeyRefused", { provider: "oMLX", status: 403 }],
		[refuse(500, "broken"), "badStatus", { provider: "oMLX", status: 500, detail: "broken" }],
		[{ isCutOff: true }, "stoppedAnswering", { provider: "oMLX", address: provider.routes.providers[0].baseUrl, reason: "ECONNRESET" }],
		[{ answer: { status: 200, body: { data: [] } } }, "noImageInAnswer", { provider: "oMLX" }],
	];
	for (const [{ request = { prompt: "x" }, routes = provider.routes, models, answer, isCutOff }, code, params] of cases) {
		provider.models = models ?? [createImageModel("painter")];
		router.saveRoutes(routes);
		await askJob("POST", request);
		if (answer) await answerImage(answer);
		if (isCutOff) (await waitFor(() => provider.waiting.shift())).destroy();
		const job = await waitForPhase("failed");
		assert.deepEqual([job.errorCode, job.errorParams], [code, params], job.error);
		assert.ok(job.error.length > 0);
		for (const dictionary of Object.values(dictionariesByLanguage)) {
			const text = dictionary[`imageError.${code}`] ?? dictionary[`providerError.${code}`];
			assert.deepEqual([...text.matchAll(/\{(\w+)\}/g)].map((match) => match[1]).sort(), Object.keys(params).sort(), code);
		}
		await askJob("DELETE");
	}
});

test("the model chosen in the panel makes the image, and the job tells which one it was", async () => {
	provider.models = [createImageModel("painter"), createImageModel("sketcher")];
	router.saveRoutes({ ...provider.routes, imageDefaults: { providerId: "omlx", model: "painter", steps: 4 } });
	await askJob("POST", { prompt: "a fox", size: "512x512", providerId: "omlx", model: "sketcher" });
	await answerImage(finishedAnswer);
	const job = await waitForPhase("finished");
	assert.deepEqual([job.providerId, job.model, job.image.model, provider.imageRequests[0].model, provider.imageRequests[0].steps], ["omlx", "sketcher", "sketcher", "sketcher", undefined]);
});

test("an edit gets the photos themselves, and the job tells only their paths", async () => {
	provider.models = [createImageModel("painter", ["edit"])];
	const started = await askJob("POST", { prompt: "winter", size: "512x512", model: "painter", photos: [photo] });
	assert.deepEqual([started.status, started.body.photoPaths, started.body.photos], [202, [photo.path], undefined]);
	await answerImage(finishedAnswer);
	const job = await waitForPhase("finished");
	assert.deepEqual([job.photoPaths, JSON.stringify(job).includes(photo.base64.slice(0, 40))], [[photo.path], false]);
	assert.ok(provider.imageRequests[0].bytes.includes(imageBytes));
});

test("the panel edits on another computer without the consent that agents need", async () => {
	provider.models = [createImageModel("painter", ["edit"])];
	router.saveRoutes({ ...provider.routes, providers: [{ id: "studio", name: "Studio", kind: "ollama", baseUrl: `http://0.0.0.0:${provider.server.address().port}` }], defaultProviderId: "studio" });
	assert.equal((await askJob("POST", { prompt: "winter", size: "512x512", model: "painter", photos: [photo] })).status, 202);
	await answerImage(finishedAnswer);
	assert.equal((await waitForPhase("finished")).image.provider, "Studio");
});

test("photos that are not images, or not photos at all, are refused before a job starts", async () => {
	provider.models = [createImageModel("painter", ["edit"])];
	const cases = [
		[[{ path: "/etc/hosts", base64: Buffer.from("127.0.0.1").toString("base64") }], /hosts is not a PNG/],
		[[{ path: "/somewhere/fox.png" }], /needs a path and base64/],
		[[null], /needs a path and base64/],
		["/somewhere/fox.png", /not a list/],
		[Array(17).fill(photo), /at most 16/],
	];
	for (const [photos, message] of cases) {
		const { status, body } = await askJob("POST", { prompt: "x", photos });
		assert.equal(status, 400);
		assert.match(body.error, message);
	}
	assert.equal(provider.imageRequests.length, 0);
});

test("the caller cannot choose where the image is saved", async () => {
	await askJob("POST", { prompt: "a fox", output_path: "/tmp/elsewhere.png" });
	await answerImage(finishedAnswer);
	assert.ok((await waitForPhase("finished")).image.path.startsWith(router.homeDir));
});

test("a web page can neither start, read nor cancel an image", async () => {
	for (const headers of [{ host: "evil.example" }, { host: `evil.example:${router.port}` }, { origin: "https://evil.example" }, { origin: "null" }]) {
		for (const method of ["GET", "POST", "DELETE"]) assert.equal((await askJob(method, method === "POST" ? { prompt: "a fox" } : undefined, headers)).status, 403, `${method} ${JSON.stringify(headers)}`);
	}
	assert.notEqual((await askJob()).body.phase, "running");
	assert.equal(provider.imageRequests.length, 0);
});

test("a body that is not an object and an unknown method are refused", async () => {
	assert.equal((await askJob("POST", "{")).status, 400);
	assert.equal((await askJob("POST", "null")).status, 400);
	assert.equal((await askJob("PUT", {})).status, 405);
});
