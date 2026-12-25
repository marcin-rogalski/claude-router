import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
	addModelRoute,
	addProvider,
	assertNewProviderKeyIsTyped,
	assertStoredKeyStaysAtAddress,
	createDefaultProviderRoutes,
	findLocalTarget,
	findProviderApiKey,
	getProvider,
	getProviderForModel,
	hasPhotoConsent,
	isClaudeModel,
	listModelsRoutedTo,
	listRoutedProviders,
	parseProviderRoutes,
	removeModelRoute,
	removeProvider,
	serialiseImageSettings,
	serialiseProviderRoutes,
	setDefaultProvider,
	setHaikuRoute,
	updateProvider,
} from "./providers.mjs";
import { pinImageModel } from "./image-settings.mjs";

function createHomeDir({ hasOmlx }) {
	const homeDir = mkdtempSync(join(tmpdir(), "providers-home-"));
	if (hasOmlx) {
		mkdirSync(join(homeDir, ".omlx"));
		writeFileSync(join(homeDir, ".omlx", "settings.json"), JSON.stringify({ auth: { api_key: "test-key" } }));
	}
	return homeDir;
}

function createRoutesWithOmlx() {
	return createDefaultProviderRoutes(createHomeDir({ hasOmlx: true }));
}

function createRoutesWithOllama() {
	return addProvider(createRoutesWithOmlx(), { kind: "ollama", name: "Ollama", baseUrl: "http://127.0.0.1:11434/" });
}

test("a Mac with oMLX starts with oMLX as the only and default provider", () => {
	const routes = createRoutesWithOmlx();
	assert.deepEqual([routes.providers.map((provider) => provider.id), routes.defaultProviderId], [["omlx"], "omlx"]);
});

test("a Mac without oMLX starts with no provider, and a first added provider becomes the default", () => {
	const routes = createDefaultProviderRoutes(createHomeDir({ hasOmlx: false }));
	assert.deepEqual([routes.providers, routes.defaultProviderId], [[], undefined]);
	assert.throws(() => getProviderForModel(routes, "Qwen4"), { code: "modelHasNoProvider" });
	assert.deepEqual(listRoutedProviders(routes), []);
	const added = addProvider(routes, { kind: "ollama", name: "Ollama", baseUrl: "http://127.0.0.1:11434" });
	assert.equal(added.defaultProviderId, "ollama");
	assert.equal(parseProviderRoutes(serialiseProviderRoutes(routes)).providers.length, 0);
});

test("with no routes file every local model goes to oMLX", () => {
	assert.equal(getProviderForModel(createRoutesWithOmlx(), "Qwen4-35B-A3B-oQ6e-mtp").id, "omlx");
});

test("a pinned model goes to its provider and an unpinned one to the default", () => {
	const routes = addModelRoute(createRoutesWithOllama(), { providerId: "ollama", model: "gemma4:31b" });
	assert.equal(getProviderForModel(routes, "gemma4:31b").baseUrl, "http://127.0.0.1:11434");
	assert.equal(getProviderForModel(routes, "Qwen4").id, "omlx");
});

test("a model routed to a provider that is gone goes to no other provider", () => {
	const routes = { ...createRoutesWithOmlx(), providerIdsByModel: { m: "removed" } };
	assert.throws(() => getProviderForModel(routes, "m"), { code: "noSuchProvider" });
});

test("saved routes read back the same", () => {
	const routes = addModelRoute(createRoutesWithOllama(), { providerId: "ollama", model: "qwen3" });
	assert.deepEqual(parseProviderRoutes(serialiseProviderRoutes(routes)), routes);
});

test("a default provider that is not in the list is not replaced by another", () => {
	const routes = parseProviderRoutes(JSON.stringify({ ...createRoutesWithOllama(), defaultProviderId: "gone" }));
	assert.equal(routes.defaultProviderId, undefined);
	assert.throws(() => getProviderForModel(routes, "m"), { code: "modelHasNoProvider" });
	const withoutDefault = parseProviderRoutes(JSON.stringify({ ...createRoutesWithOllama(), defaultProviderId: undefined }));
	assert.equal(withoutDefault.defaultProviderId, "omlx", "a file that names no default means the first provider");
});

