import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { mockHost, mountWorker, test } from "orca/testing";
import { createLaunchAgentPlist } from "./launch-agent.mjs";
import { assertMessageIsJson } from "./orca-json.mjs";
import { getRouterPaths, startRouterPlugin } from "./router-plugin.mjs";
import { runtimeFileNames } from "./runtime-files.mjs";

const sourceDir = fileURLToPath(new URL("./runtime/", import.meta.url));
const nodePath = "/opt/node/bin/node";

const workerNodePath = "/opt/worker/bin/node";

function createHome({ hasPlist = true, hasPreviousPlist = false, hasOmlx = true, isHookRegistered = true } = {}) {
	const homeDir = mkdtempSync(join(tmpdir(), "router-plugin-home-"));
	const paths = getRouterPaths(homeDir);
	const plist = createLaunchAgentPlist({ nodePath, routerPath: paths.routerPath, logPath: paths.logPath });
	mkdirSync(join(homeDir, "Library", "LaunchAgents"), { recursive: true });
	if (hasPlist) writeFileSync(paths.plistPath, plist);
	if (hasPreviousPlist) writeFileSync(paths.previousPlistPath, plist);
	mkdirSync(join(homeDir, ".claude"), { recursive: true });
	const command = isHookRegistered ? `${nodePath} ${paths.hookPath}` : "true";
	writeFileSync(paths.claudeSettingsPath, JSON.stringify({ hooks: { PreToolUse: [{ hooks: [{ type: "command", command }] }] } }));
	if (hasOmlx) {
		mkdirSync(join(homeDir, ".omlx"));
		writeFileSync(join(homeDir, ".omlx", "settings.json"), JSON.stringify({ auth: { api_key: "omlx-test-key" } }));
	}
	return { homeDir, paths };
}

const connectionRefused = () => Object.assign(new Error("fetch failed"), { cause: { code: "ECONNREFUSED" } });

