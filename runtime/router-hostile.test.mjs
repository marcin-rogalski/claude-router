import assert from "node:assert/strict";
import { copyFileSync, mkdtempSync, readdirSync, writeFileSync } from "node:fs";
import http from "node:http";
import net from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { startTestRouter } from "./router-harness.mjs";

const omlxApiKey = "sk-FAKE-omlx-0123456789";
const ownApiKey = "sk-FAKE-own-9876543210";
const secretPattern = /sk-FAKE|0123456789|9876543210|secret-login/;
const megabyte = Buffer.alloc(1024 * 1024, "a");

let provider;
let anthropic;
let router;
let answers;

function listen(server) {
	return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server.address().port)));
}

/** Speaks raw bytes, because Node's own server refuses to send most of what a broken one sends. */
async function startRawProvider() {
	const state = { answer: "", requests: [] };
	const sockets = new Set();
	const server = net.createServer((socket) => {
		sockets.add(socket);
		socket.on("error", () => {});
		socket.on("close", () => sockets.delete(socket));
		socket.once("data", (chunk) => {
			state.requests.push(chunk.toString("latin1"));
			if (typeof state.answer === "function") state.answer(socket, chunk.toString("latin1"));
			else socket.end(state.answer);
		});
	});
	state.port = await listen(server);
	state.stop = () => {
		for (const socket of sockets) socket.destroy();
		server.close();
	};
	return state;
}

async function startAnthropic() {
	const state = { requestCount: 0 };
	const server = http.createServer((request, response) => {
		request.resume();
		state.requestCount += 1;
		response.end('{"content":[]}');
	});
	state.port = await listen(server);
	state.stop = () => server.close();
	return state;
}

const createRoutes = (changes) => ({
	providers: [
		{ id: "omlx", name: "oMLX", kind: "omlx", baseUrl: `http://127.0.0.1:${provider.port}` },
		{ id: "keyed", name: "Keyed", kind: "compatible", baseUrl: `http://127.0.0.1:${provider.port}`, apiKey: ownApiKey },
	],
	defaultProviderId: "omlx",
	providerIdsByModel: { "keyed-model": "keyed" },
	...changes,
});

function send(path, { method = "GET", body } = {}) {
	return new Promise((resolve, reject) => {
		const request = http.request({ host: "127.0.0.1", port: router.port, path, method, timeout: 20_000 }, (response) => {
			const chunks = [];
			const finish = (isCut) => {
				const text = Buffer.concat(chunks.map((chunk) => chunk.subarray(0, 10_000))).toString("utf8");
				answers.push(text, JSON.stringify(response.headers));
				resolve({ status: response.statusCode, headers: response.headers, text, isCut });
			};
			response.on("data", (chunk) => chunks.length < 20 && chunks.push(chunk));
			response.on("end", () => finish(false));
			response.on("error", () => finish(true));
		});
		request.on("timeout", () => request.destroy(new Error(`${method} ${path} got no answer`)));
		request.on("error", reject);
		request.end(body);
	});
}

const sendMessage = (model, changes) => send("/v1/messages", { method: "POST", body: JSON.stringify({ model, messages: [] }), ...changes });

async function callTool(name, input) {
	const { text } = await send("/mcp", { method: "POST", body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: input } }) });
	return text;
}

beforeEach(async () => {
	answers = [];
	provider = await startRawProvider();
	anthropic = await startAnthropic();
	router = await startTestRouter({ omlxApiKey, routes: createRoutes(), anthropicPort: anthropic.port });
});

// Every test here ends with the same question: is the router alive, and did it keep the keys to itself?
afterEach(async () => {
	try {
		assert.equal((await send("/usage")).status, 204, "the router no longer answers");
		assert.ok(router.isRunning());
		assert.doesNotMatch(answers.join("\n"), secretPattern);
		assert.doesNotMatch(router.getLogText(), secretPattern);
	} finally {
		router.stop();
		provider.stop();
		anthropic.stop();
	}
});