test("providers of an unknown kind are dropped when read", () => {
	const text = JSON.stringify({ providers: [{ id: "x", name: "X", kind: "vllm", baseUrl: "http://h" }], providerIdsByModel: {} });
	assert.deepEqual(parseProviderRoutes(text).providers, []);
	assert.throws(() => parseProviderRoutes("{ broken"));
});

test("a second provider of the same kind gets its own id", () => {
	const routes = addProvider(createRoutesWithOllama(), { kind: "ollama", name: "Ollama (Studio)", baseUrl: "http://192.0.2.10:11434" });
	assert.deepEqual(routes.providers.map((provider) => provider.id), ["omlx", "ollama", "ollama-2"]);
});

test("an address with a login in it is refused, and the error does not repeat it", () => {
	for (const baseUrl of ["http://user:secret@h:1", "http://user@h:1", "http://:secret@h:1"]) {
		assert.throws(() => addProvider(createRoutesWithOmlx(), { kind: "ollama", name: "O", baseUrl }), (error) => error.code === "addressHasLogin" && !error.message.includes("secret"));
	}
});

test("a provider needs a unique name and an http address", () => {
	assert.throws(() => addProvider(createRoutesWithOllama(), { kind: "ollama", name: "Ollama", baseUrl: "http://h:1" }), { code: "nameTaken" });
	assert.throws(() => addProvider(createRoutesWithOmlx(), { kind: "ollama", name: "O", baseUrl: "localhost" }), { code: "invalidAddress" });
	assert.throws(() => addProvider(createRoutesWithOmlx(), { kind: "vllm", name: "V", baseUrl: "http://h" }), { code: "noSuchKind" });
});

test("a typed API key is trimmed and kept, for oMLX too", () => {
	const lmstudio = addProvider(createRoutesWithOmlx(), { kind: "lmstudio", name: "LM", baseUrl: "http://h:1", apiKey: " k " });
	assert.equal(getProvider(lmstudio, "lmstudio").apiKey, "k");
	const omlx = addProvider(createRoutesWithOmlx(), { kind: "omlx", name: "oMLX 2", baseUrl: "http://h:2", apiKey: "k" });
	assert.equal(getProvider(omlx, "omlx-2").apiKey, "k");
});

test("a new oMLX provider away from this Mac is refused without a typed key", () => {
	const routes = createRoutesWithOllama();
	for (const baseUrl of ["http://192.0.2.10:8099", "http://studio.local:8099", "https://omlx.example"]) {
		assert.throws(() => addProvider(routes, { kind: "omlx", name: "oMLX 2", baseUrl, apiKey: "  " }), { code: "remoteOmlxNeedsKey" });
		assert.throws(() => assertNewProviderKeyIsTyped({ kind: "omlx", baseUrl }), { code: "remoteOmlxNeedsKey" });
	}
	assert.equal(getProvider(addProvider(routes, { kind: "omlx", name: "oMLX 2", baseUrl: "http://192.0.2.10:8099", apiKey: "typed" }), "omlx-2").apiKey, "typed");
});

test("a new oMLX provider on this Mac needs no key, and other kinds never did", () => {
	const routes = createRoutesWithOllama();
	for (const baseUrl of ["http://127.0.0.1:8100", "http://localhost:8100", "http://[::1]:8100"]) {
		assert.equal(getProvider(addProvider(routes, { kind: "omlx", name: "oMLX 2", baseUrl }), "omlx-2").apiKey, undefined);
	}
	assert.equal(getProvider(addProvider(routes, { kind: "lmstudio", name: "LM", baseUrl: "http://192.0.2.10:1234" }), "lmstudio").baseUrl, "http://192.0.2.10:1234");
});

test("updating a provider changes its name and address and keeps its id, kind and routes", () => {
	const routes = addModelRoute(createRoutesWithOllama(), { providerId: "ollama", model: "qwen3" });
	const updated = updateProvider(routes, { providerId: "ollama", name: "Ollama (Studio)", baseUrl: "http://192.0.2.10:11434/" });
	assert.deepEqual(getProvider(updated, "ollama"), { id: "ollama", name: "Ollama (Studio)", kind: "ollama", baseUrl: "http://192.0.2.10:11434" });
	assert.deepEqual(listModelsRoutedTo(updated, "ollama"), ["qwen3"]);
	assert.equal(updated.defaultProviderId, routes.defaultProviderId);
});

