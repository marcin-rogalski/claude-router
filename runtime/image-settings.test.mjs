import assert from "node:assert/strict";
import { test } from "node:test";
import {
	addImageSize,
	createDefaultImageSettings,
	findImageDefaults,
	findValidImageSettings,
	pinImageModel,
	removeImageSize,
	setDefaultImageModel,
	setDefaultImageSize,
	setImageModelSteps,
	unpinImageModel,
	unpinProviderImageModels,
	updateImageSize,
} from "./image-settings.mjs";

const providers = [{ id: "omlx" }, { id: "ollama" }];
const painter = { providerId: "omlx", model: "painter" };
const sketcher = { providerId: "ollama", model: "sketcher" };
const listSizes = (settings) => settings.sizes.map(({ size }) => size);
const startingSizes = ["1920x1080", "2560x1440", "3840x2160", "1024x1024", "1080x1920"];

test("a fresh install starts with five sizes and Full HD as the default", () => {
	const settings = findValidImageSettings({}, providers);
	assert.deepEqual([listSizes(settings), settings.defaultSize, settings.pinnedModels, settings.defaultModel], [startingSizes, "1920x1080", [], undefined]);
});

test("the default model from before the update is pinned with its steps, and its size gives way to Full HD", () => {
	const settings = findValidImageSettings({ imageDefaults: { ...painter, size: "1024x1024", steps: 12 } }, providers);
	assert.deepEqual([settings.pinnedModels, settings.defaultModel, settings.defaultSize], [[{ ...painter, steps: 12 }], painter, "1920x1080"]);
	assert.deepEqual(findValidImageSettings({ imageDefaults: { size: "1024x1024" } }, providers).pinnedModels, []);
	assert.deepEqual(findValidImageSettings({ imageDefaults: { providerId: "gone", model: "painter" } }, providers).pinnedModels, []);
});

test("the defaults for 0.11.0 name a size that a model can draw, and nothing without a default model", () => {
	const settings = pinImageModel(createDefaultImageSettings(), painter);
	for (const [size, drawnSize] of [["1920x1080", "1920x1088"], ["3840x2160", "2048x1152"], ["1024x1024", "1024x1024"]]) {
		assert.deepEqual(findImageDefaults(setDefaultImageSize(settings, size)), { ...painter, size: drawnSize });
	}
	assert.equal(findImageDefaults(createDefaultImageSettings()), undefined);
});

test("a damaged file gives settings that still hold together", () => {
	const saved = { pinnedModels: [null, painter, painter, { providerId: "gone", model: "x" }, { ...sketcher, steps: -1 }], defaultModel: { providerId: "gone", model: "x" }, sizes: [{ size: "big" }, { size: "10x10", name: " " }, null], defaultSize: "9x9" };
	assert.deepEqual(findValidImageSettings({ saved }, providers), { pinnedModels: [painter, sketcher], defaultModel: painter, sizes: [{ size: "10x10" }], defaultSize: "10x10" });
	assert.deepEqual(listSizes(findValidImageSettings({ saved: { sizes: [] } }, providers)), startingSizes);
});

test("the first pinned model is the default, and unpinning the default passes it on", () => {
	const both = pinImageModel(pinImageModel(createDefaultImageSettings(), painter), sketcher);
	assert.deepEqual(both.defaultModel, painter);
	assert.equal(pinImageModel(both, painter), both);
	assert.deepEqual(unpinImageModel(both, painter).defaultModel, sketcher);
	assert.deepEqual(unpinImageModel(both, sketcher).defaultModel, painter);
	assert.deepEqual(unpinProviderImageModels(both, "omlx").pinnedModels, [sketcher]);
	assert.equal(unpinImageModel(unpinImageModel(both, painter), sketcher).defaultModel, undefined);
});

