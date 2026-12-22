import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { mockHost, mountWorker, test } from "orca/testing";
import { getOrcaProfileDatabasePath } from "./haiku-model.mjs";
import { createLaunchAgentPlist } from "./launch-agent.mjs";
import { getRouterPaths, startRouterPlugin } from "./router-plugin.mjs";
import { runtimeFileNames } from "./runtime-files.mjs";

const sourceDir = fileURLToPath(new URL("./runtime/", import.meta.url));
const nodePath = "/opt/node/bin/node";

function createHome({ hasPlist = true, isHookRegistered = true } = {}) {
	const homeDir = mkdtempSync(join(tmpdir(), "router-plugin-home-"));
	const paths = getRouterPaths(homeDir);
	if (hasPlist) {
		mkdirSync(join(homeDir, "Library", "LaunchAgents"), { recursive: true });
		writeFileSync(paths.plistPath, createLaunchAgentPlist({ nodePath, routerPath: paths.routerPath, logPath: paths.logPath }));
	}
	mkdirSync(join(homeDir, ".claude"), { recursive: true });
	const command = isHookRegistered ? `${nodePath} ${paths.hookPath}` : "true";
	writeFileSync(paths.claudeSettingsPath, JSON.stringify({ hooks: { PreToolUse: [{ hooks: [{ type: "command", command }] }] } }));
	mkdirSync(join(homeDir, ".omlx"));
	writeFileSync(join(homeDir, ".omlx", "settings.json"), JSON.stringify({ auth: { api_key: "omlx-test-key" } }));
	return { homeDir, paths };
}

function saveOrcaHaikuModel(homeDir, model) {
	const databasePath = getOrcaProfileDatabasePath(homeDir);
	mkdirSync(dirname(databasePath), { recursive: true });
	const database = new DatabaseSync(databasePath);
	database.exec("CREATE TABLE profile_state_documents (domain TEXT PRIMARY KEY, payload TEXT)");
	const settings = { agentDefaultEnv: { claude: { ANTHROPIC_DEFAULT_HAIKU_MODEL: model } } };
	database.prepare("INSERT INTO profile_state_documents (domain, payload) VALUES (?, ?)").run("settings", JSON.stringify(settings));
	database.close();
}

const connectionRefused = () => Object.assign(new Error("fetch failed"), { cause: { code: "ECONNREFUSED" } });

function createFetch({ isRouterUp = true, isOllamaUp = true } = {}) {
	return async (url) => {
		if (url.startsWith("http://127.0.0.1:11434/")) {
			if (!isOllamaUp) throw connectionRefused();
			return Response.json({ data: [{ id: "qwen3" }, { id: "gemma4:31b" }] });
		}
		if (url === "http://127.0.0.1:8099/v1/models") return Response.json({ data: [{ id: "Qwen4-35B-A3B-oQ6e-mtp" }, { id: "whisper" }] });
		if (url === "http://127.0.0.1:8099/admin/api/login") return new Response("{}", { headers: { "set-cookie": "session=1" } });
		if (url === "http://127.0.0.1:8099/admin/api/models") return Response.json({ models: [{ id: "whisper", engine_type: "audio_stt" }] });
		if (!isRouterUp) throw connectionRefused();
		if (url.endsWith("/health")) return Response.json({ isHealthy: true, omlx: { port: 8099, isReachable: true } });
		return new Response(null, { status: 204 });
	};
}

async function runWithRouterPlugin(homeDir, options, body) {
	const mounted = await mountRouterPlugin(homeDir, options);
	try {
		await body(mounted);
	} finally {
		await mounted.worker.deactivate();
	}
}

function createHost(settings = { nodePath: "" }) {
	return mockHost({ capabilities: ["settings:own", "storage:own"], settings });
}

async function mountRouterPlugin(homeDir, { fetch = createFetch(), host = createHost() } = {}) {
	const launchctlRuns = [];
	const runFile = async (file, args) => {
		launchctlRuns.push(args.join(" "));
	};
	let stop;
	const module = {
		default: async (orca) => {
			stop = await startRouterPlugin(orca, { homeDir, sourceDir, userId: 501, runFile, fetch, wait: async () => {}, getNowMs: () => 0 });
		},
		deactivate: () => stop?.(),
	};
	const worker = await mountWorker(module, { host, commands: ["restart-router"] });
	return { worker, host, launchctlRuns };
}

