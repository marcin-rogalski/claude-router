import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";

const sourceDir = fileURLToPath(new URL(".", import.meta.url));
const anthropicCredential = "sk-ant-oat01-must-not-leave";

function startFakeProvider(name) {
	const requests = [];
	const server = http.createServer((request, response) => {
		const chunks = [];
		request.on("data", (chunk) => chunks.push(chunk));
		request.on("end", () => {
			requests.push({ path: request.url, headers: request.headers, body: Buffer.concat(chunks).toString("utf8") });
			if (request.url === "/v1/models") {
				response.writeHead(200, { "content-type": "application/json" });
				response.end(JSON.stringify({ data: [] }));
				return;
			}
			const toolUse = { type: "tool_use", id: `toolu_${name}`, name: "Bash", input: {} };
			response.writeHead(200, { "content-type": "text/event-stream" });
			response.end(`event: content_block_start\ndata: ${JSON.stringify({ type: "content_block_start", index: 0, content_block: toolUse })}\n\n`);
		});
	});
	return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve({ server, requests, port: server.address().port })));
}

function findFreePort() {
	return new Promise((resolve) => {
		const probe = http.createServer().listen(0, "127.0.0.1", () => {
			const { port } = probe.address();
			probe.close(() => resolve(port));
		});
	});
}

function sendRequest(port, { method = "POST", path = "/v1/messages", body } = {}) {
	return new Promise((resolve, reject) => {
		const request = http.request(
			{ host: "127.0.0.1", port, method, path, headers: { authorization: `Bearer ${anthropicCredential}`, "x-api-key": anthropicCredential } },
			(response) => {
				const chunks = [];
				response.on("data", (chunk) => chunks.push(chunk));
				response.on("end", () => resolve({ status: response.statusCode, body: Buffer.concat(chunks).toString("utf8") }));
			},
		);
		request.on("error", reject);
		request.end(body === undefined ? undefined : JSON.stringify(body));
	});
}

async function waitForRouter(port) {
	for (let attempt = 0; attempt < 100; attempt += 1) {
		try {
			return await sendRequest(port, { method: "GET", path: "/usage" });
		} catch {
			await new Promise((resolve) => setTimeout(resolve, 50));
		}
	}
	throw new Error("router did not start");
}

let omlx;
let lmstudio;
let routerPort;
let routerProcess;
let runtimeDir;

function saveRoutes(providerIdsByModel, lmstudioPort = lmstudio.port) {
	const providers = [
		{ id: "omlx", name: "oMLX", kind: "omlx", baseUrl: `http://127.0.0.1:${omlx.port}` },
		{ id: "lmstudio", name: "LM Studio", kind: "lmstudio", baseUrl: `http://127.0.0.1:${lmstudioPort}` },
		{ id: "keyed", name: "Keyed", kind: "compatible", baseUrl: `http://127.0.0.1:${lmstudio.port}`, apiKey: "own-provider-key" },
	];
	const routes = { providers, defaultProviderId: "omlx", providerIdsByModel, haikuRoute: { providerId: "lmstudio", model: "local-coder" } };
	writeFileSync(join(runtimeDir, "provider-routes.json"), JSON.stringify(routes));
}

before(async () => {
	omlx = await startFakeProvider("omlx");
	lmstudio = await startFakeProvider("lmstudio");
	const homeDir = mkdtempSync(join(tmpdir(), "router-test-home-"));
	mkdirSync(join(homeDir, ".omlx"));
	writeFileSync(join(homeDir, ".omlx", "settings.json"), JSON.stringify({ auth: { api_key: "omlx-test-key" } }));
	runtimeDir = mkdtempSync(join(tmpdir(), "router-test-runtime-"));
	for (const fileName of ["router.mjs", "providers.mjs", "router-port.mjs"]) copyFileSync(join(sourceDir, fileName), join(runtimeDir, fileName));
	saveRoutes({ "local-coder": "lmstudio" });
	routerPort = await findFreePort();
	routerProcess = spawn(process.execPath, [join(runtimeDir, "router.mjs")], {
		env: { ...process.env, HOME: homeDir, CLAUDE_ROUTER_PORT: String(routerPort) },
		stdio: "ignore",
	});
	await waitForRouter(routerPort);
});