test("only a pinned model can be the default or have steps, and each keeps its own steps", () => {
	const settings = pinImageModel(pinImageModel(createDefaultImageSettings(), painter), sketcher);
	const withSteps = setImageModelSteps(setDefaultImageModel(settings, sketcher), { ...painter, steps: 20 });
	assert.deepEqual([withSteps.defaultModel, withSteps.pinnedModels], [sketcher, [{ ...painter, steps: 20 }, sketcher]]);
	assert.deepEqual(setImageModelSteps(withSteps, painter).pinnedModels[0], painter);
	const stranger = { providerId: "omlx", model: "stranger" };
	assert.throws(() => setDefaultImageModel(settings, stranger), { code: "imageModelNotPinned" });
	assert.throws(() => setImageModelSteps(settings, { ...stranger, steps: 2 }), { code: "imageModelNotPinned" });
	for (const steps of [0, 1.5, "12", 151]) assert.throws(() => setImageModelSteps(settings, { ...painter, steps }), { code: "invalidImageSteps" });
});

test("a size can be added and changed, but not twice, without a name or beyond the limit", () => {
	const settings = addImageSize(createDefaultImageSettings(), { name: " Banner ", size: "1500x500" });
	assert.deepEqual(settings.sizes.at(-1), { size: "1500x500", name: "Banner" });
	assert.throws(() => addImageSize(settings, { name: "Again", size: "1500x500" }), { code: "imageSizeTaken" });
	assert.throws(() => addImageSize(settings, { name: " ", size: "10x10" }), { code: "imageSizeNameMissing" });
	assert.throws(() => addImageSize(settings, { name: "Huge", size: "9000x10" }), { code: "invalidImageSize", params: { text: "9000x10", max: 8192 } });
	assert.throws(() => updateImageSize(settings, "1500x500", { name: "x", size: "1920x1080" }), { code: "imageSizeTaken" });
	assert.throws(() => updateImageSize(settings, "7x7", { name: "x", size: "8x8" }), { code: "noSuchImageSize" });
	assert.deepEqual(updateImageSize(settings, "1500x500", { name: "Header", size: "1500x500" }).sizes.at(-1), { size: "1500x500", name: "Header" });
});

test("a default that is changed stays the default, and one that is removed passes to the first size left", () => {
	const settings = createDefaultImageSettings();
	assert.equal(updateImageSize(settings, "1920x1080", { name: "HD", size: "1280x720" }).defaultSize, "1280x720");
	assert.equal(removeImageSize(settings, "1920x1080").defaultSize, "2560x1440");
	assert.equal(removeImageSize(setDefaultImageSize(settings, "1024x1024"), "1920x1080").defaultSize, "1024x1024");
	assert.throws(() => setDefaultImageSize(settings, "7x7"), { code: "noSuchImageSize" });
});

test("the last size stays", () => {
	let settings = createDefaultImageSettings();
	for (const size of startingSizes.slice(1)) settings = removeImageSize(settings, size);
	assert.throws(() => removeImageSize(settings, "1920x1080"), { code: "cannotRemoveLastImageSize" });
});

test("a model that only edits is never the default, because a new image and version 0.12.0 ask the default for one", () => {
	const editor = { providerId: "omlx", model: "editor" };
	const onlyEditor = pinImageModel(createDefaultImageSettings(), { ...editor, isEditOnly: true });
	assert.deepEqual([onlyEditor.pinnedModels, onlyEditor.defaultModel, findImageDefaults(onlyEditor)], [[{ ...editor, isEditOnly: true }], undefined, undefined]);
	const both = pinImageModel(onlyEditor, painter);
	assert.deepEqual(both.defaultModel, painter);
	assert.deepEqual(unpinImageModel(pinImageModel(both, sketcher), painter).defaultModel, sketcher);
	assert.equal(unpinImageModel(both, painter).defaultModel, undefined);
	assert.deepEqual(setImageModelSteps(both, { ...editor, steps: 8 }).pinnedModels[0], { ...editor, steps: 8, isEditOnly: true });
	const saved = { ...both, defaultModel: editor };
	assert.deepEqual(findValidImageSettings({ saved }, providers), both);
	assert.deepEqual(findValidImageSettings({ saved: both, imageDefaults: editor }, providers), both);
});

test("a model the owner makes the default no longer counts as one that only edits", () => {
	const settings = setDefaultImageModel(pinImageModel(createDefaultImageSettings(), { ...painter, isEditOnly: true }), painter);
	assert.deepEqual([settings.pinnedModels, settings.defaultModel], [[painter], painter]);
});