for (const [path, options] of [
	["/tool-uses/%"],
	["/tool-uses/%E0%A4%A"],
	["/images/job", { method: "POST", body: "null" }],
	["/images/job", { method: "POST", body: "{" }],
	["/images/job", { method: "PUT" }],
	["/images/job", { method: "POST", body: '{"prompt":"x","photos":{"length":-1}}' }],
	["/images/job", { method: "POST", body: '{"prompt":"x","photos":[{"path":{},"base64":[]}]}' }],
	["/mcp", { method: "POST", body: '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"edit_image","arguments":"x"}}' }],
	["/mcp", { method: "POST", body: '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"edit_image","arguments":{"prompt":"x","image_paths":["/dev/zero"]}}}' }],
	["/mcp", { method: "POST", body: "[]" }],
	["/mcp", { method: "POST", body: '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":null}' }],
	["/mcp", { method: "POST", body: '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"generate_image","arguments":"x"}}' }],
	["*", { method: "OPTIONS" }],
	["//", { method: "POST", body: '{"model":"local"}' }],
]) {
	test(`${options?.method ?? "GET"} ${path} with ${options?.body ?? "no body"} does not end the router`, async () => {
		provider.answer = "HTTP/1.1 200 OK\r\ncontent-length: 2\r\n\r\n{}";
		await send(path, options);
	});
}

for (const [scenario, answer] of [
	["a status that does not exist", "HTTP/1.1 099 Odd\r\ncontent-length: 2\r\n\r\n{}"],
	["something that is not HTTP", "hello\r\n\r\n"],
	["nothing", ""],
	["a header that never ends", `HTTP/1.1 200 OK\r\nx-long: ${"a".repeat(100_000)}\r\n\r\n`],
	["a change of protocol", "HTTP/1.1 101 Switching Protocols\r\nconnection: upgrade\r\nupgrade: x\r\n\r\n"],
]) {
	test(`a provider that sends ${scenario} gives 502`, async () => {
		provider.answer = answer;
		const { status, text } = await sendMessage("local");
		assert.equal(status, 502);
		assert.match(JSON.parse(text).error.message, /^claude-router: /);
	});
}

test("an answer the provider cuts off is cut off for the client too", async () => {
	provider.answer = (socket) => {
		socket.write("HTTP/1.1 200 OK\r\ncontent-length: 100\r\n\r\n{");
		setTimeout(() => socket.destroy(), 50);
	};
	assert.equal((await sendMessage("local")).isCut, true);
});

const writeEndlessly = (start) => (socket) => {
	let sentCount = 0;
	const sendMore = () => {
		while (!socket.destroyed && sentCount < 600) {
			sentCount += 1;
			if (!socket.write(megabyte)) return;
		}
		socket.end();
	};
	socket.on("drain", sendMore);
	socket.write(start);
	sendMore();
};

test("a chat answer of 600 MB on one line does not end the router", async () => {
	provider.answer = writeEndlessly('HTTP/1.1 200 OK\r\ncontent-type: text/event-stream\r\n\r\ndata: {"');
	assert.equal((await sendMessage("local")).status, 200);
});

const editingModel = JSON.stringify({ data: [{ id: "painter", model_type: "image", tasks: ["generation", "edit"] }] });

/** One provider that lists an image model and answers every image request with `answerImage`. */
function offerImageModel(answerImage) {
	router.saveRoutes(createRoutes({ providers: [createRoutes().providers[0]] }));
	provider.answer = (socket, request) => {
		if (request.startsWith("POST")) return typeof answerImage === "function" ? answerImage(socket) : socket.end(answerImage);
		socket.end(`HTTP/1.1 200 OK\r\ncontent-length: ${editingModel.length}\r\n\r\n${editingModel}`);
	};
}

function createImageCalls() {
	const folder = mkdtempSync(join(tmpdir(), "router-hostile-"));
	const photoPath = join(folder, "photo.png");
	copyFileSync(new URL("../assets/icon.png", import.meta.url), photoPath);
	const input = { prompt: "a fox", model: "painter", size: "512x512", output_path: join(folder, "fox.png") };
	return { folder, calls: { generate_image: input, edit_image: { ...input, image_paths: [photoPath] } } };
}

