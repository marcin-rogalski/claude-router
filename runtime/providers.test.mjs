import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
	addModelRoute,
	addProvider,
	createDefaultProviderRoutes,
	findLocalTarget,
	findProviderApiKey,
	getProvider,
	getProviderForModel,
	isClaudeModel,
	listModelsRoutedTo,
	listRoutedProviders,
	parseProviderRoutes,
	removeModelRoute,
	removeProvider,
	serialiseProviderRoutes,
	setDefaultProvider,
	setHaikuRoute,
	updateProvider,
} from "./providers.mjs";

function createRoutesWithOllama() {
	return addProvider(createDefaultProviderRoutes(), { kind: "ollama", name: "Ollama", baseUrl: "http://127.0.0.1:11434/" });
}

test("with no routes file every local model goes to oMLX", () => {
	assert.equal(getProviderForModel(createDefaultProviderRoutes(), "Qwen4-35B-A3B-oQ6e-mtp").id, "omlx");
});

test("a pinned model goes to its provider and an unpinned one to the default", () => {
	const routes = addModelRoute(createRoutesWithOllama(), { providerId: "ollama", model: "gemma4:31b" });
	assert.equal(getProviderForModel(routes, "gemma4:31b").baseUrl, "http://127.0.0.1:11434");
	assert.equal(getProviderForModel(routes, "Qwen4").id, "omlx");
});

test("a model routed to a provider that is gone falls back to the default", () => {
	const routes = { ...createDefaultProviderRoutes(), providerIdsByModel: { m: "removed" } };
	assert.equal(getProviderForModel(routes, "m").id, "omlx");
});

test("the first plugin version's routes file keeps its routes and addresses", () => {
	const legacy = JSON.stringify({
		baseUrlsByProviderId: { lmstudio: "http://127.0.0.1:4321" },
		providerIdsByModel: { "Qwen4-35B-A3B-oQ6e-mtp": "omlx", "qwen-coder": "lmstudio" },
	});
	const routes = parseProviderRoutes(legacy);
	assert.deepEqual(routes.providers.map((provider) => [provider.id, provider.baseUrl]), [
		["omlx", "http://127.0.0.1:8099"],
		["lmstudio", "http://127.0.0.1:4321"],
	]);
	assert.equal(routes.defaultProviderId, "omlx");
	assert.equal(getProviderForModel(routes, "qwen-coder").id, "lmstudio");
});

test("saved routes read back the same", () => {
	const routes = addModelRoute(createRoutesWithOllama(), { providerId: "ollama", model: "qwen3" });
	assert.deepEqual(parseProviderRoutes(serialiseProviderRoutes(routes)), routes);
});

test("a default provider that is not in the list falls back to the first provider", () => {
	const routes = parseProviderRoutes(JSON.stringify({ ...createRoutesWithOllama(), defaultProviderId: "gone" }));
	assert.equal(routes.defaultProviderId, "omlx");
});

test("providers of an unknown kind are dropped when read", () => {
	const text = JSON.stringify({ providers: [{ id: "x", name: "X", kind: "vllm", baseUrl: "http://h" }], providerIdsByModel: {} });
	assert.deepEqual(parseProviderRoutes(text).providers, []);
	assert.throws(() => parseProviderRoutes("{ broken"));
});

test("a second provider of the same kind gets its own id", () => {
	const routes = addProvider(createRoutesWithOllama(), { kind: "ollama", name: "Ollama (Mac Studio)", baseUrl: "http://192.168.1.20:11434" });
	assert.deepEqual(routes.providers.map((provider) => provider.id), ["omlx", "ollama", "ollama-2"]);
});

test("a provider needs a unique name and an http address", () => {
	assert.throws(() => addProvider(createRoutesWithOllama(), { kind: "ollama", name: "Ollama", baseUrl: "http://h:1" }), /już jest/);
	assert.throws(() => addProvider(createDefaultProviderRoutes(), { kind: "ollama", name: "O", baseUrl: "localhost" }), /adres|http/);
	assert.throws(() => addProvider(createDefaultProviderRoutes(), { kind: "vllm", name: "V", baseUrl: "http://h" }), /nieznany rodzaj/);
});

test("an API key is kept for providers that take one and never for oMLX", () => {
	const lmstudio = addProvider(createDefaultProviderRoutes(), { kind: "lmstudio", name: "LM", baseUrl: "http://h:1", apiKey: " k " });
	assert.equal(getProvider(lmstudio, "lmstudio").apiKey, "k");
	const omlx = addProvider(createDefaultProviderRoutes(), { kind: "omlx", name: "oMLX 2", baseUrl: "http://h:2", apiKey: "k" });
	assert.equal(getProvider(omlx, "omlx-2").apiKey, undefined);
});

test("updating a provider changes its name and address and keeps its id, kind and routes", () => {
	const routes = addModelRoute(createRoutesWithOllama(), { providerId: "ollama", model: "qwen3" });
	const updated = updateProvider(routes, { providerId: "ollama", name: "Ollama (Mac Studio)", baseUrl: "http://192.168.1.20:11434/" });
	assert.deepEqual(getProvider(updated, "ollama"), { id: "ollama", name: "Ollama (Mac Studio)", kind: "ollama", baseUrl: "http://192.168.1.20:11434" });
	assert.deepEqual(listModelsRoutedTo(updated, "ollama"), ["qwen3"]);
	assert.equal(updated.defaultProviderId, routes.defaultProviderId);
});

