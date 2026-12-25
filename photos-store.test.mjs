import assert from "node:assert/strict";
import { test } from "node:test";
import { createTranslator } from "./runtime/i18n/translator.mjs";
import { createPhotosStore } from "./src/photos-store.ts";

const { translate } = createTranslator("en");
const createPhoto = (path) => ({ path, name: path.slice(1), previewUrl: "data:,", size: { widthPx: 40, heightPx: 30 } });
const createPhotos = (count) => Array.from({ length: count }, (_, index) => createPhoto(`/${index}.png`));

function createStore(changes) {
	let firstCount = 0;
	const admin = { choosePhotos: async () => ({ photos: [createPhoto("/a.png"), createPhoto("/b.png")], problems: [] }), listPhotos: async (paths) => paths.map(createPhoto), ...changes };
	const store = createPhotosStore(admin, translate, { onFirstPhotoAdded: () => (firstCount += 1) });
	return { store, listPaths: () => store.getState().photos.map(({ path }) => path), getFirstCount: () => firstCount };
}

test("the same photo is added once, from the disk and from the library", async () => {
	const { store, listPaths, getFirstCount } = createStore();
	await store.choose();
	await store.choose();
	await store.add("/b.png");
	await store.add("/c.png");
	assert.deepEqual(listPaths(), ["/a.png", "/b.png", "/c.png"]);
	assert.equal(getFirstCount(), 1);
});

test("photos over the limit are left out and the panel says so", async () => {
	const { store, listPaths } = createStore({ choosePhotos: async () => ({ photos: createPhotos(17), problems: [] }) });
	await store.choose();
	assert.equal(listPaths().length, 16);
	assert.match(store.getState().error, /16/);
});

test("the good photos of a choice are added, and the reasons for the others are shown", async () => {
	const { store, listPaths } = createStore({ choosePhotos: async () => ({ photos: [createPhoto("/a.png")], problems: ["/x.png is damaged", "/y.png is gone"] }) });
	await store.choose();
	assert.deepEqual(listPaths(), ["/a.png"]);
	assert.match(store.getState().error, /x\.png is damaged; \/y\.png is gone/);
});

test("a photo that is gone is named, and the others stay", async () => {
	const { store, listPaths, getFirstCount } = createStore({ listPhotos: async () => [createPhoto("/a.png")] });
	await store.replaceAll(["/a.png", "/old/cat.png"]);
	assert.deepEqual(listPaths(), ["/a.png"]);
	assert.match(store.getState().error, /: cat\. /);
	assert.equal(getFirstCount(), 0, "the size of a repeated image stays");
});

test("photos asked for before the whole list was replaced do not come back", async () => {
	const waiting = [];
	const { store, listPaths } = createStore({ listPhotos: (paths) => new Promise((resolve) => waiting.push(() => resolve(paths.map(createPhoto)))) });
	const adding = store.add("/late.png");
	const replacing = store.replaceAll(["/new.png"]);
	waiting[1]();
	await replacing;
	assert.equal(store.getState().isLoading, true);
	waiting[0]();
	await adding;
	assert.deepEqual(listPaths(), ["/new.png"]);
	assert.equal(store.getState().isLoading, false);
});

test("a window that cannot open leaves a reason and the button usable", async () => {
	const { store } = createStore({
		choosePhotos: async () => {
			throw new Error("no window");
		},
	});
	await store.choose();
	const { isChoosing, error } = store.getState();
	assert.equal(isChoosing, false);
	assert.match(error, /no window/);
});

test("photos chosen for a form that was filled again meanwhile are left out, and the panel says so", async () => {
	let finishChoice;
	const { store, listPaths, getFirstCount } = createStore({ choosePhotos: () => new Promise((resolve) => (finishChoice = resolve)) });
	const choosing = store.choose();
	await store.replaceAll(["/new.png"]);
	finishChoice({ photos: [createPhoto("/late.png")], problems: [] });
	await choosing;
	assert.deepEqual(listPaths(), ["/new.png"]);
	assert.equal(getFirstCount(), 0);
	assert.equal(store.getState().isChoosing, false);
	assert.equal(store.getState().error, translate("images.chosenPhotosLeftOut"));
});

test("a window cancelled after the form was filled again leaves no message", async () => {
	let finishChoice;
	const { store } = createStore({ choosePhotos: () => new Promise((resolve) => (finishChoice = resolve)) });
	const choosing = store.choose();
	await store.replaceAll(["/new.png"]);
	finishChoice({ photos: [], problems: [] });
	await choosing;
	assert.equal(store.getState().error, null);
});
