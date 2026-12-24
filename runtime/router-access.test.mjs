import assert from "node:assert/strict";
import http from "node:http";
import { after, before, beforeEach, test } from "node:test";
import { createTranslator } from "./i18n/translator.mjs";
import { decideToolUse } from "./local-model-approval.mjs";
import { startTestRouter } from "./router-harness.mjs";

const ownAddresses = ["/health", "/usage", "/tool-uses/toolu_1"];
const provider = { messageRequests: [] };
let router;

// The first answer calls a tool; a review of that call, which names a decision, gets a verdict.
function answerMessages(text) {
	const isReview = text.includes('\\"decision\\"');
	return { content: [isReview ? { type: "text", text: '{"decision":"allow","reason":"reads a file"}' } : { type: "tool_use", id: "toolu_1", name: "Bash", input: {} }] };
}

before(async () => {
	provider.server = http.createServer((request, response) => {
		const chunks = [];
		request.on("data", (chunk) => chunks.push(chunk));
		request.on("end", () => {
			const text = Buffer.concat(chunks).toString("utf8");
			if (request.url.startsWith("/v1/messages")) provider.messageRequests.push(text);
			response.writeHead(200, { "content-type": "application/json" });
			response.end(`${JSON.stringify(request.url === "/v1/models" ? { data: [] } : answerMessages(text))}\n`);
		});
	});
	await new Promise((resolve) => provider.server.listen(0, "127.0.0.1", resolve));
	const baseUrl = `http://127.0.0.1:${provider.server.address().port}`;
	router = await startTestRouter({ omlxApiKey: "omlx-test-key", routes: { providers: [{ id: "omlx", name: "oMLX", kind: "omlx", baseUrl }], defaultProviderId: "omlx", providerIdsByModel: {} } });
});

beforeEach(() => (provider.messageRequests.length = 0));

after(() => {
	router?.stop();
	provider.server?.close();
});

function fetchStatus(path, { method = "GET", headers = {}, body } = {}) {
	return new Promise((resolve, reject) => {
		const request = http.request({ host: "127.0.0.1", port: router.port, path, method, headers }, (response) => {
			response.resume();
			response.on("end", () => resolve(response.statusCode));
		});
		request.on("error", reject);
		request.end(body);
	});
}

const sendMessage = (headers) => fetchStatus("/v1/messages?beta=true", { method: "POST", headers, body: JSON.stringify({ model: "local-coder", messages: [] }) });

test("Claude Code reaches its model under any host name, as from a container or a tunnel", async () => {
	for (const host of [`127.0.0.1:${router.port}`, `localhost:${router.port}`, `host.docker.internal:${router.port}`, "localhost:9000"]) {
		assert.equal(await sendMessage({ host, "user-agent": "claude-cli/2.1.357 (external, cli)", "anthropic-version": "2023-06-01" }), 200, host);
	}
	assert.equal(provider.messageRequests.length, 4);
});

test("the approval hook finds the tool use and gets its verdict through the router", async () => {
	await sendMessage({});
	const routerUrl = `http://127.0.0.1:${router.port}`;
	const input = { permission_mode: "auto", tool_use_id: "toolu_1", tool_name: "Bash", tool_input: { command: "cat notes.txt" } };
	const output = await decideToolUse(input, { routerUrl, baseUrl: routerUrl, fetch, translate: createTranslator("en").translate });
	assert.equal(output.hookSpecificOutput.permissionDecision, "allow");
});

test("a program on this Mac reads health, usage and tool uses", async () => {
	await sendMessage({});
	assert.deepEqual(await Promise.all(ownAddresses.map((path) => fetchStatus(path))), [200, 204, 200]);
});

test("a web page is refused at every address, also after its name was rebound to 127.0.0.1", async () => {
	const origin = "https://evil.example";
	for (const path of ownAddresses) {
		assert.equal(await fetchStatus(path, { headers: { origin } }), 403, path);
		assert.equal(await fetchStatus(path, { headers: { host: `evil.example:${router.port}` } }), 403, path);
	}
	assert.equal(await sendMessage({ origin }), 403);
	assert.equal(await sendMessage({ origin: `http://evil.example:${router.port}`, host: `evil.example:${router.port}` }), 403);
	assert.equal(provider.messageRequests.length, 0);
});