test("updating a provider validates like adding one, and its own name is not a duplicate", () => {
	const routes = createRoutesWithOllama();
	assert.equal(getProvider(updateProvider(routes, { providerId: "ollama", name: "Ollama", baseUrl: "http://h:2" }), "ollama").baseUrl, "http://h:2");
	assert.throws(() => updateProvider(routes, { providerId: "ollama", name: routes.providers[0].name, baseUrl: "http://h:1" }), { code: "nameTaken" });
	assert.throws(() => updateProvider(routes, { providerId: "ollama", name: "O", baseUrl: "localhost" }), { code: "invalidAddress" });
	assert.throws(() => updateProvider(routes, { providerId: "missing", name: "O", baseUrl: "http://h" }), { code: "noSuchProvider" });
});

test("an empty key keeps the stored key and a new key replaces it", () => {
	const routes = addProvider(createRoutesWithOmlx(), { kind: "lmstudio", name: "LM", baseUrl: "http://h:1", apiKey: "old" });
	const kept = updateProvider(routes, { providerId: "lmstudio", name: "LM", baseUrl: "http://h:1", apiKey: "  " });
	assert.equal(getProvider(kept, "lmstudio").apiKey, "old");
	const replaced = updateProvider(routes, { providerId: "lmstudio", name: "LM", baseUrl: "http://h:1", apiKey: " new " });
	assert.equal(getProvider(replaced, "lmstudio").apiKey, "new");
});

const keyedRoutes = () => addProvider(createRoutesWithOmlx(), { kind: "lmstudio", name: "LM", baseUrl: "http://h:1", apiKey: "old" });

test("a saved key does not follow a new address: updating without a typed key is refused", () => {
	const routes = keyedRoutes();
	for (const baseUrl of ["http://h:2", "http://other:1", "http://127.0.0.1:1234"]) {
		assert.throws(() => updateProvider(routes, { providerId: "lmstudio", name: "LM", baseUrl, apiKey: "" }), { code: "addressMovedKey" });
		assert.throws(() => assertStoredKeyStaysAtAddress(getProvider(routes, "lmstudio"), { baseUrl, apiKey: "  " }), { code: "addressMovedKey" });
	}
});

test("a typed key moves a provider to a new address and replaces the saved key", () => {
	const moved = updateProvider(keyedRoutes(), { providerId: "lmstudio", name: "LM", baseUrl: "http://h:2", apiKey: "typed" });
	assert.deepEqual([getProvider(moved, "lmstudio").baseUrl, getProvider(moved, "lmstudio").apiKey], ["http://h:2", "typed"]);
});

test("a provider with no key moves to a new address without one", () => {
	const routes = createRoutesWithOllama();
	assert.equal(getProvider(updateProvider(routes, { providerId: "ollama", name: "Ollama", baseUrl: "http://h:2", apiKey: "" }), "ollama").baseUrl, "http://h:2");
});

test("the oMLX settings key stays on this Mac: another loopback address is fine, another host needs a typed key", () => {
	const routes = createRoutesWithOmlx();
	assert.equal(getProvider(updateProvider(routes, { providerId: "omlx", name: "oMLX", baseUrl: "http://localhost:8000", apiKey: "" }), "omlx").baseUrl, "http://localhost:8000");
	assert.equal(getProvider(updateProvider(routes, { providerId: "omlx", name: "oMLX", baseUrl: "http://[::1]:8000", apiKey: "" }), "omlx").baseUrl, "http://[::1]:8000");
	assert.throws(() => updateProvider(routes, { providerId: "omlx", name: "oMLX", baseUrl: "http://192.0.2.10:8000", apiKey: "" }), { code: "addressMovedKey" });
	const typed = updateProvider(routes, { providerId: "omlx", name: "oMLX", baseUrl: "http://192.0.2.10:8000", apiKey: "remote-key" });
	assert.equal(findProviderApiKey(getProvider(typed, "omlx"), "/nowhere"), "remote-key");
});

