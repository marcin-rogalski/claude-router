import assert from "node:assert/strict";
import { test } from "node:test";
import { createTranslator } from "./runtime/i18n/translator.mjs";
import { createImagesStore } from "./src/images-store.ts";

const { translate } = createTranslator("en");
const oldImage = { phase: "finished", prompt: "old", image: { path: "/images/old.png", seed: 1, seconds: 30 } };
const otherPanelsImage = { phase: "running", elapsedMs: 9000, prompt: "from another panel" };

function createStore(changes) {
	const cancelledPrompts = [];
	const admin = {
		getImageJob: async () => oldImage,
		startImageJob: async (request) => ({ phase: "running", elapsedMs: 0, ...request }),
		cancelImageJob: async () => {
			const { prompt } = await admin.getImageJob();
			cancelledPrompts.push(prompt);
			return { phase: "cancelled", prompt };
		},
		findImagePreview: async () => ({ previewUrl: "data:," }),
		...changes,
	};
	return { store: createImagesStore(admin, translate), cancelledPrompts };
}

const refuseStart = (message) => async () => {
	throw new Error(message);
};

test("a cancel pressed during a start that is refused leaves another panel's image alone", async () => {
	const { store, cancelledPrompts } = createStore({ getImageJob: async () => otherPanelsImage, startImageJob: refuseStart("busy") });
	await Promise.all([store.start({ prompt: "mine" }), store.cancel()]);
	assert.deepEqual(cancelledPrompts, []);
	const { job, isCancelling } = store.getState();
	assert.deepEqual([job.phase, job.prompt, isCancelling], ["running", "from another panel", false]);
});

test("another panel's image that is shown can still be cancelled on purpose", async () => {
	const { store, cancelledPrompts } = createStore({ getImageJob: async () => otherPanelsImage, startImageJob: refuseStart("busy") });
	await store.start({ prompt: "mine" });
	await store.cancel();
	assert.deepEqual(cancelledPrompts, ["from another panel"]);
	assert.equal(store.getState().job.phase, "cancelled");
});

test("a cancel pressed during a start that is accepted cancels that image", async () => {
	let job = oldImage;
	const { store, cancelledPrompts } = createStore({
		getImageJob: async () => job,
		startImageJob: async (request) => (job = { phase: "running", elapsedMs: 0, ...request }),
	});
	await Promise.all([store.start({ prompt: "mine" }), store.cancel()]);
	assert.deepEqual(cancelledPrompts, ["mine"]);
});

test("a start that fails keeps the picture being looked at, and its error outlives the next refresh", async () => {
	const { store } = createStore({ startImageJob: refuseStart("the router does not answer") });
	await store.refresh();
	await store.select("/images/picked.png");
	await store.start({ prompt: "new" });
	for (const moment of ["after the failed start", "after the next refresh"]) {
		const { selectedPath, startError, job } = store.getState();
		assert.deepEqual([selectedPath, startError, job.phase], ["/images/picked.png", "the router does not answer", "finished"], moment);
		await store.refresh();
	}
	store.clearStartError();
	assert.equal(store.getState().startError, null);
});

test("the picture being looked at goes away once the router accepts the next image", async () => {
	const { store } = createStore({});
	await store.refresh();
	assert.equal(store.getState().selectedPath, "/images/old.png");
	await store.start({ prompt: "new" });
	assert.equal(store.getState().selectedPath, null);
});

test("a picture moved to the Trash is no longer shown, and another one stays", async () => {
	const { store } = createStore({});
	await store.refresh();
	store.forget(["/images/other.png"]);
	assert.equal(store.getState().selectedPath, "/images/old.png");
	store.forget(["/images/old.png"]);
	assert.equal(store.getState().selectedPath, null);
});