function createFetch({ isRouterUp = true, isOllamaUp = true, hasProviders = true } = {}) {
	return async (url) => {
		if (url.startsWith("http://127.0.0.1:11434/")) {
			if (!isOllamaUp) throw connectionRefused();
			return Response.json({ data: [{ id: "qwen3" }, { id: "gemma4:31b" }] });
		}
		if (url === "http://127.0.0.1:8099/v1/models") return Response.json({ data: [{ id: "Qwen4-35B-A3B-oQ6e-mtp" }, { id: "whisper" }] });
		if (url === "http://127.0.0.1:8099/admin/api/login") return new Response("{}", { headers: { "set-cookie": "session=1" } });
		if (url === "http://127.0.0.1:8099/admin/api/models") return Response.json({ models: [{ id: "Qwen4-35B-A3B-oQ6e-mtp", engine_type: "vlm" }, { id: "whisper", engine_type: "audio_stt" }] });
		if (!isRouterUp) throw connectionRefused();
		if (url.endsWith("/health")) {
			const providers = hasProviders ? [{ id: "omlx", name: "oMLX", isReachable: true }] : [];
			return Response.json({ isHealthy: hasProviders, hasProviders, providers });
		}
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

async function mountRouterPlugin(homeDir, { fetch = createFetch(), host = createHost(), failingCommands = [], systemLocale = "pl-PL" } = {}) {
	const launchctlRuns = [];
	const runFile = async (file, args) => {
		launchctlRuns.push(args.join(" "));
		if (failingCommands.includes(args[0])) throw new Error(`${args[0]} failed`);
	};
	let stop;
	const module = {
		default: async (orca) => {
			stop = await startRouterPlugin(orca, { homeDir, sourceDir, execPath: workerNodePath, userId: 501, runFile, fetch, wait: async () => {}, getNowMs: () => 0, systemLocale });
		},
		deactivate: () => stop?.(),
	};
	const worker = await mountWorker(module, { host, commands: ["restart-router"] });
	const { request } = worker;
	worker.request = async (name, input) => {
		assertMessageIsJson(input, "input");
		const output = await request.call(worker, name, input);
		assertMessageIsJson(output, `the answer to ${name}`);
		return output;
	};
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

test("on a Mac with no plist and no node path setting the router runs under the worker's node", async () => {
	const { homeDir, paths } = createHome({ hasPlist: false });
	await runWithRouterPlugin(homeDir, {}, async () => {
		assert.match(readFileSync(paths.plistPath, "utf8"), /<string>\/opt\/worker\/bin\/node<\/string>/);
	});
});

test("the node path setting wins over the plist and the worker's node", async () => {
	const { homeDir, paths } = createHome({ hasPlist: false });
	await runWithRouterPlugin(homeDir, { host: createHost({ nodePath: "/usr/local/bin/node" }) }, async () => {
		assert.match(readFileSync(paths.plistPath, "utf8"), /<string>\/usr\/local\/bin\/node<\/string>/);
	});
});

test("on a Mac without oMLX the panel lists no provider and the router item says so", async () => {
	const { homeDir, paths } = createHome({ hasPlist: false, hasOmlx: false });
	await runWithRouterPlugin(homeDir, { fetch: createFetch({ hasProviders: false }) }, async ({ worker, host }) => {
		const list = await worker.request("models.list");
		assert.deepEqual([list.providers, list.catalogs, list.pinnedModels], [[], [], []]);
		assert.match(getLastHealthItem(host).tooltip, /nie ma żadnego providera/);
		assert.throws(() => readFileSync(paths.providerRoutesPath));
		const added = await worker.request("providers.add", ollamaInput);
		assert.deepEqual(added.providers.map((provider) => [provider.id, provider.isDefault]), [["ollama", true]]);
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
		assert.deepEqual(launchctlRuns, ["kickstart gui/501/dev.claude-router"]);
	});
});

test("the restart command reloads the router and clears the pending restart", async () => {
	const { homeDir, paths } = createHome();
	await runWithRouterPlugin(homeDir, {}, async ({ worker, host, launchctlRuns }) => {
		const message = await worker.command("restart-router");
		assert.match(message, /uruchomiony ponownie/);
		assert.deepEqual(launchctlRuns, ["bootout gui/501/dev.claude-router", `bootstrap gui/501 ${paths.plistPath}`]);
		assert.equal(getLastHealthItem(host).tone, "success");
	});
});

const ollamaInput = { kind: "ollama", name: "Ollama", baseUrl: "http://127.0.0.1:11434" };

function readRoutes(paths) {
	return JSON.parse(readFileSync(paths.providerRoutesPath, "utf8"));
}

test("the model list names each provider's models, the pinned ones and the haiku route", async () => {
	const { homeDir, paths } = createHome();
	writeFileSync(paths.claudeSettingsPath, JSON.stringify({ modelPicker: { options: [{ model: "Muse-Glimmer", label: "Glimmer" }] } }));
	await runWithRouterPlugin(homeDir, {}, async ({ worker }) => {
		const list = await worker.request("models.list");
		assert.deepEqual(list.providers.map((provider) => [provider.id, provider.isDefault, provider.apiKeySource]), [["omlx", true, "omlx"]]);
		assert.deepEqual(list.catalogs[0].models, [
			{ id: "Qwen4-35B-A3B-oQ6e-mtp", tasks: ["chat"] },
		]);
		assert.deepEqual(list.pinnedModels.map((pinned) => [pinned.model, pinned.providerName]), [["Muse-Glimmer", "oMLX"]]);
		assert.equal(list.haikuRoute, null);
		assert.equal(list.isRestartPending, true);
		assert.equal(typeof list.refreshedAtMs, "number");
	});
});

test("an unreadable Orca profile database does not reach the model list or the log", async () => {
	const { homeDir } = createHome();
	const profileDir = join(homeDir, "Library", "Application Support", "orca", "profiles", "local-default");
	mkdirSync(profileDir, { recursive: true });
	writeFileSync(join(profileDir, "profile-state.db"), "not a database");
	const problems = [];
	const originalError = console.error;
	console.error = (message) => problems.push(message);
	try {
		await runWithRouterPlugin(homeDir, {}, async ({ worker }) => {
			const list = await worker.request("models.list");
			assert.equal("orcaHaikuModel" in list, false);
		});
	} finally {
		console.error = originalError;
	}
	assert.deepEqual(problems, []);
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

test("a new oMLX provider away from this Mac is neither checked nor saved without a typed key, and no request leaves", async () => {
	const { homeDir, paths } = createHome();
	const requestedUrls = [];
	const fetch = (url, init) => (requestedUrls.push(url), createFetch()(url, init));
	await runWithRouterPlugin(homeDir, { fetch }, async ({ worker }) => {
		const remoteOmlx = { kind: "omlx", name: "oMLX Studio", baseUrl: "http://192.0.2.10:8099" };
		await assert.rejects(worker.request("providers.check", remoteOmlx), /własnego klucza API/);
		await assert.rejects(worker.request("providers.add", remoteOmlx), /własnego klucza API/);
		assert.equal(requestedUrls.some((url) => url.startsWith("http://192.0.2.10")), false);
		assert.equal(existsSync(paths.providerRoutesPath), false, "nothing was saved");
		const config = await worker.request("providers.add", { ...remoteOmlx, apiKey: "typed-key" });
		assert.equal(config.providers.find((provider) => provider.name === "oMLX Studio").apiKeySource, "own");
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

test("the previous launch agent is booted out and removed once, and the new one takes over with the same node", async () => {
	const { homeDir, paths } = createHome({ hasPlist: false, hasPreviousPlist: true });
	await runWithRouterPlugin(homeDir, {}, async ({ launchctlRuns, host }) => {
		assert.deepEqual(launchctlRuns, ["bootout gui/501/com.marcinrogalski.claude-router", "kickstart gui/501/dev.claude-router"]);
		assert.throws(() => readFileSync(paths.previousPlistPath));
		assert.match(readFileSync(paths.plistPath, "utf8"), /<string>\/opt\/node\/bin\/node<\/string>/);
		assert.match(readFileSync(paths.plistPath, "utf8"), /<string>dev\.claude-router<\/string>/);
		assert.equal(getLastHealthItem(host).tone, "success");
	});
	await runWithRouterPlugin(homeDir, {}, async ({ launchctlRuns }) => {
		assert.deepEqual(launchctlRuns, []);
	});
});

test("when the new agent is not loaded yet it is bootstrapped from its plist", async () => {
	const { homeDir, paths } = createHome({ hasPlist: false, hasPreviousPlist: true });
	await runWithRouterPlugin(homeDir, { failingCommands: ["kickstart"] }, async ({ launchctlRuns }) => {
		assert.deepEqual(launchctlRuns, [
			"bootout gui/501/com.marcinrogalski.claude-router",
			"kickstart gui/501/dev.claude-router",
			`bootstrap gui/501 ${paths.plistPath}`,
		]);
	});
});

test("an agent that is not loaded does not stop the removal of the previous plist", async () => {
	const { homeDir, paths } = createHome({ hasPlist: false, hasPreviousPlist: true });
	await runWithRouterPlugin(homeDir, { failingCommands: ["bootout"] }, async () => {
		assert.throws(() => readFileSync(paths.previousPlistPath));
		assert.match(readFileSync(paths.plistPath, "utf8"), /dev\.claude-router/);
	});
});

test("without a previous plist nothing is booted out", async () => {
	const { homeDir } = createHome();
	await runWithRouterPlugin(homeDir, {}, async ({ launchctlRuns }) => {
		assert.deepEqual(launchctlRuns, []);
	});
});

function createRecordingFetch() {
	const requestedUrls = [];
	const fetch = createFetch();
	return { requestedUrls, fetch: async (url, options) => (requestedUrls.push(String(url)), fetch(url, options)) };
}

test("a saved key is never sent to a new address: check and update both ask for the key again", async () => {
	const { homeDir, paths } = createHome();
	const { fetch, requestedUrls } = createRecordingFetch();
	await runWithRouterPlugin(homeDir, { fetch }, async ({ worker }) => {
		await worker.request("providers.add", { kind: "lmstudio", name: "LM", baseUrl: "http://127.0.0.1:1234", apiKey: "stored-key" });
		const moved = { providerId: "lmstudio", kind: "lmstudio", baseUrl: "http://192.0.2.10:1234", apiKey: "" };
		await assert.rejects(worker.request("providers.check", moved), /wpisz klucz API jeszcze raz/);
		await assert.rejects(worker.request("providers.update", { providerId: "lmstudio", name: "LM", baseUrl: moved.baseUrl, apiKey: "" }), /wpisz klucz API jeszcze raz/);
		assert.equal(requestedUrls.some((url) => url.startsWith("http://192.0.2.10")), false);
		assert.equal(readRoutes(paths).providers.find((provider) => provider.id === "lmstudio").baseUrl, "http://127.0.0.1:1234");
		await worker.request("providers.check", { ...moved, apiKey: "typed-key" }).catch(() => undefined);
		assert.equal(requestedUrls.some((url) => url.startsWith("http://192.0.2.10")), true);
		const config = await worker.request("providers.update", { providerId: "lmstudio", name: "LM", baseUrl: moved.baseUrl, apiKey: "typed-key" });
		assert.equal(config.providers.find((provider) => provider.id === "lmstudio").baseUrl, "http://192.0.2.10:1234");
		assert.equal(readRoutes(paths).providers.find((provider) => provider.id === "lmstudio").apiKey, "typed-key");
	});
});

test("the check of a saved provider uses its own kind, so another kind does not bring the oMLX key along", async () => {
	const { homeDir } = createHome();
	const authorizations = [];
	const fetch = async (url, options) => {
		if (!url.startsWith("http://192.0.2.10")) return createFetch()(url, options);
		authorizations.push(options.headers.authorization);
		return Response.json({ data: [{ id: "m" }] });
	};
	await runWithRouterPlugin(homeDir, { fetch }, async ({ worker }) => {
		await worker.request("providers.add", { kind: "ollama", name: "Ollama", baseUrl: "http://127.0.0.1:11434" });
		await worker.request("providers.check", { providerId: "ollama", kind: "omlx", baseUrl: "http://192.0.2.10:1", apiKey: "" });
		assert.deepEqual([...new Set(authorizations)], [undefined]);
	});
});

test("the check of an unchanged address still uses the saved key", async () => {
	const { homeDir } = createHome();
	const authorizations = [];
	const fetch = async (url, options) => {
		if (url.startsWith("http://127.0.0.1:1234/")) {
			authorizations.push(options.headers.authorization);
			return Response.json({ data: [{ id: "m" }] });
		}
		return createFetch()(url, options);
	};
	await runWithRouterPlugin(homeDir, { fetch }, async ({ worker }) => {
		await worker.request("providers.add", { kind: "lmstudio", name: "LM", baseUrl: "http://127.0.0.1:1234", apiKey: "stored-key" });
		const answer = await worker.request("providers.check", { providerId: "lmstudio", kind: "lmstudio", baseUrl: "http://127.0.0.1:1234/", apiKey: "" });
		assert.equal(answer.modelCount, 1);
		assert.equal(authorizations.at(-1), "Bearer stored-key");
	});
});

test("with an English system language and no panel yet, the status bar, the hook language file and the command speak English", async () => {
	const { homeDir, paths } = createHome({ isHookRegistered: false });
	await runWithRouterPlugin(homeDir, { systemLocale: "en-GB" }, async ({ worker, host }) => {
		assert.match(getLastHealthItem(host).tooltip, /review hook is not registered/);
		assert.equal(readFileSync(paths.localePath, "utf8"), "en-GB");
		assert.match(await worker.command("restart-router"), /The router was restarted/);
	});
});

test("a language without a dictionary falls back to English", async () => {
	const { homeDir } = createHome({ isHookRegistered: false });
	await runWithRouterPlugin(homeDir, { systemLocale: "de-DE" }, async ({ host }) => {
		assert.match(getLastHealthItem(host).tooltip, /review hook is not registered/);
	});
});

test("a panel that reports its language moves the status bar, the hook language file and the errors to it", async () => {
	const { homeDir, paths } = createHome({ isHookRegistered: false });
	await runWithRouterPlugin(homeDir, { systemLocale: "pl-PL" }, async ({ worker, host }) => {
		assert.match(getLastHealthItem(host).tooltip, /Hak oceny/);
		await worker.request("language.set", { locale: "en-US" });
		assert.match(getLastHealthItem(host).tooltip, /review hook is not registered/);
		assert.equal(readFileSync(paths.localePath, "utf8"), "en-US");
		await assert.rejects(worker.request("providers.remove", { providerId: "omlx" }), /the default provider cannot be removed/);
		await worker.request("language.set", { locale: "pl" });
		assert.match(getLastHealthItem(host).tooltip, /Hak oceny/);
		await assert.rejects(worker.request("providers.remove", { providerId: "omlx" }), /domyślnego providera nie da się usunąć/);
	});
});

test("the language a panel reported outlives the worker, and wins over the system language", async () => {
	const { homeDir } = createHome({ isHookRegistered: false });
	const host = createHost();
	await runWithRouterPlugin(homeDir, { host, systemLocale: "pl-PL" }, async ({ worker }) => {
		await worker.request("language.set", { locale: "en-US" });
	});
	const callCount = host.callsOf("statusBar.update").length;
	await runWithRouterPlugin(homeDir, { host, systemLocale: "pl-PL" }, async () => {
		const healthItem = host.callsOf("statusBar.update").slice(callCount).find((params) => params.id === "router-health");
		assert.match(healthItem.tooltip, /review hook is not registered/);
	});
});

test("the status bar limits and catalog failures read in the reported language", async () => {
	const { homeDir } = createHome();
	const failingFetch = async (url) => {
		if (url.startsWith("http://127.0.0.1:11434/")) throw connectionRefused();
		return createFetch()(url);
	};
	await runWithRouterPlugin(homeDir, { fetch: failingFetch, systemLocale: "en-US" }, async ({ worker, host }) => {
		await worker.request("providers.add", ollamaInput);
		const { catalogs } = await worker.request("models.list");
		assert.match(catalogs.find((catalog) => catalog.providerId === "ollama").error, /Ollama does not answer at .*ECONNREFUSED/);
		assert.match(host.callsOf("statusBar.update").filter((params) => params.id === "window-5h").at(-1).tooltip, /Claude Router has not seen an Anthropic response/);
	});
});

test("a pinned model's entry in the Claude picker is described in the reported language", async () => {
	const { homeDir, paths } = createHome();
	await runWithRouterPlugin(homeDir, { systemLocale: "en-US" }, async ({ worker }) => {
		await worker.request("providers.add", ollamaInput);
		await worker.request("models.pin", { providerId: "ollama", model: "gemma4:31b" });
		assert.equal(JSON.parse(readFileSync(paths.claudeSettingsPath, "utf8")).modelPicker.options[0].description, "A local model from Ollama, through claude-router.");
	});
});

const oldPinnedSettings = {
	modelPicker: {
		options: [
			{ model: "Muse-Glimmer-1.5-30B-INT4-Q4_K", label: "Glimmer 1.5 (lokalny)", description: "Muse Glimmer" },
			{ model: "Qwen4-35B-A3B-oQ6e-mtp", label: "Qwen4-35B-A3B-oQ6e-mtp (oMLX)", description: "d" },
		],
	},
};

const readPickerLabels = (paths) => JSON.parse(readFileSync(paths.claudeSettingsPath, "utf8")).modelPicker.options.map((option) => option.label);

test("activation renames picker labels written as model IDs to display names, once", async () => {
	const { homeDir, paths } = createHome();
	writeFileSync(paths.claudeSettingsPath, JSON.stringify(oldPinnedSettings));
	const host = createHost();
	await runWithRouterPlugin(homeDir, { host }, async () => {
		assert.deepEqual(readPickerLabels(paths), ["Glimmer 1.5 (lokalny)", "Qwen4 35B (oMLX)"]);
	});
	writeFileSync(paths.claudeSettingsPath, JSON.stringify(oldPinnedSettings));
	await runWithRouterPlugin(homeDir, { host }, async () => {
		assert.deepEqual(readPickerLabels(paths), ["Glimmer 1.5 (lokalny)", "Qwen4-35B-A3B-oQ6e-mtp (oMLX)"], "the second activation leaves the labels as they are");
	});
});

test("activation that cannot read the settings file logs it and tries again next time", async () => {
	const { homeDir, paths } = createHome();
	writeFileSync(paths.claudeSettingsPath, "{ not json");
	const host = createHost();
	const problems = [];
	const originalError = console.error;
	console.error = (message) => problems.push(message);
	try {
		await runWithRouterPlugin(homeDir, { host }, async () => {});
	} finally {
		console.error = originalError;
	}
	assert.ok(problems.some((message) => /cannot rename the picker entries/.test(message)));
	writeFileSync(paths.claudeSettingsPath, JSON.stringify(oldPinnedSettings));
	await runWithRouterPlugin(homeDir, { host }, async () => {
		assert.deepEqual(readPickerLabels(paths), ["Glimmer 1.5 (lokalny)", "Qwen4 35B (oMLX)"]);
	});
});

test("an upgrade raises the timeout of the existing hook entry once and adds no second entry", async () => {
	const { homeDir, paths } = createHome();
	const host = createHost();
	const saveHookTimeout = (timeout) => {
		const hook = { type: "command", command: `${nodePath} ${paths.hookPath}`, timeout };
		writeFileSync(paths.claudeSettingsPath, JSON.stringify({ hooks: { PreToolUse: [{ matcher: "Bash", hooks: [hook] }] } }));
	};
	const listHookTimeouts = () =>
		JSON.parse(readFileSync(paths.claudeSettingsPath, "utf8")).hooks.PreToolUse.flatMap((group) => group.hooks.map((hook) => hook.timeout));
	saveHookTimeout(60);
	await runWithRouterPlugin(homeDir, { host }, async () => assert.deepEqual(listHookTimeouts(), [300]));
	saveHookTimeout(90);
	await runWithRouterPlugin(homeDir, { host }, async () => assert.deepEqual(listHookTimeouts(), [90]));
});

test("image models and sizes are saved in a file of their own, and the Claude Code model picker never sees them", async () => {
	const { homeDir, paths } = createHome();
	await runWithRouterPlugin(homeDir, {}, async ({ worker }) => {
		const painter = { providerId: "omlx", model: "painter" };
		const before = readFileSync(paths.claudeSettingsPath, "utf8");
		await worker.request("imageModels.pin", painter);
		const { imageSettings, pinnedModels } = await worker.request("imageModels.setSteps", { ...painter, steps: 12 });
		assert.deepEqual([imageSettings.pinnedModels, imageSettings.defaultModel], [[{ ...painter, steps: 12 }], painter]);
		assert.deepEqual(JSON.parse(readFileSync(paths.imageSettingsPath, "utf8")), imageSettings);
		assert.equal(pinnedModels.some(({ model }) => model === "painter"), false);
		assert.equal(readFileSync(paths.claudeSettingsPath, "utf8"), before);
		await worker.request("imageSizes.add", { name: "Baner", size: "1500x500" });
		assert.equal((await worker.request("imageSizes.setDefault", { size: "1500x500" })).imageSettings.defaultSize, "1500x500");
		await assert.rejects(worker.request("imageSizes.add", { name: "Baner", size: "huge" }), /nie jest rozmiarem obrazu/);
		await assert.rejects(worker.request("imageSizes.add", { name: "Drugi", size: "1500x500" }), /już jest na liście/);
	});
});