test("removing a provider drops its routes and refuses the default", () => {
	const routes = addModelRoute(createRoutesWithOllama(), { providerId: "ollama", model: "qwen3" });
	assert.deepEqual(listModelsRoutedTo(routes, "ollama"), ["qwen3"]);
	const removed = removeProvider(routes, "ollama");
	assert.deepEqual([removed.providers.map((provider) => provider.id), removed.providerIdsByModel], [["omlx"], {}]);
	assert.throws(() => removeProvider(routes, "omlx"), { code: "cannotRemoveDefault" });
});

test("a new default provider receives the unpinned models", () => {
	const routes = setDefaultProvider(createRoutesWithOllama(), "ollama");
	assert.equal(getProviderForModel(routes, "anything").id, "ollama");
	assert.throws(() => setDefaultProvider(routes, "gone"), { code: "noSuchProvider" });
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
	assert.throws(() => setHaikuRoute(routes, { providerId: "ollama", model: "claude-haiku-5-5" }), { code: "haikuIsClaude" });
	assert.throws(() => setHaikuRoute(routes, { providerId: "gone", model: "m" }), { code: "noSuchProvider" });
});

test("the image settings survive saving, and a provider's image models go with it", () => {
	const pinned = { providerId: "ollama", model: "painter", steps: 12 };
	const routes = createRoutesWithOllama();
	const changed = { ...routes, imageSettings: { ...pinImageModel(routes.imageSettings, pinned), defaultSize: "1024x1024" } };
	assert.deepEqual(parseProviderRoutes(serialiseProviderRoutes(changed), JSON.parse(serialiseImageSettings(changed.imageSettings))).imageSettings, changed.imageSettings);
	const { pinnedModels, defaultModel, defaultSize } = removeProvider(changed, "ollama").imageSettings;
	assert.deepEqual([pinnedModels, defaultModel, defaultSize], [[], undefined, "1024x1024"]);
});

test("agents may send photos to a provider only after the owner allows it, and only while its address stays the same", () => {
	const studio = { kind: "ollama", name: "Studio", baseUrl: "http://192.0.2.10:11434/" };
	const hasConsent = (routes) => hasPhotoConsent(getProvider(parseProviderRoutes(serialiseProviderRoutes(routes)), "ollama"));
	const update = (routes, changes) => updateProvider(routes, { ...studio, providerId: "ollama", ...changes });
	const refused = addProvider(createRoutesWithOmlx(), studio);
	assert.equal(hasConsent(refused), false);
	assert.equal(hasConsent(addProvider(createRoutesWithOmlx(), { ...studio, canAgentsSendPhotos: true })), true);
	const allowed = update(refused, { canAgentsSendPhotos: true });
	assert.equal(hasConsent(allowed), true);
	assert.equal(hasConsent(update(allowed, { name: "Studio M3" })), true, "a change that says nothing about photos keeps the choice");
	assert.equal(hasConsent(update(allowed, { canAgentsSendPhotos: false })), false);
	const moved = update(allowed, { baseUrl: "http://192.0.2.11:11434" });
	assert.equal(hasConsent(moved), false);
	assert.equal(hasConsent(update(moved, {})), false, "moving back does not bring it back");
});

test("a new address written into the routes file by hand has no consent for photos", () => {
	const routes = addProvider(createRoutesWithOmlx(), { kind: "ollama", name: "Studio", baseUrl: "http://192.0.2.10:11434", canAgentsSendPhotos: true });
	const movedText = serialiseProviderRoutes(routes).replace('"baseUrl": "http://192.0.2.10:11434"', '"baseUrl": "http://192.0.2.11:11434"');
	const moved = parseProviderRoutes(movedText);
	assert.equal(getProvider(moved, "ollama").baseUrl, "http://192.0.2.11:11434");
	assert.equal(hasPhotoConsent(getProvider(moved, "ollama")), false);
	assert.equal(serialiseProviderRoutes(moved).includes("192.0.2.10"), false);
	for (const photoConsentBaseUrl of [true, "", null, ["http://192.0.2.10:11434"]]) {
		const text = JSON.stringify({ providers: [{ id: "ollama", kind: "ollama", baseUrl: "http://192.0.2.10:11434", photoConsentBaseUrl }] });
		assert.equal(hasPhotoConsent(parseProviderRoutes(text).providers[0]), false);
	}
});
