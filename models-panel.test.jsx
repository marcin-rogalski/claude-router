import assert from "node:assert/strict";
import { mockHost, mount, test } from "orca/testing";
import * as panel from "./models-panel.jsx";

const providerKinds = [
	{ kind: "omlx", name: "oMLX", baseUrl: "http://127.0.0.1:8099", apiKeySource: "omlx-settings" },
	{ kind: "lmstudio", name: "LM Studio", baseUrl: "http://127.0.0.1:1234", apiKeySource: "routes" },
	{ kind: "ollama", name: "Ollama", baseUrl: "http://127.0.0.1:11434", apiKeySource: "routes" },
	{ kind: "compatible", name: "Inny zgodny z Anthropic", baseUrl: "", apiKeySource: "routes" },
];
const omlx = { id: "omlx", name: "oMLX", kind: "omlx", baseUrl: "http://127.0.0.1:8099", isDefault: true, apiKeySource: "omlx" };
const ollama = { id: "ollama", name: "Ollama", kind: "ollama", baseUrl: "http://127.0.0.1:11434", isDefault: false, apiKeySource: "none" };
const glimmer = { model: "Muse-Glimmer", label: "Glimmer 1.5 (lokalny)", providerId: "omlx", providerName: "oMLX" };
const gemma = { model: "gemma4:31b", label: "gemma4:31b (Ollama)", providerId: "ollama", providerName: "Ollama" };

function createWorkerStub({ isOllamaUp = true, isRestartPending = false, failingRequest, orcaHaikuModel = null } = {}) {
	const requests = [];
	const state = { providers: [omlx, ollama], pinnedModels: [glimmer, gemma], isRestartPending, haikuRoute: { providerId: "omlx", model: "Qwen4-35B-A3B-oQ6e-mtp" } };
	const getConfig = () => ({ ...state, providerKinds, orcaHaikuModel });
	const catalogs = () => [
		{
			providerId: "omlx",
			isReachable: true,
			models: [
				{ id: "Muse-Glimmer", canChat: true },
				{ id: "Qwen4-35B-A3B-oQ6e-mtp", canChat: true },
				{ id: "whisper-large-v3", canChat: false },
			],
		},
		isOllamaUp
			? { providerId: "ollama", isReachable: true, models: [{ id: "gemma4:31b", canChat: true }, { id: "qwen3-coder:30b", canChat: true }] }
			: { providerId: "ollama", isReachable: false, error: "Ollama nie odpowiada pod http://127.0.0.1:11434 (ECONNREFUSED)", models: [] },
	];
	const handlers = {
		"models.list": () => ({ ...getConfig(), catalogs: catalogs(), refreshedAtMs: Date.now() }),
		"models.pin": ({ providerId, model }) => {
			const provider = state.providers.find((candidate) => candidate.id === providerId);
			state.pinnedModels = [...state.pinnedModels, { model, label: model, providerId, providerName: provider.name }];
			return getConfig();
		},
		"models.unpin": ({ model }) => {
			state.pinnedModels = state.pinnedModels.filter((pinned) => pinned.model !== model);
			return getConfig();
		},
		"providers.check": () => ({ modelCount: 4 }),
		"providers.add": ({ kind, name, baseUrl }) => {
			state.providers = [...state.providers, { id: `${kind}-2`, name, kind, baseUrl, isDefault: false, apiKeySource: "none" }];
			return getConfig();
		},
		"providers.remove": ({ providerId }) => {
			state.providers = state.providers.filter((provider) => provider.id !== providerId);
			state.pinnedModels = state.pinnedModels.filter((pinned) => pinned.providerId !== providerId);
			return getConfig();
		},
		"providers.setDefault": ({ providerId }) => {
			state.providers = state.providers.map((provider) => ({ ...provider, isDefault: provider.id === providerId }));
			return getConfig();
		},
		"haiku.set": ({ providerId, model }) => {
			state.haikuRoute = model ? { providerId, model } : null;
			return getConfig();
		},
		"router.restart": () => {
			state.isRestartPending = false;
			return getConfig();
		},
	};
	const host = mockHost({
		requests: Object.fromEntries(
			Object.entries(handlers).map(([name, handler]) => [
				name,
				(input) => {
					requests.push({ name, input });
					if (name === failingRequest) throw new Error("Nie mogę zapisać ~/.claude/settings.json: EACCES");
					return handler(input);
				},
			]),
		),
	});
	return { host, requests };
}

