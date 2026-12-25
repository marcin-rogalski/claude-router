import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import http from "node:http";
import { after, before, test } from "node:test";
import { createTranslator } from "./i18n/translator.mjs";
import { decideToolUse } from "./local-model-approval.mjs";
import { findFreePort, startTestRouter } from "./router-harness.mjs";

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
			if (request.headers["x-test-answer"] !== undefined) {
				response.writeHead(200, { "content-type": "application/json" });
				response.end(request.headers["x-test-answer"].replaceAll("\\n", "\n"));
				return;
			}
			const toolUse = { type: "tool_use", id: `toolu_${name}`, name: "Bash", input: {} };
			response.writeHead(200, { "content-type": "text/event-stream" });
			response.end(`event: content_block_start\ndata: ${JSON.stringify({ type: "content_block_start", index: 0, content_block: toolUse })}\n\n`);
		});
	});
	return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve({ server, requests, port: server.address().port })));
}

function sendRequest(port, { method = "POST", path = "/v1/messages", body, headers } = {}) {
	return new Promise((resolve, reject) => {
		const request = http.request(
			{ host: "127.0.0.1", port, method, path, headers: { authorization: `Bearer ${anthropicCredential}`, "x-api-key": anthropicCredential, ...headers } },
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

let omlx;
let lmstudio;
let router;
let routerPort;

function createRoutes(providerIdsByModel, lmstudioPort = lmstudio.port) {
	const providers = [
		{ id: "omlx", name: "oMLX", kind: "omlx", baseUrl: `http://127.0.0.1:${omlx.port}` },
		{ id: "lmstudio", name: "LM Studio", kind: "lmstudio", baseUrl: `http://127.0.0.1:${lmstudioPort}` },
		{ id: "keyed", name: "Keyed", kind: "compatible", baseUrl: `http://127.0.0.1:${lmstudio.port}`, apiKey: "own-provider-key" },
	];
	return { providers, defaultProviderId: "omlx", providerIdsByModel, haikuRoute: { providerId: "lmstudio", model: "local-coder" } };
}

const saveRoutes = (...routeArguments) => router.saveRoutes(createRoutes(...routeArguments));

before(async () => {
	omlx = await startFakeProvider("omlx");
	lmstudio = await startFakeProvider("lmstudio");
	router = await startTestRouter({ omlxApiKey: "omlx-test-key", routes: createRoutes({ "local-coder": "lmstudio" }) });
	routerPort = router.port;
});

after(() => {
	router?.stop();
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

test("damaged image settings do not touch the chat routes", async () => {
	saveRoutes({ "local-coder": "lmstudio" });
	writeFileSync(router.imageSettingsPath, "{ broken");
	const countBefore = lmstudio.requests.length;
	assert.equal((await sendRequest(routerPort, { body: { model: "local-coder", messages: [] } })).status, 200);
	assert.equal(lmstudio.requests.length, countBefore + 1);
	saveRoutes({ "local-coder": "lmstudio" });
});

test("a tool use from any local provider is recorded with its model", async () => {
	await sendRequest(routerPort, { body: { model: "local-coder", messages: [] } });
	const answer = await sendRequest(routerPort, { method: "GET", path: "/tool-uses/toolu_lmstudio" });
	assert.equal(JSON.parse(answer.body).model, "local-coder");
});

for (const [layout, indent] of [
	["one line", undefined],
	["many lines", "\\n"],
]) {
	test(`a tool use in an answer that is not a stream, written on ${layout}, is recorded`, async () => {
		const id = `toolu_plain_${layout.replace(" ", "_")}`;
		const answer = JSON.stringify({ content: [{ type: "text", text: "x" }, { type: "tool_use", id, name: "Bash", input: {} }] }).replaceAll(",", `,${indent ?? ""}`);
		await sendRequest(routerPort, { body: { model: "local-coder" }, headers: { "x-test-answer": answer } });
		assert.equal((await sendRequest(routerPort, { method: "GET", path: `/tool-uses/${id}` })).status, 200);
	});
}

test("the review of a call the Haiku model made goes to the provider that ran it, not to the default one", async () => {
	router.saveRoutes({ ...createRoutes({}), haikuRoute: { providerId: "lmstudio", model: "only-for-haiku" } });
	await sendRequest(routerPort, { body: { model: "claude-haiku-any" } });
	const omlxRequestCount = omlx.requests.length;
	const routerUrl = `http://127.0.0.1:${routerPort}`;
	const input = { permission_mode: "auto", tool_use_id: "toolu_lmstudio", tool_name: "Bash", tool_input: { command: "ls" }, cwd: "/w" };
	await decideToolUse(input, { routerUrl, baseUrl: routerUrl, fetch, translate: createTranslator("en").translate });
	assert.equal(omlx.requests.length, omlxRequestCount);
	const review = lmstudio.requests.at(-1);
	assert.equal(JSON.parse(review.body).model, "only-for-haiku");
	assert.match(review.body, /PreToolUse|You review one tool call/);
	assert.equal(review.headers["x-claude-router-provider"], undefined, "the provider needs no header of the router");
});

test("a review for a provider that is gone goes to no other provider", async () => {
	saveRoutes({});
	const requestCount = omlx.requests.length;
	const answer = await sendRequest(routerPort, { body: { model: "m" }, headers: { "x-claude-router-provider": "gone" } });
	assert.deepEqual([answer.status, omlx.requests.length], [500, requestCount]);
});

test("only the two requests Claude Code sends with a model reach a provider and its key", async () => {
	saveRoutes({});
	const body = { model: "m" };
	for (const path of ["/v1/messages", "/v1/messages?beta=true", "/v1/messages/count_tokens?beta=true"]) {
		assert.equal((await sendRequest(routerPort, { path, body })).status, 200, path);
		assert.equal(omlx.requests.at(-1).path, path);
	}
	const requestCount = omlx.requests.length;
	for (const [method, path] of [["DELETE", "/admin/api/anything"], ["POST", "/admin/api/login"], ["DELETE", "/v1/messages"], ["POST", "/v1/messages/../../admin"], ["POST", "/v1/messages/count_tokens/x"], ["POST", "//v1/messages"]]) {
		const answer = await sendRequest(routerPort, { method, path, body, headers: { "content-length": JSON.stringify(body).length } });
		assert.equal(answer.status, 404, `${method} ${path}`);
		assert.match(answer.body, /only POST \/v1\/messages/);
	}
	assert.equal(omlx.requests.length, requestCount);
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
	router.saveRoutes({ providers: [], providerIdsByModel: {} });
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