test("updating a provider validates like adding one, and its own name is not a duplicate", () => {
	const routes = createRoutesWithOllama();
	assert.equal(getProvider(updateProvider(routes, { providerId: "ollama", name: "Ollama", baseUrl: "http://h:2" }), "ollama").baseUrl, "http://h:2");
	assert.throws(() => updateProvider(routes, { providerId: "ollama", name: routes.providers[0].name, baseUrl: "http://h:1" }), /już jest/);
	assert.throws(() => updateProvider(routes, { providerId: "ollama", name: "O", baseUrl: "localhost" }), /adres|http/);
	assert.throws(() => updateProvider(routes, { providerId: "missing", name: "O", baseUrl: "http://h" }), /missing|nieznany|brak/i);
});

test("an empty key keeps the stored key, a new key replaces it, and oMLX never stores one", () => {
	const routes = addProvider(createDefaultProviderRoutes(), { kind: "lmstudio", name: "LM", baseUrl: "http://h:1", apiKey: "old" });
	const kept = updateProvider(routes, { providerId: "lmstudio", name: "LM", baseUrl: "http://h:1", apiKey: "  " });
	assert.equal(getProvider(kept, "lmstudio").apiKey, "old");
	const replaced = updateProvider(routes, { providerId: "lmstudio", name: "LM", baseUrl: "http://h:1", apiKey: " new " });
	assert.equal(getProvider(replaced, "lmstudio").apiKey, "new");
	const omlx = updateProvider(routes, { providerId: "omlx", name: "oMLX", baseUrl: "http://h:3", apiKey: "ignored" });
	assert.equal(getProvider(omlx, "omlx").apiKey, undefined);
});

test("removing a provider drops its routes and refuses the default", () => {
	const routes = addModelRoute(createRoutesWithOllama(), { providerId: "ollama", model: "qwen3" });
	assert.deepEqual(listModelsRoutedTo(routes, "ollama"), ["qwen3"]);
	const removed = removeProvider(routes, "ollama");
	assert.deepEqual([removed.providers.map((provider) => provider.id), removed.providerIdsByModel], [["omlx"], {}]);
	assert.throws(() => removeProvider(routes, "omlx"), /domyślnego/);
});

test("a new default provider receives the unpinned models", () => {
	const routes = setDefaultProvider(createRoutesWithOllama(), "ollama");
	assert.equal(getProviderForModel(routes, "anything").id, "ollama");
	assert.throws(() => setDefaultProvider(routes, "gone"), /nie ma providera/);
});

test("removing a route sends the model back to the default provider", () => {
	const routes = removeModelRoute(addModelRoute(createRoutesWithOllama(), { providerId: "ollama", model: "m" }), "m");
	assert.equal(getProviderForModel(routes, "m").id, "omlx");
});

test("routed providers are the default plus every provider a pinned model uses", () => {
	let routes = addProvider(createRoutesWithOllama(), { kind: "lmstudio", name: "LM Studio", baseUrl: "http://127.0.0.1:1234" });
	routes = addModelRoute(routes, { providerId: "ollama", model: "a" });
	assert.deepEqual(listRoutedProviders(routes).map((provider) => provider.id), ["omlx", "ollama"]);
});

test("only names starting with claude, or no name, go to Anthropic", () => {
	assert.deepEqual([isClaudeModel("claude-opus-5-5"), isClaudeModel(undefined), isClaudeModel("Muse-Glimmer")], [true, true, false]);
});

test("oMLX reads its key from the oMLX settings, others use their own key or none", () => {
	const homeDir = mkdtempSync(join(tmpdir(), "providers-home-"));
	mkdirSync(join(homeDir, ".omlx"));
	writeFileSync(join(homeDir, ".omlx", "settings.json"), JSON.stringify({ auth: { api_key: "test-key" } }));
	const routes = addProvider(createRoutesWithOllama(), { kind: "lmstudio", name: "LM", baseUrl: "http://h:1", apiKey: "own-key" });
	assert.equal(findProviderApiKey(getProvider(routes, "omlx"), homeDir), "test-key");
	assert.equal(findProviderApiKey(getProvider(routes, "ollama"), homeDir), undefined);
	assert.equal(findProviderApiKey(getProvider(routes, "lmstudio"), homeDir), "own-key");
});

test("Claude Haiku goes to the chosen local model, other Claude models stay with Anthropic", () => {
	const routes = setHaikuRoute(createRoutesWithOllama(), { providerId: "ollama", model: "qwen3" });
	const target = findLocalTarget(routes, "claude-haiku-5-5");
	assert.deepEqual([target.provider.id, target.model], ["ollama", "qwen3"]);
	assert.equal(findLocalTarget(routes, "claude-opus-5-5"), undefined);
	assert.equal(findLocalTarget(createRoutesWithOllama(), "claude-haiku-5-5"), undefined);
	assert.equal(findLocalTarget(routes, "Qwen4").provider.id, "omlx");
});

test("the haiku route survives saving, needs a local model and goes with its provider", () => {
	const routes = setHaikuRoute(createRoutesWithOllama(), { providerId: "ollama", model: "qwen3" });
	assert.deepEqual(parseProviderRoutes(serialiseProviderRoutes(routes)).haikuRoute, { providerId: "ollama", model: "qwen3" });
	assert.deepEqual(listRoutedProviders(routes).map((provider) => provider.id), ["omlx", "ollama"]);
	assert.equal(removeProvider(routes, "ollama").haikuRoute, undefined);
	assert.equal(setHaikuRoute(routes, undefined).haikuRoute, undefined);
	assert.throws(() => setHaikuRoute(routes, { providerId: "ollama", model: "claude-haiku-5-5" }), /Anthropic/);
	assert.throws(() => setHaikuRoute(routes, { providerId: "gone", model: "m" }), /nie ma providera/);
});