for (const toolName of ["generate_image", "edit_image"]) {
	test(`an answer of 600 MB to ${toolName} is refused`, async () => {
		offerImageModel(writeEndlessly('HTTP/1.1 200 OK\r\n\r\n{"data":[{"b64_json":"'));
		assert.match(await callTool(toolName, createImageCalls().calls[toolName]), /over 256 MB/);
	});

	test(`${toolName} follows no redirect, repeats no key and saves nothing`, async () => {
		const { folder, calls } = createImageCalls();
		const previousNames = readdirSync(folder);
		const refusal = JSON.stringify({ error: { message: `bad key ${omlxApiKey}` } });
		for (const [answer, message] of [
			["HTTP/1.1 307 Moved\r\nlocation: http://elsewhere.invalid/\r\ncontent-length: 0\r\n\r\n", /answered HTTP 307/],
			[`HTTP/1.1 500 Broken\r\ncontent-length: ${refusal.length}\r\n\r\n${refusal}`, /bad key \*\*\*/],
			["hello\r\n\r\n", /stopped answering/],
		]) {
			offerImageModel(answer);
			assert.match(await callTool(toolName, calls[toolName]), message);
		}
		assert.deepEqual(readdirSync(folder), previousNames);
	});
}

for (const status of [301, 302, 303, 307, 308]) {
	test(`a provider that redirects with ${status} gives 502, and its address does not reach the client`, async () => {
		provider.answer = `HTTP/1.1 ${status} Moved\r\nlocation: http://elsewhere.invalid/\r\ncontent-length: 0\r\n\r\n`;
		const { status: answeredStatus, headers, text } = await sendMessage("local");
		assert.equal(answeredStatus, 502);
		assert.equal(headers.location, undefined);
		assert.match(text, new RegExp(`redirect.*HTTP ${status}`));
	});
}

test("a provider that repeats the key it got in an error does not pass it on", async () => {
	for (const [model, key] of [["local", omlxApiKey], ["keyed-model", ownApiKey]]) {
		const body = JSON.stringify({ error: { message: `bad key ${key}` } });
		provider.answer = `HTTP/1.1 401 Unauthorized\r\ncontent-length: ${body.length}\r\n\r\n${body}`;
		const { status, text } = await sendMessage(model);
		assert.deepEqual([status, JSON.parse(text)], [401, { error: { message: "bad key ***" } }]);
	}
});

test("damaged oMLX settings are named by their path, without their content", async () => {
	writeFileSync(join(router.homeDir, ".omlx", "settings.json"), `{"auth":{"api_key":${omlxApiKey}"}}`);
	for (const { status, text } of [await send("/health"), await sendMessage("local")]) {
		assert.ok(status >= 500);
		assert.match(text, /\.omlx\/settings\.json is not valid JSON/);
	}
	assert.ok(!provider.requests.some((request) => request.startsWith("POST")));
});

for (const [scenario, text] of [
	["cut in half", `{"providers":[{"id":"keyed","apiKey":${ownApiKey}`],
	["empty", ""],
	["not an object", "[]"],
]) {
	test(`with a routes file that is ${scenario}, a local model gets a clear error and Claude still answers`, async () => {
		writeFileSync(router.providerRoutesPath, text);
		const refused = await sendMessage("keyed-model");
		assert.equal(refused.status, 500);
		assert.match(refused.text, /provider-routes\.json is not valid/);
		assert.equal(provider.requests.length, 0, "the conversation went to another provider");
		assert.equal((await sendMessage("claude-any")).status, 200);
		assert.equal(anthropic.requestCount, 1);
		const health = await send("/health");
		assert.equal(health.status, 503);
		assert.match(JSON.parse(health.text).message, /provider-routes\.json is not valid/);
		assert.match(await callTool("list_image_models", {}), /provider-routes\.json is not valid/);
	});
}

test("damaged image settings are named by their path, without their content", async () => {
	writeFileSync(router.imageSettingsPath, `{"note":${ownApiKey}`);
	provider.answer = "HTTP/1.1 200 OK\r\ncontent-length: 2\r\n\r\n{}";
	assert.equal((await sendMessage("local")).status, 200);
	assert.match(router.getLogText(), /image-settings\.json is not valid JSON/);
});

test("a login in a saved address is not shown", async () => {
	router.saveRoutes(createRoutes({ providers: [{ id: "omlx", name: "oMLX", kind: "omlx", baseUrl: `http://user:secret-login@127.0.0.1:${provider.port}` }] }));
	provider.answer = "HTTP/1.1 200 OK\r\ncontent-length: 11\r\n\r\n{\"data\":[]}";
	assert.equal(JSON.parse((await send("/health")).text).providers[0].baseUrl, `http://127.0.0.1:${provider.port}`);
	await callTool("list_image_models", {});
});
