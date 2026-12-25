import assert from "node:assert/strict";
import { test } from "node:test";
import { generateImage } from "./image-generation.mjs";
import { createDefaultImageSettings } from "./image-settings.mjs";
import { makeMedia } from "./media-generation.mjs";
import { createDefaultStudioSettings } from "./studio-settings.mjs";

const createProvider = (id) => ({ id, name: id, kind: "compatible", baseUrl: `http://127.0.0.1:1/${id}` });
const models = [{ id: "speaker", model_type: "audio_tts" }, { id: "painter", model_type: "image" }, { id: "sketcher", model_type: "image", tasks: ["generation", "edit"] }];
const slowPainter = { providerId: "slow", model: "painter-2" };
const { signal } = new AbortController();

/** `slow` never lists its models in time, and `quick` does. */
function createOptions(t, { providerIds = ["quick", "slow"], defaultModels = {}, imageSettings = {} }) {
	t.mock.method(AbortSignal, "timeout", () => AbortSignal.abort(new DOMException("too late", "TimeoutError")));
	const fetch = async (url, options) => {
		if (url.includes("/slow/")) throw options.signal.reason;
		return Response.json({ data: models });
	};
	const routes = {
		providers: providerIds.map(createProvider),
		defaultProviderId: providerIds[0],
		studioSettings: { ...createDefaultStudioSettings(), defaultModels },
		imageSettings: { ...createDefaultImageSettings(), ...imageSettings },
	};
	return { routes, homeDir: "/nowhere", findApiKey: () => undefined, fetch, signal, isOwnerRequest: true };
}

const isSlow = { code: "providerTooSlow", params: { provider: "slow", seconds: 5 } };

test("a model of a provider that was slow to answer is never called gone", async (t) => {
	const speech = (input, options) => makeMedia("speech", { text: "x", ...input }, createOptions(t, options));
	await assert.rejects(speech({ model: "speaker-2", providerId: "slow" }, {}), isSlow);
	await assert.rejects(speech({ model: "speaker-2" }, {}), isSlow, "an agent names no provider");
	await assert.rejects(speech({}, { defaultModels: { speech: { providerId: "slow", model: "speaker-2" } } }), isSlow);
	await assert.rejects(speech({}, { providerIds: ["slow"] }), isSlow);
	await assert.rejects(speech({ model: "speaker-2", providerId: "quick" }, {}), { code: "mediaModelGone" }, "the provider that has no such model did answer");
});

test("the same holds for images", async (t) => {
	const image = ({ model, ...options }, settings = {}) => generateImage({ prompt: "x", model }, { ...createOptions(t, settings), ...options });
	const photos = [{ path: "/a.png", bytes: Buffer.from("x") }];
	await assert.rejects(image(slowPainter), isSlow);
	await assert.rejects(image({}, { imageSettings: { defaultModel: slowPainter } }), isSlow);
	await assert.rejects(image({ photos }, { imageSettings: { defaultModel: slowPainter } }), isSlow);
	await assert.rejects(image({}, { providerIds: ["slow"] }), isSlow);
	await assert.rejects(image({ model: "painter-2", providerId: "quick" }), { code: "imageModelGone" });
});