async function runWithPanel(stubOptions, body) {
	const stub = createWorkerStub(stubOptions);
	const view = await mount(panel, { host: stub.host });
	try {
		await body({ view, requests: stub.requests });
		assert.deepEqual(view.errors, []);
		assert.deepEqual(view.warnings, []);
	} finally {
		await view.unmount();
	}
}

const namesOf = (requests) => requests.map((request) => request.name);

test("pinned models come first, then the rest grouped by provider", async () => {
	await runWithPanel({}, async ({ view }) => {
		assert.ok(view.find({ text: "Przypięte · 2" }));
		assert.ok(view.find({ text: "Dostępne · 2" }));
		assert.ok(view.find({ label: "Odepnij Muse-Glimmer" }));
		assert.ok(view.find({ label: "Przypnij qwen3-coder:30b" }));
		assert.equal(view.find({ label: "Przypnij Muse-Glimmer" }), null);
	});
});

test("the haiku model carries a haiku badge", async () => {
	await runWithPanel({}, async ({ view }) => {
		assert.ok(view.find({ type: "Badge", text: "haiku" }));
	});
});

test("choosing a haiku model sends it with its provider and Claude Haiku clears it", async () => {
	await runWithPanel({}, async ({ view, requests }) => {
		assert.equal(view.valueOf({ label: "Haiku" }), "omlx|Qwen4-35B-A3B-oQ6e-mtp");
		await view.select({ label: "Haiku" }, "ollama|gemma4:31b");
		assert.deepEqual(requests.at(-1), { name: "haiku.set", input: { providerId: "ollama", model: "gemma4:31b" } });
		assert.ok(view.find({ type: "Badge", text: "haiku" }));
		await view.select({ label: "Haiku" }, "claude");
		assert.deepEqual(requests.at(-1), { name: "haiku.set", input: {} });
		assert.equal(view.find({ type: "Badge", text: "haiku" }), null);
	});
});

test("a haiku model set by Orca is named, with what to change to use the panel's choice", async () => {
	await runWithPanel({ orcaHaikuModel: "Qwen4-35B-A3B-oQ6e-mtp" }, async ({ view }) => {
		assert.ok(view.find({ type: "Callout", text: /Haiku ustawia teraz Orca: Qwen4-35B-A3B-oQ6e-mtp.*ANTHROPIC_DEFAULT_HAIKU_MODEL/s }));
	});
	await runWithPanel({}, async ({ view }) => {
		assert.equal(view.find({ type: "Callout", text: /Haiku ustawia teraz Orca/ }), null);
	});
});

test("models that cannot chat sit apart and cannot be pinned", async () => {
	await runWithPanel({}, async ({ view }) => {
		assert.ok(view.find({ type: "Collapsible", text: /Bez czatu: mowa, embedding · 1/ }));
		assert.equal(view.find({ label: "Przypnij whisper-large-v3" }), null);
	});
});

test("pinning a model sends it with its provider and moves it to the pinned section", async () => {
	await runWithPanel({}, async ({ view, requests }) => {
		await view.press({ label: "Przypnij qwen3-coder:30b" });
		assert.deepEqual(requests.at(-1), { name: "models.pin", input: { providerId: "ollama", model: "qwen3-coder:30b" } });
		assert.ok(view.find({ label: "Odepnij qwen3-coder:30b" }));
		assert.ok(view.find({ text: "Przypięte · 3" }));
	});
});

test("unpinning a model asks the worker and returns it to the available list", async () => {
	await runWithPanel({}, async ({ view, requests }) => {
		await view.press({ label: "Odepnij gemma4:31b" });
		assert.deepEqual(requests.at(-1), { name: "models.unpin", input: { model: "gemma4:31b" } });
		assert.ok(view.find({ label: "Przypnij gemma4:31b" }));
	});
});

test("a failed pin shows the reason", async () => {
	await runWithPanel({ failingRequest: "models.pin" }, async ({ view }) => {
		await view.press({ label: "Przypnij qwen3-coder:30b" });
		assert.ok(view.find({ type: "Callout", text: /Nie udało się przypiąć qwen3-coder:30b.*EACCES/s }));
	});
});

test("a provider that does not answer is named with its reason and its pinned model stays", async () => {
	await runWithPanel({ isOllamaUp: false }, async ({ view }) => {
		assert.ok(view.find({ type: "Callout", text: /Ollama nie odpowiada.*ECONNREFUSED/s }));
		assert.ok(view.find({ label: "Odepnij gemma4:31b" }));
		assert.ok(view.find({ text: "Ollama · nie odpowiada" }));
	});
});