function getLastHealthItem(host) {
	return host.callsOf("statusBar.update").filter((params) => params.id === "router-health").at(-1);
}

test("activation deploys the bundled runtime files into the router folder", async () => {
	const { homeDir, paths } = createHome();
	await runWithRouterPlugin(homeDir, {}, async () => {
		for (const fileName of runtimeFileNames) {
			assert.equal(readFileSync(join(paths.runtimeDir, fileName), "utf8"), readFileSync(join(sourceDir, fileName), "utf8"));
		}
	});
});

test("a first deploy over a running router asks for a restart and does not restart it", async () => {
	const { homeDir } = createHome();
	await runWithRouterPlugin(homeDir, {}, async ({ worker, host, launchctlRuns }) => {
		assert.deepEqual(launchctlRuns, []);
		assert.match(getLastHealthItem(host).tooltip, /uruchom router ponownie/);
		assert.deepEqual(worker.refusals, []);
	});
});

test("a pending restart survives Orca stopping and starting the worker", async () => {
	const { homeDir } = createHome();
	const host = createHost();
	await runWithRouterPlugin(homeDir, { host }, async () => {});
	const callCount = host.callsOf("statusBar.update").length;
	await runWithRouterPlugin(homeDir, { host }, async () => {
		const healthItem = host.callsOf("statusBar.update").slice(callCount).find((params) => params.id === "router-health");
		assert.match(healthItem.tooltip, /uruchom router ponownie/);
	});
});

test("after a restart the next activation shows a green router", async () => {
	const { homeDir } = createHome();
	const host = createHost();
	await runWithRouterPlugin(homeDir, { host }, async ({ worker }) => {
		await worker.command("restart-router");
	});
	await runWithRouterPlugin(homeDir, { host }, async () => {
		assert.equal(getLastHealthItem(host).tone, "success");
	});
});

test("the plist keeps the node path launchd already used", async () => {
	const { homeDir, paths } = createHome();
	const plistBefore = readFileSync(paths.plistPath, "utf8");
	await runWithRouterPlugin(homeDir, {}, async () => {
		assert.equal(readFileSync(paths.plistPath, "utf8"), plistBefore);
	});
});

test("a node path set in the plugin settings replaces the one in the plist", async () => {
	const { homeDir, paths } = createHome();
	await runWithRouterPlugin(homeDir, { host: createHost({ nodePath: "/usr/local/bin/node" }) }, async () => {
		assert.match(readFileSync(paths.plistPath, "utf8"), /<string>\/usr\/local\/bin\/node<\/string>/);
	});
});

test("without a plist or a node path setting the plugin warns and writes no plist", async () => {
	const { homeDir, paths } = createHome({ hasPlist: false });
	await runWithRouterPlugin(homeDir, {}, async ({ host }) => {
		assert.throws(() => readFileSync(paths.plistPath));
		assert.match(getLastHealthItem(host).tooltip, /Brak ścieżki do node/);
	});
});

test("an approval hook missing from Claude settings is named in the health tooltip", async () => {
	const { homeDir } = createHome({ isHookRegistered: false });
	await runWithRouterPlugin(homeDir, {}, async ({ host }) => {
		assert.match(getLastHealthItem(host).tooltip, /Hak oceny/);
	});
});

test("an unreachable router is started through launchd", async () => {
	const { homeDir } = createHome();
	await runWithRouterPlugin(homeDir, { fetch: createFetch({ isRouterUp: false }) }, async ({ host, launchctlRuns }) => {
		assert.equal(getLastHealthItem(host).tone, "danger");
		assert.deepEqual(launchctlRuns, ["kickstart gui/501/com.marcinrogalski.claude-router"]);
	});
});

