import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { addModelPickerOption, removeModelPickerOption, setModelPickerLabel } from "./model-picker.mjs";
import { getProviderRoutes, listPinnedModels, pinModel, relabelPinnedModels, saveProviderRoutes, unpinModels } from "./model-pins.mjs";
import { getRouterPaths } from "./router-plugin.mjs";
import { createTranslator } from "./runtime/i18n/translator.mjs";
import * as version0110 from "./runtime/fixtures/providers-0.11.0.mjs";
import * as version0131 from "./runtime/fixtures/providers-0.13.1.mjs";
import { addProvider, createDefaultProviderRoutes, setHaikuRoute } from "./runtime/providers.mjs";

const { translate } = createTranslator("pl");
const glimmerOption = { model: "Muse-Glimmer-1.5-30B-INT4-Q4_K", label: "Glimmer 1.5 (lokalny)", description: "Muse Glimmer" };

function createHome(settings) {
	const homeDir = mkdtempSync(join(tmpdir(), "pins-home-"));
	const paths = getRouterPaths(homeDir);
	mkdirSync(join(homeDir, ".claude"));
	mkdirSync(join(homeDir, ".omlx"));
	writeFileSync(join(homeDir, ".omlx", "settings.json"), JSON.stringify({ auth: { api_key: "omlx-test-key" } }));
	if (settings !== undefined) writeFileSync(paths.claudeSettingsPath, `${JSON.stringify(settings, null, 2)}\n`);
	saveProviderRoutes(paths, addProvider(createDefaultProviderRoutes(homeDir), { kind: "ollama", name: "Ollama", baseUrl: "http://127.0.0.1:11434" }));
	return paths;
}

function readJson(path) {
	return JSON.parse(readFileSync(path, "utf8"));
}

test("adding an option the picker already has keeps the owner's label", () => {
	const settings = { modelPicker: { options: [glimmerOption] } };
	assert.equal(addModelPickerOption(settings, { ...glimmerOption, label: "other" }), settings);
});

test("removing an option keeps the other options and picker fields", () => {
	const settings = { modelPicker: { replaceBuiltInOptions: false, options: [glimmerOption, { model: "x" }] } };
	assert.deepEqual(removeModelPickerOption(settings, "x"), { modelPicker: { replaceBuiltInOptions: false, options: [glimmerOption] } });
});

test("pinning a model writes its route and a picker entry and keeps every other setting", () => {
	const paths = createHome({ model: "sonnet", hooks: { PreToolUse: [] } });
	pinModel(paths, { providerId: "ollama", model: "gemma4:31b", modelName: "Gemma4 31B", translate });
	const settings = readJson(paths.claudeSettingsPath);
	assert.equal(settings.model, "sonnet");
	assert.deepEqual(settings.hooks, { PreToolUse: [] });
	assert.equal(settings.modelPicker.options[0].model, "gemma4:31b");
	assert.match(settings.modelPicker.options[0].label, /Ollama/);
	assert.equal(getProviderRoutes(paths).providerIdsByModel["gemma4:31b"], "ollama");
});

test("the routes file is readable only by its owner", () => {
	const paths = createHome({});
	pinModel(paths, { providerId: "ollama", model: "gemma4:31b", modelName: "Gemma4 31B", translate });
	assert.equal(statSync(paths.providerRoutesPath).mode & 0o777, 0o600);
});

test("the Claude settings file keeps its own mode when a pin rewrites it", () => {
	const paths = createHome({ model: "sonnet" });
	chmodSync(paths.claudeSettingsPath, 0o600);
	pinModel(paths, { providerId: "ollama", model: "gemma4:31b", modelName: "Gemma4 31B", translate });
	assert.equal(statSync(paths.claudeSettingsPath).mode & 0o777, 0o600);
});

