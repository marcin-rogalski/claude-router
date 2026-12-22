import assert from "node:assert/strict";
import { test } from "node:test";
import { calculateDefaultModelName, getModelName, toModelNames, setModelName, removeProviderModelNames } from "./model-names.mjs";

const defaultNameCases = [
	["Qwen4-35B-A3B-oQ6e-mtp", "Qwen4 35B"],
	["Muse-Glimmer-1.5-30B-INT4-Q4_K", "Muse Glimmer 1.5 30B"],
	["NemoChonk-Nano-95B-A7B-Preview-oQ4e-mtp", "NemoChonk Nano 95B"],
	["gemma4:31b", "gemma4 31b"],
	["claude-lookalike-7B", "claude lookalike 7B"],
	["mlx-community/Llama-3.2-3B-Instruct-4bit", "Llama 3.2 3B Instruct"],
	["Qwen3-TTS-12Hz-1.7B-Base-8bit", "Qwen3 TTS 12Hz 1.7B Base"],
	["Llama-3-8B-Instruct-Q4_K_M-GGUF", "Llama 3 8B Instruct"],
	["Llama-3-8B-IQ4_XS", "Llama 3 8B"],
	["Qwen3-30B-A3B-MLX-BF16", "Qwen3 30B"],
	["qwen3-coder:30b", "qwen3 coder 30b"],
	["Qwen3_Coder_30B", "Qwen3 Coder 30B"],
	["whisper-large-v3", "whisper large v3"],
	["Mixtral-8x7B-Instruct", "Mixtral 8x7B Instruct"],
	["Qwen3-DFlash-draft", "Qwen3 DFlash draft"],
	["Qwen4-35B-A3B-oQ6E-MTP", "Qwen4 35B"],
	["mtp", "mtp"],
	["owner/Q4_K", "owner/Q4_K"],
	["owner/", "owner/"],
];

for (const [modelId, name] of defaultNameCases) {
	test(`the default name of ${modelId} is ${name}`, () => {
		assert.equal(calculateDefaultModelName(modelId), name);
	});
}

test("a chosen name wins over the default, per provider", () => {
	const modelNames = { omlx: { "gemma4:31b": "Gemma" } };
	assert.equal(getModelName(modelNames, "omlx", "gemma4:31b"), "Gemma");
	assert.equal(getModelName(modelNames, "ollama", "gemma4:31b"), "gemma4 31b");
	assert.equal(getModelName(modelNames, undefined, "gemma4:31b"), "gemma4 31b");
});

test("a model or provider ID that is an object property name is no chosen name", () => {
	assert.equal(getModelName({}, "constructor", "toString"), "toString");
	assert.equal(getModelName({ omlx: {} }, "omlx", "constructor"), "constructor");
});

test("setting a name keeps the other names, and trims it", () => {
	const modelNames = { omlx: { a: "A" }, ollama: { b: "B" } };
	assert.deepEqual(setModelName(modelNames, { providerId: "omlx", model: "c", name: "  C name  " }), { omlx: { a: "A", c: "C name" }, ollama: { b: "B" } });
	assert.deepEqual(modelNames, { omlx: { a: "A" }, ollama: { b: "B" } }, "the input is not changed");
});

test("an empty name, or the default name, removes the chosen one and an empty provider entry", () => {
	const modelNames = { omlx: { "Qwen4-35B-A3B-oQ6e-mtp": "Mine", b: "B" }, ollama: { c: "C" } };
	assert.deepEqual(setModelName(modelNames, { providerId: "omlx", model: "Qwen4-35B-A3B-oQ6e-mtp", name: "" }), { omlx: { b: "B" }, ollama: { c: "C" } });
	assert.deepEqual(setModelName(modelNames, { providerId: "omlx", model: "Qwen4-35B-A3B-oQ6e-mtp", name: " Qwen4 35B " }), { omlx: { b: "B" }, ollama: { c: "C" } });
	assert.deepEqual(setModelName(modelNames, { providerId: "ollama", model: "c", name: "   " }), { omlx: { "Qwen4-35B-A3B-oQ6e-mtp": "Mine", b: "B" } });
});

test("a model named like Object.prototype's __proto__ keeps its own name", () => {
	const modelNames = setModelName({}, { providerId: "omlx", model: "__proto__", name: "Odd" });
	assert.equal(getModelName(modelNames, "omlx", "__proto__"), "Odd");
	assert.equal(getModelName(JSON.parse(JSON.stringify(modelNames)), "omlx", "__proto__"), "Odd");
});

test("removing a provider drops all its names and no others", () => {
	assert.deepEqual(removeProviderModelNames({ omlx: { a: "A" }, ollama: { b: "B" } }, "omlx"), { ollama: { b: "B" } });
	assert.deepEqual(removeProviderModelNames({ ollama: { b: "B" } }, "omlx"), { ollama: { b: "B" } });
});

test("stored names for a provider named __proto__ survive the shape check", () => {
	const stored = JSON.parse('{"__proto__": {"a": "A"}}');
	assert.equal(getModelName(toModelNames(stored), "__proto__", "a"), "A");
});

test("storage with the wrong shape reads as no names, and a good part of it is kept", () => {
	for (const stored of [undefined, null, "text", 3, ["a"], true]) assert.deepEqual(toModelNames(stored), {});
	assert.deepEqual(toModelNames({ omlx: { a: "A", b: 4, c: " " }, ollama: "x", gone: {}, list: ["x"] }), { omlx: { a: "A" } });
});