test("the restart command reloads the router and clears the pending restart", async () => {
	const { homeDir, paths } = createHome();
	await runWithRouterPlugin(homeDir, {}, async ({ worker, host, launchctlRuns }) => {
		const message = await worker.command("restart-router");
		assert.match(message, /uruchomiony ponownie/);
		assert.deepEqual(launchctlRuns, ["bootout gui/501/com.marcinrogalski.claude-router", `bootstrap gui/501 ${paths.plistPath}`]);
		assert.equal(getLastHealthItem(host).tone, "success");
	});
});

const ollamaInput = { kind: "ollama", name: "Ollama", baseUrl: "http://127.0.0.1:11434" };

function readRoutes(paths) {
	return JSON.parse(readFileSync(paths.providerRoutesPath, "utf8"));
}

test("the model list names each provider's models, the pinned ones and the haiku model", async () => {
	const { homeDir, paths } = createHome();
	writeFileSync(paths.claudeSettingsPath, JSON.stringify({ modelPicker: { options: [{ model: "Muse-Glimmer", label: "Glimmer" }] } }));
	saveOrcaHaikuModel(homeDir, "Qwen4-35B-A3B-oQ6e-mtp");
	await runWithRouterPlugin(homeDir, {}, async ({ worker }) => {
		const list = await worker.request("models.list");
		assert.deepEqual(list.providers.map((provider) => [provider.id, provider.isDefault, provider.apiKeySource]), [["omlx", true, "omlx"]]);
		assert.deepEqual(list.catalogs[0].models, [
			{ id: "Qwen4-35B-A3B-oQ6e-mtp", canChat: true },
			{ id: "whisper", canChat: false, engineType: "audio_stt" },
		]);
		assert.deepEqual(list.pinnedModels.map((pinned) => [pinned.model, pinned.providerName]), [["Muse-Glimmer", "oMLX"]]);
		assert.deepEqual([list.orcaHaikuModel, list.haikuRoute], ["Qwen4-35B-A3B-oQ6e-mtp", null]);
		assert.equal(list.isRestartPending, true);
		assert.equal(typeof list.refreshedAtMs, "number");
	});
});

test("a provider that does not answer is listed with its reason and the others still list models", async () => {
	const { homeDir } = createHome();
	await runWithRouterPlugin(homeDir, { fetch: createFetch({ isOllamaUp: false }) }, async ({ worker }) => {
		await worker.request("providers.add", ollamaInput);
		const list = await worker.request("models.list");
		const ollama = list.catalogs.find((catalog) => catalog.providerId === "ollama");
		assert.deepEqual([ollama.isReachable, ollama.models], [false, []]);
		assert.match(ollama.error, /ECONNREFUSED/);
		assert.equal(list.catalogs.find((catalog) => catalog.providerId === "omlx").isReachable, true);
	});
});

test("pinning a model routes it to its provider and unpinning removes it", async () => {
	const { homeDir, paths } = createHome();
	await runWithRouterPlugin(homeDir, {}, async ({ worker }) => {
		await worker.request("providers.add", ollamaInput);
		const pinned = await worker.request("models.pin", { providerId: "ollama", model: "qwen3" });
		assert.deepEqual(pinned.pinnedModels.map((model) => [model.model, model.providerName]), [["qwen3", "Ollama"]]);
		assert.equal(readRoutes(paths).providerIdsByModel.qwen3, "ollama");
		const unpinned = await worker.request("models.unpin", { model: "qwen3" });
		assert.deepEqual(unpinned.pinnedModels, []);
	});
});

test("removing a provider also unpins its models, and the default cannot be removed", async () => {
	const { homeDir, paths } = createHome();
	await runWithRouterPlugin(homeDir, {}, async ({ worker }) => {
		await worker.request("providers.add", ollamaInput);
		await worker.request("models.pin", { providerId: "ollama", model: "qwen3" });
		await assert.rejects(worker.request("providers.remove", { providerId: "omlx" }), /domyślnego/);
		const config = await worker.request("providers.remove", { providerId: "ollama" });
		assert.deepEqual([config.providers.map((provider) => provider.id), config.pinnedModels], [["omlx"], []]);
		assert.deepEqual(JSON.parse(readFileSync(paths.claudeSettingsPath, "utf8")).modelPicker.options, []);
	});
});

