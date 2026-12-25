import assert from "node:assert/strict";
import { test } from "node:test";
import { assertMessageIsJson } from "./orca-json.mjs";
import { createOrcaFrameRouterAdmin } from "./src/orca-frame-router-admin.ts";

const painter = { providerId: "omlx", model: "painter" };

async function getSentInput(askRouter) {
	const inputs = [];
	const request = async (_name, input) => {
		assertMessageIsJson(input, "input");
		inputs.push(input);
		return {};
	};
	await askRouter(createOrcaFrameRouterAdmin({ request }));
	assert.equal(inputs.length, 1);
	return inputs[0];
}

const requestsWithoutOptionalFields = {
	"an edit at the photo's size with an empty seed": [(router) => router.startImageJob({ ...painter, prompt: "Winter", size: undefined, seed: undefined, photoPaths: ["/a.png"] }), { ...painter, prompt: "Winter", photoPaths: ["/a.png"] }],
	"an image model that also generates": [(router) => router.pinImageModel({ ...painter, isEditOnly: undefined }), painter],
	"an image model without steps": [(router) => router.setImageModelSteps(painter, undefined), painter],
	"a size without a name": [(router) => router.addImageSize({ size: "640x640", name: undefined }), { size: "640x640" }],
	"a changed size without a name": [(router) => router.updateImageSize("640x640", { size: "800x800", name: undefined }), { previousSize: "640x640", size: "800x800" }],
	"a new provider without a key": [(router) => router.addProvider({ name: "Local", baseUrl: "http://127.0.0.1:1", apiKey: undefined }), { name: "Local", baseUrl: "http://127.0.0.1:1" }],
	"a changed provider that keeps its key": [(router) => router.updateProvider({ id: "local", name: "Local", apiKey: undefined }), { id: "local", name: "Local" }],
	"no Haiku route": [(router) => router.setHaikuRoute(undefined), {}],
	"the first page of images": [(router) => router.listImages({ query: "", after: undefined, limit: undefined }), { query: "" }],
	"a page after an image with a gap in its details": [(router) => router.listImages({ query: "", after: { name: "a.png", details: { seed: undefined, prompt: "x" } } }), { query: "", after: { name: "a.png", details: { prompt: "x" } } }],
};

for (const [name, [askRouter, expected]] of Object.entries(requestsWithoutOptionalFields)) {
	test(`Orca accepts the request: ${name}`, async () => {
		const input = await getSentInput(askRouter);
		assert.deepEqual(input, expected);
	});
}

test("null, false, zero and an empty text reach the worker as they are", async () => {
	const input = { providerId: null, model: "", flags: [false, 0, null] };
	assert.deepEqual(await getSentInput((router) => router.setHaikuRoute(input)), input);
});

test("a value that is no JSON is still refused, so the mistake is seen", async () => {
	await assert.rejects(getSentInput((router) => router.setImageModelSteps(painter, Number.NaN)), /input\.steps: Invalid input/);
	await assert.rejects(getSentInput((router) => router.listPhotos([undefined])), /input\.paths\.0: Invalid input/);
});
