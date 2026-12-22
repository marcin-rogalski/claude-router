import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { addModelPickerOption, removeModelPickerOption } from "./model-picker.mjs";
import { getProviderRoutes, listPinnedModels, pinModel, saveProviderRoutes, unpinModels } from "./model-pins.mjs";
import { getRouterPaths } from "./router-plugin.mjs";
import { createTranslator } from "./runtime/i18n/translator.mjs";
import { addProvider, createDefaultProviderRoutes } from "./runtime/providers.mjs";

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
	pinModel(paths, { providerId: "ollama", model: "gemma4:31b", translate });
	const settings = readJson(paths.claudeSettingsPath);
	assert.equal(settings.model, "sonnet");
	assert.deepEqual(settings.hooks, { PreToolUse: [] });
	assert.equal(settings.modelPicker.options[0].model, "gemma4:31b");
	assert.match(settings.modelPicker.options[0].label, /Ollama/);
	assert.equal(getProviderRoutes(paths).providerIdsByModel["gemma4:31b"], "ollama");
});

test("the routes file is readable only by its owner", () => {
	const paths = createHome({});
	pinModel(paths, { providerId: "ollama", model: "gemma4:31b", translate });
	assert.equal(statSync(paths.providerRoutesPath).mode & 0o777, 0o600);
});

test("the Claude settings file keeps its own mode when a pin rewrites it", () => {
	const paths = createHome({ model: "sonnet" });
	chmodSync(paths.claudeSettingsPath, 0o600);
	pinModel(paths, { providerId: "ollama", model: "gemma4:31b", translate });
	assert.equal(statSync(paths.claudeSettingsPath).mode & 0o777, 0o600);
});

test("the settings file keeps its indentation and trailing newline", () => {
	const paths = createHome({ model: "sonnet" });
	pinModel(paths, { providerId: "ollama", model: "qwen-coder", translate });
	const text = readFileSync(paths.claudeSettingsPath, "utf8");
	assert.match(text, /^\{\n {2}"model"/);
	assert.ok(text.endsWith("}\n"));
});

test("a missing settings file is created", () => {
	const paths = createHome(undefined);
	pinModel(paths, { providerId: "omlx", model: "Qwen4-35B-A3B-oQ6e-mtp", translate });
	assert.equal(readJson(paths.claudeSettingsPath).modelPicker.options.length, 1);
});

test("a model named like Claude or a missing provider is refused and nothing is written", () => {
	const paths = createHome({ model: "sonnet" });
	assert.throws(() => pinModel(paths, { providerId: "ollama", model: "claude-clone", translate }), { code: "pinIsClaude" });
	assert.throws(() => pinModel(paths, { providerId: "gone", model: "m", translate }), { code: "noSuchProvider" });
	assert.deepEqual(readJson(paths.claudeSettingsPath), { model: "sonnet" });
	assert.deepEqual(getProviderRoutes(paths).providerIdsByModel, {});
});

test("pinned models list local picker entries with their provider and skip Claude entries", () => {
	const paths = createHome({ modelPicker: { options: [glimmerOption, { model: "claude-opus-5-5" }] } });
	pinModel(paths, { providerId: "ollama", model: "gemma4:31b", translate });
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
	pinModel(paths, { providerId: "ollama", model: "gemma4:31b", translate });
	unpinModels(paths, ["gemma4:31b"]);
	assert.deepEqual(readJson(paths.claudeSettingsPath).modelPicker.options, [glimmerOption]);
	assert.deepEqual(getProviderRoutes(paths).providerIdsByModel, {});
});