after(() => {
	routerProcess?.kill();
	omlx?.server.close();
	lmstudio?.server.close();
});

test("a routed model reaches its provider without the Anthropic credential", async () => {
	const answer = await sendRequest(routerPort, { body: { model: "local-coder", messages: [] } });
	assert.equal(answer.status, 200);
	const received = lmstudio.requests.at(-1);
	assert.equal(received.path, "/v1/messages");
	assert.equal(received.headers.authorization, undefined);
	assert.equal(received.headers["x-api-key"], undefined);
});

test("an unrouted local model reaches oMLX with the oMLX key", async () => {
	await sendRequest(routerPort, { body: { model: "Qwen4-35B-A3B-oQ6e-mtp", messages: [] } });
	assert.equal(omlx.requests.at(-1).headers.authorization, "Bearer omlx-test-key");
});

test("a provider with its own key receives that key and not the Anthropic one", async () => {
	saveRoutes({ "local-coder": "lmstudio", "keyed-model": "keyed" });
	await sendRequest(routerPort, { body: { model: "keyed-model", messages: [] } });
	const received = lmstudio.requests.at(-1);
	assert.equal(received.headers.authorization, "Bearer own-provider-key");
	assert.equal(received.headers["x-api-key"], undefined);
	saveRoutes({ "local-coder": "lmstudio" });
});

test("Claude Haiku reaches the chosen local model under that model's name", async () => {
	await sendRequest(routerPort, { body: { model: "claude-haiku-5-5", messages: [] } });
	const received = lmstudio.requests.at(-1);
	assert.equal(JSON.parse(received.body).model, "local-coder");
	assert.equal(received.headers.authorization, undefined);
	assert.equal(received.headers["x-api-key"], undefined);
});

test("a route saved while the router runs applies to the next request", async () => {
	saveRoutes({ "local-coder": "lmstudio", "late-model": "lmstudio" });
	const countBefore = lmstudio.requests.length;
	await sendRequest(routerPort, { body: { model: "late-model", messages: [] } });
	assert.equal(lmstudio.requests.length, countBefore + 1);
});

test("a tool use from any local provider is recorded with its model", async () => {
	await sendRequest(routerPort, { body: { model: "local-coder", messages: [] } });
	const answer = await sendRequest(routerPort, { method: "GET", path: "/tool-uses/toolu_lmstudio" });
	assert.equal(JSON.parse(answer.body).model, "local-coder");
});

test("health names every routed provider and fails when one is down", async () => {
	const healthy = JSON.parse((await sendRequest(routerPort, { method: "GET", path: "/health" })).body);
	assert.deepEqual([healthy.isHealthy, healthy.providers.map((provider) => provider.id)], [true, ["omlx", "lmstudio"]]);
	saveRoutes({ "local-coder": "lmstudio" }, await findFreePort());
	const answer = await sendRequest(routerPort, { method: "GET", path: "/health" });
	const health = JSON.parse(answer.body);
	assert.equal(answer.status, 503);
	assert.equal(health.providers.find((provider) => provider.id === "lmstudio").isReachable, false);
	saveRoutes({ "local-coder": "lmstudio" });
});

test("health says no provider is configured, and a local model gets a clear error", async () => {
	writeFileSync(join(runtimeDir, "provider-routes.json"), JSON.stringify({ providers: [], providerIdsByModel: {} }));
	const answer = await sendRequest(routerPort, { method: "GET", path: "/health" });
	const health = JSON.parse(answer.body);
	assert.equal(answer.status, 503);
	assert.deepEqual([health.isHealthy, health.hasProviders, health.providers], [false, false, []]);
	assert.match(health.message, /no provider is configured/);
	const refused = await sendRequest(routerPort, { body: { model: "local-coder", messages: [] } });
	assert.equal(refused.status, 500);
	assert.match(refused.body, /model local-coder has no provider/);
	saveRoutes({ "local-coder": "lmstudio" });
});