test("a refused default removal leaves the pinned models in place", async () => {
	const { homeDir, paths } = createHome();
	await runWithRouterPlugin(homeDir, {}, async ({ worker }) => {
		await worker.request("models.pin", { providerId: "omlx", model: "Qwen4-35B-A3B-oQ6e-mtp" });
		await assert.rejects(worker.request("providers.remove", { providerId: "omlx" }));
		assert.equal(readRoutes(paths).providerIdsByModel["Qwen4-35B-A3B-oQ6e-mtp"], "omlx");
	});
});

test("a new default provider is saved and the old one can then be removed", async () => {
	const { homeDir, paths } = createHome();
	await runWithRouterPlugin(homeDir, {}, async ({ worker }) => {
		await worker.request("providers.add", ollamaInput);
		await worker.request("providers.setDefault", { providerId: "ollama" });
		const config = await worker.request("providers.remove", { providerId: "omlx" });
		assert.deepEqual(config.providers.map((provider) => [provider.id, provider.isDefault]), [["ollama", true]]);
		assert.equal(readRoutes(paths).defaultProviderId, "ollama");
	});
});

test("a provider's own API key is stored but never sent back to the panel", async () => {
	const { homeDir, paths } = createHome();
	await runWithRouterPlugin(homeDir, {}, async ({ worker }) => {
		const config = await worker.request("providers.add", { kind: "lmstudio", name: "LM", baseUrl: "http://127.0.0.1:1234", apiKey: "secret-key" });
		assert.doesNotMatch(JSON.stringify(config), /secret-key/);
		assert.equal(config.providers.find((provider) => provider.id === "lmstudio").apiKeySource, "own");
		assert.equal(readRoutes(paths).providers.find((provider) => provider.id === "lmstudio").apiKey, "secret-key");
	});
});

test("checking a new provider counts its models or names why it does not answer", async () => {
	const { homeDir } = createHome();
	await runWithRouterPlugin(homeDir, { fetch: createFetch({ isOllamaUp: false }) }, async ({ worker }) => {
		await assert.rejects(worker.request("providers.check", { kind: "ollama", baseUrl: "http://127.0.0.1:11434" }), /ECONNREFUSED/);
	});
	await runWithRouterPlugin(homeDir, {}, async ({ worker }) => {
		assert.deepEqual(await worker.request("providers.check", { kind: "ollama", baseUrl: "http://127.0.0.1:11434" }), { modelCount: 2 });
	});
});

test("the haiku model chosen in the panel is saved for the router and can go back to Claude", async () => {
	const { homeDir, paths } = createHome();
	await runWithRouterPlugin(homeDir, {}, async ({ worker }) => {
		await worker.request("providers.add", ollamaInput);
		const config = await worker.request("haiku.set", { providerId: "ollama", model: "qwen3" });
		assert.deepEqual(config.haikuRoute, { providerId: "ollama", model: "qwen3" });
		assert.deepEqual(readRoutes(paths).haikuRoute, { providerId: "ollama", model: "qwen3" });
		assert.equal((await worker.request("haiku.set", {})).haikuRoute, null);
		assert.equal(readRoutes(paths).haikuRoute, undefined);
	});
});

test("the panel restart reloads the router and clears the pending restart", async () => {
	const { homeDir } = createHome();
	await runWithRouterPlugin(homeDir, {}, async ({ worker, launchctlRuns }) => {
		const config = await worker.request("router.restart");
		assert.equal(config.isRestartPending, false);
		assert.equal(launchctlRuns.length, 2);
	});
});

test("routes written by the panel survive the next deploy", async () => {
	const { homeDir, paths } = createHome();
	await runWithRouterPlugin(homeDir, {}, async ({ worker }) => {
		await worker.request("providers.add", ollamaInput);
		await worker.request("models.pin", { providerId: "ollama", model: "qwen3" });
	});
	await runWithRouterPlugin(homeDir, {}, async () => {
		assert.equal(readRoutes(paths).providerIdsByModel.qwen3, "ollama");
	});
});