test("search filters the pinned and the available models", async () => {
	await runWithPanel({}, async ({ view }) => {
		await view.type({ label: "Szukaj modelu" }, "qwen");
		assert.ok(view.find({ text: "Przypięte · 0" }));
		assert.ok(view.find({ text: "Dostępne · 2" }));
		assert.equal(view.find({ label: "Przypnij gemma4:31b" }), null);
	});
});

test("the providers tab shows each provider and the default one cannot be removed", async () => {
	await runWithPanel({}, async ({ view }) => {
		await view.select({ label: "Widok panelu" }, "providers");
		assert.ok(view.find({ type: "Badge", text: "domyślny" }));
		assert.equal(view.find({ label: "Usuń oMLX" }).props.disabled, true);
		assert.ok(view.find({ text: /odpowiada · 2 modele · bez klucza/ }));
	});
});

test("removing a provider with pinned models asks first and then refreshes the list", async () => {
	await runWithPanel({}, async ({ view, requests }) => {
		await view.select({ label: "Widok panelu" }, "providers");
		await view.press({ label: "Usuń Ollama" });
		assert.ok(view.find({ type: "Callout", text: /Odepnie też z \/model: gemma4:31b/ }));
		assert.equal(namesOf(requests).includes("providers.remove"), false);
		await view.press({ text: "Usuń i odepnij" });
		assert.deepEqual(requests.find((request) => request.name === "providers.remove").input, { providerId: "ollama" });
		assert.equal(namesOf(requests).at(-1), "models.list");
		assert.equal(view.find({ label: "Usuń Ollama" }), null);
	});
});

test("another provider can become the default", async () => {
	await runWithPanel({}, async ({ view, requests }) => {
		await view.select({ label: "Widok panelu" }, "providers");
		await view.press({ label: "Ustaw Ollama jako domyślny" });
		assert.deepEqual(requests.at(-1), { name: "providers.setDefault", input: { providerId: "ollama" } });
		assert.equal(view.find({ label: "Usuń oMLX" }).props.disabled, false);
	});
});

test("a new provider is checked and added with the kind's address filled in", async () => {
	await runWithPanel({}, async ({ view, requests }) => {
		await view.select({ label: "Widok panelu" }, "providers");
		await view.toggle({ type: "Collapsible", text: /Nowy provider/ });
		await view.select({ label: "Rodzaj" }, "ollama");
		assert.equal(view.valueOf({ label: "Adres" }), "http://127.0.0.1:11434");
		assert.equal(view.valueOf({ label: "Nazwa" }), "Ollama 2");
		await view.type({ label: "Adres" }, "http://192.168.1.20:11434", { replace: true });
		await view.press({ text: "Sprawdź połączenie" });
		assert.ok(view.find({ text: "połączenie działa · 4 modele" }));
		await view.press({ text: "Dodaj" });
		const added = requests.find((request) => request.name === "providers.add").input;
		assert.deepEqual(added, { kind: "ollama", name: "Ollama 2", baseUrl: "http://192.168.1.20:11434", apiKey: "" });
		assert.ok(view.find({ label: "Usuń Ollama 2" }));
	});
});

test("oMLX takes its key from its own settings, so the form asks for none", async () => {
	await runWithPanel({}, async ({ view }) => {
		await view.select({ label: "Widok panelu" }, "providers");
		await view.toggle({ type: "Collapsible", text: /Nowy provider/ });
		await view.select({ label: "Rodzaj" }, "omlx");
		assert.equal(view.find({ label: "Klucz API" }), null);
		await view.select({ label: "Rodzaj" }, "lmstudio");
		assert.ok(view.find({ label: "Klucz API" }));
	});
});

test("a pending router restart is offered and the callout goes once it is done", async () => {
	await runWithPanel({ isRestartPending: true }, async ({ view, requests }) => {
		assert.ok(view.find({ type: "Callout", text: /Nowa wersja routera nie działa jeszcze/ }));
		await view.press({ text: "Uruchom ponownie" });
		assert.equal(namesOf(requests).at(-1), "router.restart");
		assert.equal(view.find({ type: "Callout", text: /Nowa wersja routera/ }), null);
	});
});

test("the panel refreshes as soon as it comes back into view", async () => {
	await runWithPanel({}, async ({ view, requests }) => {
		await view.setVisible(false);
		await new Promise((resolve) => setTimeout(resolve, 1200));
		const countWhileHidden = namesOf(requests).filter((name) => name === "models.list").length;
		await view.setVisible(true);
		await new Promise((resolve) => setTimeout(resolve, 1200));
		await view.settled();
		assert.equal(namesOf(requests).filter((name) => name === "models.list").length, countWhileHidden + 1);
	});
});
