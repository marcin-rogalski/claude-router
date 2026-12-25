import assert from "node:assert/strict";
import { test } from "node:test";
import { createTranslator } from "./runtime/i18n/translator.mjs";
import { findUsualSeconds } from "./src/image-sizes.ts";
import { createImageLibraryPort, createLibraryStore, filesPerBatch } from "./src/library-store.ts";

const { translate } = createTranslator("en");
const createImages = (count) => Array.from({ length: count }, (_, index) => ({ path: `/images/${index}.png`, name: `${index}.png`, savedAtMs: 1000 - index, details: null }));

function createStore(count, changes = {}) {
	const files = createImages(count);
	const movedPaths = [];
	const admin = {
		files,
		async listImages({ query, after, limit }) {
			const matching = files.filter(({ name }) => name.includes(query));
			const start = after ? matching.findIndex(({ savedAtMs }) => savedAtMs < after.savedAtMs) : 0;
			const following = start === -1 ? [] : matching.slice(start);
			const images = following.slice(0, Math.min(limit, 10));
			return { images, matchCount: matching.length, totalCount: files.length, hasMore: images.length < following.length, timings: [] };
		},
		listImageThumbnails: async (paths) => paths.slice(0, 5).map((path) => ({ path, thumbnailUrl: `data:${path}` })),
		async moveImagesToTrash(paths) {
			for (const path of paths) files.splice(files.findIndex((file) => file.path === path), 1);
			return { remainingPaths: [] };
		},
		...changes,
	};
	return { store: createLibraryStore(createImageLibraryPort(admin), translate, { trashIncompleteText: "library.trashIncomplete", onMovedToTrash: (paths) => movedPaths.push(...paths) }), admin, movedPaths };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

test("a batch is filled although one answer holds fewer images, and every image gets its thumbnail", async () => {
	const { store } = createStore(60);
	await store.refresh();
	assert.equal(store.getState().files.length, filesPerBatch);
	await store.loadMore();
	assert.equal(store.getState().files.length, 2 * filesPerBatch);
	assert.equal(new Set(store.getState().files.map(({ path }) => path)).size, 2 * filesPerBatch);
	await settle();
	assert.equal(Object.keys(store.getState().thumbnailUrls).length, 2 * filesPerBatch);
	await store.refresh();
	assert.equal(store.getState().files.length, 2 * filesPerBatch, "a refresh keeps what was already loaded");
});

test("thumbnails that never come do not make the panel ask for ever", async () => {
	let count = 0;
	const { store } = createStore(3, {
		listImageThumbnails: async () => {
			count += 1;
			return [];
		},
	});
	await store.refresh();
	await settle();
	assert.equal(count, 1);
});

test("after a failed thumbnail request the next refresh asks again, and no tile stays empty", async () => {
	let count = 0;
	const { store } = createStore(3, {
		listImageThumbnails: async (paths) => {
			count += 1;
			if (count === 1) throw new Error("the plugin is restarting");
			return paths.map((path) => ({ path, thumbnailUrl: `data:${path}` }));
		},
	});
	await store.refresh();
	await settle();
	assert.deepEqual([count, store.getState().thumbnailUrls], [1, {}]);
	await store.refresh();
	await settle();
	assert.deepEqual(Object.values(store.getState().thumbnailUrls), ["data:/images/0.png", "data:/images/1.png", "data:/images/2.png"]);
});

test("the answer to an older search does not replace the newer one", async () => {
	const answers = {};
	const { store } = createStore(0, { listImages: ({ query }) => new Promise((resolve) => (answers[query] = () => resolve({ images: createImages(1).map((image) => ({ ...image, name: query })), matchCount: 1, totalCount: 1, hasMore: false, timings: [] }))) });
	const older = store.search("fo");
	const newer = store.search("fox");
	answers.fox();
	await newer;
	answers.fo();
	await older;
	assert.deepEqual(store.getState().files.map(({ name }) => name), ["fox"]);
});

test("moving images to the Trash takes them out of the library and ends the selection", async () => {
	const { store, movedPaths } = createStore(3);
	await store.refresh();
	store.startSelecting();
	store.toggleSelected("/images/0.png");
	store.toggleSelected("/images/1.png");
	assert.equal(await store.moveToTrash(store.getState().selectedPaths), true);
	const { files, isSelecting, selectedPaths } = store.getState();
	assert.deepEqual([files.map(({ name }) => name), isSelecting, selectedPaths, movedPaths], [["2.png"], false, [], ["/images/0.png", "/images/1.png"]]);
});

test("a file that stays is counted in the message and stays selected", async () => {
	const { store, movedPaths } = createStore(2, { moveImagesToTrash: async (paths) => ({ remainingPaths: paths.slice(1) }) });
	await store.refresh();
	store.startSelecting();
	for (const path of ["/images/0.png", "/images/1.png"]) store.toggleSelected(path);
	assert.equal(await store.moveToTrash(store.getState().selectedPaths), false);
	assert.deepEqual([store.getState().trashError, store.getState().isSelecting, movedPaths], ["1 image could not be moved to the Trash.", true, ["/images/0.png"]]);
});

test("a large selection goes to the Trash in requests of at most 100 files", async () => {
	const requests = [];
	const { store, movedPaths } = createStore(0, {
		async moveImagesToTrash(paths) {
			requests.push(paths);
			return { remainingPaths: paths.slice(0, 1) };
		},
	});
	const paths = createImages(250).map(({ path }) => path);
	assert.equal(await store.moveToTrash(paths), false);
	assert.deepEqual(requests.map(({ length }) => length), [100, 100, 50]);
	assert.deepEqual(requests.flat(), paths);
	assert.equal(movedPaths.length, 247);
	assert.equal(store.getState().trashError, "3 images could not be moved to the Trash.");
});

test("when a later request to the Trash fails, the files already moved still count as moved", async () => {
	let count = 0;
	const { store, movedPaths } = createStore(0, {
		async moveImagesToTrash() {
			count += 1;
			if (count === 2) throw new Error("no answer");
			return { remainingPaths: [] };
		},
	});
	assert.equal(await store.moveToTrash(createImages(250).map(({ path }) => path)), false);
	assert.deepEqual([count, movedPaths.length], [2, 100]);
	assert.match(store.getState().trashError, /no answer/);
});

test("the usual time is the middle of the last five images of this model, size and steps", () => {
	const request = { providerId: "omlx", model: "painter", size: "1920x1080", steps: 12 };
	const timing = (seconds, changes) => ({ providerId: "omlx", model: "painter", drawnSize: "1920x1088", steps: 12, seconds, ...changes });
	const timings = [timing(90), timing(300), timing(88), timing(5, { steps: 4 }), timing(7, { drawnSize: "1024x1024" }), timing(8, { model: "other" }), timing(89), timing(91), timing(1), timing(1)];
	assert.equal(findUsualSeconds(timings, request), 90);
	assert.equal(findUsualSeconds(timings, { ...request, size: "2560x1440" }), undefined);
	assert.equal(findUsualSeconds([], request), undefined);
});
