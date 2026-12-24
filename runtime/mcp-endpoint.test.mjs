import assert from "node:assert/strict";
import http from "node:http";
import { after, before, test } from "node:test";
import { createLocalRequestCheck } from "./local-requests.mjs";
import { createMcpEndpoint } from "./mcp-endpoint.mjs";

const waitingTool = { definition: { name: "wait", inputSchema: { type: "object" } } };
let lastCall;
waitingTool.call = (input, { signal }) => {
	lastCall = { input, signal };
	return new Promise((resolve, reject) => {
		lastCall.finish = () => resolve([{ type: "text", text: "done" }]);
		signal.addEventListener("abort", () => reject(new Error("stopped")));
	});
};

let server;
let port;

before(async () => {
	server = http.createServer((request, response) => handleRequest(request, response));
	await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
	port = server.address().port;
	const handleRequest = createMcpEndpoint({ serverInfo: { name: "test", version: "1" }, tools: [waitingTool], ...createLocalRequestCheck(port), progressIntervalMs: 20 });
});

after(() => server.close());

const post = (body, { headers = {}, signal } = {}) =>
	fetch(`http://127.0.0.1:${port}/mcp`, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body), signal });

const createCall = (id, meta) => ({ jsonrpc: "2.0", id, method: "tools/call", params: { name: "wait", arguments: {}, _meta: meta } });

const listEvents = (text) => text.split("\n").filter((line) => line.startsWith("data: ")).map((line) => JSON.parse(line.slice(6)));

async function waitFor(check) {
	for (let attempt = 0; attempt < 200; attempt += 1) {
		if (check()) return;
		await new Promise((resolve) => setTimeout(resolve, 10));
	}
	throw new Error("the condition never became true");
}

test("a waiting call answers at once and reports growing progress until the result", async () => {
	const response = await post(createCall(1, { progressToken: "p" }));
	assert.equal(response.headers.get("content-type"), "text/event-stream");
	setTimeout(() => lastCall.finish(), 110);
	const events = listEvents(await response.text());
	const progress = events.filter((event) => event.method === "notifications/progress").map((event) => event.params);
	assert.ok(progress.length >= 2);
	assert.ok(progress.every((params, index) => params.progressToken === "p" && (index === 0 || params.progress > progress[index - 1].progress)));
	assert.deepEqual(events.at(-1), { jsonrpc: "2.0", id: 1, result: { content: [{ type: "text", text: "done" }] } });
});

test("a cancel stops the call of its own session and no other with the same id", async () => {
	const session = { "mcp-session-id": "one" };
	const response = await post(createCall(7), { headers: session });
	const cancel = { jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: 7 } };
	assert.equal((await post(cancel, { headers: { "mcp-session-id": "two" } })).status, 202);
	assert.equal((await post(cancel)).status, 202);
	assert.equal(lastCall.signal.aborted, false);
	await post(cancel, { headers: session });
	assert.equal(lastCall.signal.aborted, true);
	assert.deepEqual(listEvents(await response.text()), []);
});

test("a client that closes the connection stops the call", async () => {
	const controller = new AbortController();
	await post(createCall(2), { signal: controller.signal });
	const { signal } = lastCall;
	assert.equal(signal.aborted, false);
	controller.abort();
	await waitFor(() => signal.aborted);
});

function sendWithHeaders(headers) {
	return new Promise((resolve, reject) => {
		const request = http.request({ host: "127.0.0.1", port, method: "POST", path: "/mcp", headers }, (response) => {
			response.resume();
			resolve(response.statusCode);
		});
		request.on("error", reject);
		request.end(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }));
	});
}

test("a foreign Host or Origin is refused, as a page rebound to 127.0.0.1 would send", async () => {
	assert.equal(await sendWithHeaders({ host: `localhost:${port}` }), 200);
	assert.equal(await sendWithHeaders({ host: `127.0.0.1:${port}`, origin: `http://127.0.0.1:${port}` }), 200);
	assert.equal(await sendWithHeaders({ host: `evil.example:${port}` }), 403);
	assert.equal(await sendWithHeaders({ host: `127.0.0.1:${port}`, origin: "http://evil.example" }), 403);
	assert.equal(await sendWithHeaders({ host: `127.0.0.1:${port}`, origin: "null" }), 403);
});

test("an unknown method, an unknown tool and a body that is not JSON-RPC get JSON-RPC errors", async () => {
	const getErrorCode = async (body) => (await (await post(body)).json()).error.code;
	assert.equal(await getErrorCode({ jsonrpc: "2.0", id: 1, method: "resources/list" }), -32601);
	assert.equal(await getErrorCode({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "gone" } }), -32602);
	assert.equal(await getErrorCode([]), -32600);
	const response = await fetch(`http://127.0.0.1:${port}/mcp`, { method: "POST", body: "{" });
	assert.deepEqual([response.status, (await response.json()).error.code], [400, -32700]);
	assert.equal((await fetch(`http://127.0.0.1:${port}/mcp`)).status, 405);
});