test("the settings file keeps its indentation and trailing newline", () => {
	const paths = createHome({ model: "sonnet" });
	pinModel(paths, { providerId: "ollama", model: "qwen-coder", modelName: "Qwen Coder", translate });
	const text = readFileSync(paths.claudeSettingsPath, "utf8");
	assert.match(text, /^\{\n {2}"model"/);
	assert.ok(text.endsWith("}\n"));
});

test("a missing settings file is created", () => {
	const paths = createHome(undefined);
	pinModel(paths, { providerId: "omlx", model: "Qwen4-35B-A3B-oQ6e-mtp", modelName: "Qwen4 35B", translate });
	assert.equal(readJson(paths.claudeSettingsPath).modelPicker.options.length, 1);
});

test("a model named like Claude or a missing provider is refused and nothing is written", () => {
	const paths = createHome({ model: "sonnet" });
	assert.throws(() => pinModel(paths, { providerId: "ollama", model: "claude-clone", modelName: "Claude Clone", translate }), { code: "pinIsClaude" });
	assert.throws(() => pinModel(paths, { providerId: "gone", model: "m", modelName: "M", translate }), { code: "noSuchProvider" });
	assert.deepEqual(readJson(paths.claudeSettingsPath), { model: "sonnet" });
	assert.deepEqual(getProviderRoutes(paths).providerIdsByModel, {});
});

test("pinned models list local picker entries with their provider and skip Claude entries", () => {
	const paths = createHome({ modelPicker: { options: [glimmerOption, { model: "claude-opus-5-5" }] } });
	pinModel(paths, { providerId: "ollama", model: "gemma4:31b", modelName: "Gemma4 31B", translate });
	assert.deepEqual(
		listPinnedModels(paths).map((pinned) => [pinned.model, pinned.providerName]),
		[
			["Muse-Glimmer-1.5-30B-INT4-Q4_K", "oMLX"],
			["gemma4:31b", "Ollama"],
		],
	);
});

test("unpinning a model removes its picker entry and its route", () => {
	const paths = createHome({ modelPicker: { options: [glimmerOption] } });
	pinModel(paths, { providerId: "ollama", model: "gemma4:31b", modelName: "Gemma4 31B", translate });
	unpinModels(paths, ["gemma4:31b"]);
	assert.deepEqual(readJson(paths.claudeSettingsPath).modelPicker.options, [glimmerOption]);
	assert.deepEqual(getProviderRoutes(paths).providerIdsByModel, {});
});

test("a pinned model's picker label is its display name with the provider in brackets and its ID stays the model", () => {
	const paths = createHome({});
	pinModel(paths, { providerId: "omlx", model: "Qwen4-35B-A3B-oQ6e-mtp", modelName: "Qwen4 35B", translate });
	assert.deepEqual(readJson(paths.claudeSettingsPath).modelPicker.options[0], {
		model: "Qwen4-35B-A3B-oQ6e-mtp",
		label: "Qwen4 35B (oMLX)",
		description: "Model lokalny z oMLX, przez claude-router.",
	});
});

const oldLabelSettings = () => ({
	modelPicker: { options: [glimmerOption, { model: "gemma4:31b", label: "gemma4:31b (Ollama)", description: "d" }, { model: "qwen-coder", label: "qwen coder (Ollama)", description: "d" }] },
});

function createHomeWithOldPins() {
	const paths = createHome(oldLabelSettings());
	saveProviderRoutes(paths, { ...getProviderRoutes(paths), providerIdsByModel: { "gemma4:31b": "ollama", "qwen-coder": "ollama", "Muse-Glimmer-1.5-30B-INT4-Q4_K": "omlx" } });
	return paths;
}

const labelsOf = (paths) => readJson(paths.claudeSettingsPath).modelPicker.options.map((option) => option.label);

test("renaming a model relabels the entry the plugin wrote and leaves the owner's hand-written entries alone", () => {
	const paths = createHomeWithOldPins();
	relabelPinnedModels(paths, { previousNames: {}, modelNames: { ollama: { "gemma4:31b": "Gemma Big" }, omlx: { "Muse-Glimmer-1.5-30B-INT4-Q4_K": "Other" } } });
	assert.deepEqual(labelsOf(paths), ["Glimmer 1.5 (lokalny)", "Gemma Big (Ollama)", "qwen coder (Ollama)"]);
	assert.deepEqual(readJson(paths.claudeSettingsPath).modelPicker.options[0], glimmerOption);
});

test("a rename relabels from the previous name and a reset goes back to the default name", () => {
	const paths = createHomeWithOldPins();
	const named = { ollama: { "qwen-coder": "Coder" } };
	relabelPinnedModels(paths, { previousNames: {}, modelNames: named });
	assert.equal(labelsOf(paths)[2], "Coder (Ollama)");
	relabelPinnedModels(paths, { previousNames: named, modelNames: {} });
	assert.equal(labelsOf(paths)[2], "qwen coder (Ollama)");
});

test("an entry whose label the owner changed is not relabelled", () => {
	const paths = createHomeWithOldPins();
	relabelPinnedModels(paths, { previousNames: {}, modelNames: { ollama: { "gemma4:31b": "Gemma Big" } } });
	relabelPinnedModels(paths, { previousNames: { ollama: { "gemma4:31b": "Gemma Big" } }, modelNames: { ollama: { "gemma4:31b": "Gemma Huge" } } });
	assert.equal(labelsOf(paths)[1], "Gemma Huge (Ollama)");
	const settings = readJson(paths.claudeSettingsPath);
	writeFileSync(paths.claudeSettingsPath, JSON.stringify(setModelPickerLabel(settings, "gemma4:31b", "Moj Gemma")));
	relabelPinnedModels(paths, { previousNames: { ollama: { "gemma4:31b": "Gemma Huge" } }, modelNames: {} });
	assert.equal(labelsOf(paths)[1], "Moj Gemma");
});

test("relabelling writes nothing when no label changes and keeps the file's mode when one does", () => {
	const paths = createHomeWithOldPins();
	relabelPinnedModels(paths, { previousNames: {}, modelNames: {} });
	chmodSync(paths.claudeSettingsPath, 0o600);
	const before = statSync(paths.claudeSettingsPath).mtimeMs;
	relabelPinnedModels(paths, { previousNames: {}, modelNames: {} });
	assert.equal(statSync(paths.claudeSettingsPath).mtimeMs, before);
	relabelPinnedModels(paths, { previousNames: {}, modelNames: { ollama: { "gemma4:31b": "Gemma Big" } } });
	assert.equal(statSync(paths.claudeSettingsPath).mode & 0o777, 0o600);
	assert.equal(labelsOf(paths)[1], "Gemma Big (Ollama)");
});

const painter = { providerId: "omlx", model: "painter" };
const sketcher = { providerId: "omlx", model: "sketcher" };

/** Reads and writes the routes file with the code of 0.11.0 itself. `change` is what the owner did there. */
function saveWithVersion0110(paths, change = (routes) => routes) {
	const routes = version0110.parseProviderRoutes(readFileSync(paths.providerRoutesPath, "utf8"));
	writeFileSync(paths.providerRoutesPath, version0110.serialiseProviderRoutes(change(routes)));
}

function createPathsWithImageSettings() {
	const paths = createHome({});
	const routes = getProviderRoutes(paths);
	const imageSettings = {
		pinnedModels: [{ ...painter, steps: 12 }, { ...sketcher, steps: 9 }],
		defaultModel: painter,
		sizes: [{ size: "1920x1080" }, { size: "1500x500", name: "Banner" }],
		defaultSize: "1920x1080",
	};
	saveProviderRoutes(paths, { ...routes, imageSettings });
	return { paths, imageSettings };
}

test("the image settings have a file of their own, readable by the owner alone, and 0.11.0 finds its default model and a size it can draw", () => {
	const { paths, imageSettings } = createPathsWithImageSettings();
	assert.deepEqual(readJson(paths.imageSettingsPath), imageSettings);
	assert.equal(statSync(paths.imageSettingsPath).mode & 0o777, 0o600);
	const routes = readJson(paths.providerRoutesPath);
	assert.deepEqual([routes.imageDefaults, routes.imageSettings], [{ ...painter, size: "1920x1088", steps: 12 }, undefined]);
	assert.deepEqual(getProviderRoutes(paths).imageSettings, imageSettings);
});

test("a change made in 0.11.0 costs no other setting of this version", () => {
	const { paths, imageSettings } = createPathsWithImageSettings();
	const withKey = addProvider(getProviderRoutes(paths), { kind: "compatible", name: "Remote", baseUrl: "https://models.example", apiKey: "remote-test-key" });
	const saved = setHaikuRoute({ ...withKey, defaultProviderId: "ollama", providerIdsByModel: { "gemma4:31b": "ollama" } }, { providerId: "omlx", model: "small" });
	saveProviderRoutes(paths, saved);
	saveWithVersion0110(paths, (routes) => version0110.addModelRoute(routes, { providerId: "compatible", model: "qwen" }));
	assert.deepEqual(getProviderRoutes(paths), { ...saved, providerIdsByModel: { "gemma4:31b": "ollama", qwen: "compatible" } });
	saveWithVersion0110(paths, (routes) => version0110.setImageDefaults(routes, { ...sketcher, size: "1024x1024" }));
	assert.deepEqual(getProviderRoutes(paths).imageSettings, { ...imageSettings, defaultModel: sketcher });
});

test("image settings survive a write of 0.11.0 that has nothing to do with them", () => {
	const { paths, imageSettings } = createPathsWithImageSettings();
	saveWithVersion0110(paths, (routes) => ({ ...routes, providerIdsByModel: { qwen: "omlx" } }));
	assert.deepEqual(getProviderRoutes(paths).imageSettings, imageSettings);
});

test("a default model chosen in 0.11.0 wins after the return, and every other setting stays", () => {
	const { paths, imageSettings } = createPathsWithImageSettings();
	saveWithVersion0110(paths, (routes) => ({ ...routes, imageDefaults: { ...sketcher, size: "1024x1024" } }));
	const expected = { ...imageSettings, defaultModel: sketcher };
	assert.deepEqual(getProviderRoutes(paths).imageSettings, expected);
	saveProviderRoutes(paths, getProviderRoutes(paths));
	assert.deepEqual([getProviderRoutes(paths).imageSettings, readJson(paths.providerRoutesPath).imageDefaults], [expected, { ...sketcher, size: "1920x1088", steps: 9 }]);
});

test("a model that only 0.11.0 knew is pinned with its steps after the return", () => {
	const { paths, imageSettings } = createPathsWithImageSettings();
	const newcomer = { providerId: "omlx", model: "newcomer" };
	saveWithVersion0110(paths, (routes) => ({ ...routes, imageDefaults: { ...newcomer, steps: 4 } }));
	assert.deepEqual(getProviderRoutes(paths).imageSettings, { ...imageSettings, pinnedModels: [...imageSettings.pinnedModels, { ...newcomer, steps: 4 }], defaultModel: newcomer });
});

test("steps changed or cleared for the same default in 0.11.0 win after the return", () => {
	for (const steps of [20, undefined]) {
		const { paths } = createPathsWithImageSettings();
		saveWithVersion0110(paths, (routes) => ({ ...routes, imageDefaults: { ...routes.imageDefaults, steps } }));
		const [first] = getProviderRoutes(paths).imageSettings.pinnedModels;
		assert.equal(first.steps, steps);
	}
});

test("a default cleared in 0.11.0, or one of a provider that is gone, leaves the own settings", () => {
	for (const imageDefaults of [undefined, { size: "1024x1024" }, { providerId: "gone", model: "painter" }]) {
		const { paths, imageSettings } = createPathsWithImageSettings();
		saveWithVersion0110(paths, (routes) => ({ ...routes, imageDefaults }));
		assert.deepEqual(getProviderRoutes(paths).imageSettings, imageSettings);
	}
});

test("after the last image model is unpinned, nothing pins it again", () => {
	const { paths, imageSettings } = createPathsWithImageSettings();
	const { defaultModel: _defaultModel, ...withoutDefault } = imageSettings;
	saveProviderRoutes(paths, { ...getProviderRoutes(paths), imageSettings: { ...withoutDefault, pinnedModels: [] } });
	assert.deepEqual([getProviderRoutes(paths).imageSettings.pinnedModels, readJson(paths.providerRoutesPath).imageDefaults], [[], undefined]);
});

test("a damaged file is named by its path, and its content does not reach the panel or the log", () => {
	const paths = createHome({ model: "sonnet" });
	for (const path of [paths.claudeSettingsPath, paths.imageSettingsPath, paths.providerRoutesPath]) {
		const text = readFileSync(path, "utf8");
		writeFileSync(path, '{"env":{"TOKEN":sk-FAKE-token"}}');
		assert.throws(() => listPinnedModels(paths), (error) => error.code === "damagedFile" && path.endsWith(error.params.path) && !error.message.includes("FAKE"));
		writeFileSync(path, text);
	}
});

/** Reads and writes the files that 0.13.1 knows with its own code. `change` is what the owner did there. */
function saveWithVersion0131(paths, change = (routes) => routes) {
	const routes = version0131.parseProviderRoutes(readFileSync(paths.providerRoutesPath, "utf8"), readJson(paths.imageSettingsPath));
	const changed = change(routes);
	writeFileSync(paths.providerRoutesPath, version0131.serialiseProviderRoutes(changed));
	writeFileSync(paths.imageSettingsPath, version0131.serialiseImageSettings(changed.imageSettings));
	return routes;
}

function createPathsWithEverySetting() {
	const { paths, imageSettings } = createPathsWithImageSettings();
	const withRemote = addProvider(getProviderRoutes(paths), { kind: "compatible", name: "Remote", baseUrl: "https://models.example", apiKey: "remote-test-key", canAgentsSendPhotos: true });
	const speaker = { providerId: "compatible", model: "speaker" };
	const saved = {
		...setHaikuRoute({ ...withRemote, providerIdsByModel: { "gemma4:31b": "ollama" } }, { providerId: "omlx", model: "small" }),
		studioSettings: { chosenModelTasks: [{ ...speaker, tasks: ["textToSpeech"] }], defaultModels: { speech: speaker } },
	};
	saveProviderRoutes(paths, saved);
	return { paths, imageSettings, saved };
}

test("0.13.1 reads every setting it knows from the files of this version", () => {
	const { paths, saved } = createPathsWithEverySetting();
	const { studioSettings: _studioSettings, ...known } = saved;
	assert.deepEqual(saveWithVersion0131(paths), known);
	assert.equal(version0131.hasPhotoConsent(known.providers.find(({ id }) => id === "compatible")), true);
});

test("a change made in 0.13.1 is there after the return, and the settings of the Studio stay", () => {
	const { paths, saved } = createPathsWithEverySetting();
	saveWithVersion0131(paths, (routes) => ({ ...version0131.addModelRoute(routes, { providerId: "ollama", model: "qwen" }), imageSettings: { ...routes.imageSettings, defaultModel: sketcher } }));
	assert.deepEqual(getProviderRoutes(paths), { ...saved, providerIdsByModel: { ...saved.providerIdsByModel, qwen: "ollama" }, imageSettings: { ...saved.imageSettings, defaultModel: sketcher } });
});

test("the files of 0.13.1 open in this version with the Studio not set up yet", () => {
	const { paths, saved } = createPathsWithEverySetting();
	saveWithVersion0131(paths);
	rmSync(paths.studioSettingsPath);
	assert.deepEqual(getProviderRoutes(paths), { ...saved, studioSettings: { chosenModelTasks: [], defaultModels: {} } });
});
