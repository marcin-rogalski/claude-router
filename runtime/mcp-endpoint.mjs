import { randomUUID } from "node:crypto";

const supportedProtocolVersions = ["2025-11-25", "2025-06-18", "2025-03-26"];
const maxBodyBytes = 1024 * 1024;
// Claude Code ends an HTTP tool call after 5 minutes without a response or progress.
const defaultProgressIntervalMs = 10 * 1000;
const errorCodes = { parse: -32700, invalidRequest: -32600, methodNotFound: -32601, invalidParams: -32602 };

class RpcError extends Error {
	constructor(code, message) {
		super(message);
		this.name = "RpcError";
		this.code = code;
	}
}

function sendJson(response, status, body, headers = {}) {
	response.writeHead(status, { "content-type": "application/json", ...headers });
	response.end(JSON.stringify(body));
}

const createErrorMessage = (id, code, message) => ({ jsonrpc: "2.0", id, error: { code, message } });

function readBody(request) {
	return new Promise((resolve, reject) => {
		const chunks = [];
		let length = 0;
		request.on("data", (chunk) => {
			length += chunk.length;
			if (length > maxBodyBytes) reject(new RpcError(errorCodes.invalidRequest, "the request is too large"));
			else chunks.push(chunk);
		});
		request.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
		request.on("error", reject);
	});
}

async function readMessage(request) {
	const text = await readBody(request);
	let message;
	try {
		message = JSON.parse(text);
	} catch {
		throw new RpcError(errorCodes.parse, "the body is not JSON");
	}
	if (message?.jsonrpc !== "2.0") throw new RpcError(errorCodes.invalidRequest, "the body is not one JSON-RPC 2.0 message");
	return message;
}

/**
 * Serves tools over MCP's Streamable HTTP. It keeps no sessions, so a client goes on after a restart
 * without a new handshake. A tool is `{ definition, call(input, { signal }) }`; `call` returns MCP
 * content, and what it throws reaches the agent as the tool's error.
 */
export function createMcpEndpoint({ serverInfo, instructions, tools, port, progressIntervalMs = defaultProgressIntervalMs }) {
	const ownHosts = new Set([`127.0.0.1:${port}`, `localhost:${port}`, `[::1]:${port}`]);
	const ownOrigins = new Set([...ownHosts].map((host) => `http://${host}`));
	const callsByKey = new Map();

	// A page whose name was rebound to 127.0.0.1 still sends its own Host and Origin.
	function isFromThisMac({ headers }) {
		return ownHosts.has(headers.host?.toLowerCase()) && (headers.origin === undefined || ownOrigins.has(headers.origin));
	}

	// Request ids repeat between clients, so a call is known by its session too.
	function createCallKey(request, id) {
		const sessionId = request.headers["mcp-session-id"];
		return sessionId ? JSON.stringify([sessionId, id]) : undefined;
	}

	function initialise(params) {
		const requestedVersion = params?.protocolVersion;
		const protocolVersion = supportedProtocolVersions.includes(requestedVersion) ? requestedVersion : supportedProtocolVersions[0];
		return { protocolVersion, capabilities: { tools: {} }, serverInfo, instructions };
	}

	async function callTool(request, response, { id, params }) {
		const tool = tools.find(({ definition }) => definition.name === params?.name);
		if (!tool) throw new RpcError(errorCodes.invalidParams, `there is no tool ${params?.name}`);
		console.log(`${new Date().toISOString()} POST /mcp tools/call ${tool.definition.name}`);
		const controller = new AbortController();
		const callKey = createCallKey(request, id);
		if (callKey) callsByKey.set(callKey, controller);
		// Without a session to resume, a result for a closed connection has nowhere to go.
		response.on("close", () => controller.abort());
		response.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
		const sendEvent = (message) => response.write(`event: message\ndata: ${JSON.stringify(message)}\n\n`);
		const startedAtMs = Date.now();
		const progressToken = params._meta?.progressToken;
		const sendProgress = () => {
			const seconds = (Date.now() - startedAtMs) / 1000;
			if (progressToken === undefined) response.write(": working\n\n");
			else sendEvent({ jsonrpc: "2.0", method: "notifications/progress", params: { progressToken, progress: seconds, message: `working for ${Math.round(seconds)} s` } });
		};
		response.flushHeaders();
		const progressTimer = setInterval(sendProgress, progressIntervalMs);
		try {
			const content = await tool.call(params.arguments ?? {}, { signal: controller.signal });
			if (!controller.signal.aborted) sendEvent({ jsonrpc: "2.0", id, result: { content } });
		} catch (error) {
			const content = [{ type: "text", text: error.message }];
			if (!controller.signal.aborted) sendEvent({ jsonrpc: "2.0", id, result: { content, isError: true } });
		} finally {
			clearInterval(progressTimer);
			if (callKey) callsByKey.delete(callKey);
			response.end();
		}
	}

	function acceptNotification(request, response, { method, params }) {
		if (method === "notifications/cancelled") callsByKey.get(createCallKey(request, params?.requestId))?.abort();
		response.writeHead(202).end();
	}

	async function answerMessage(request, response, message) {
		const { id, method, params } = message;
		if (id === undefined || method === undefined) return acceptNotification(request, response, message);
		const sendResult = (result, headers) => sendJson(response, 200, { jsonrpc: "2.0", id, result }, headers);
		if (method === "initialize") return sendResult(initialise(params), { "mcp-session-id": randomUUID() });
		if (method === "ping") return sendResult({});
		if (method === "tools/list") return sendResult({ tools: tools.map(({ definition }) => definition) });
		if (method === "tools/call") return callTool(request, response, message);
		throw new RpcError(errorCodes.methodNotFound, `there is no method ${method}`);
	}

	return async function handleMcpRequest(request, response) {
		if (!isFromThisMac(request)) {
			sendJson(response, 403, createErrorMessage(null, errorCodes.invalidRequest, "only programs on this Mac may connect"));
			return;
		}
		// GET would open a stream for messages the server starts, and DELETE ends a session. There are neither.
		if (request.method !== "POST") {
			response.writeHead(405, { allow: "POST" }).end();
			return;
		}
		let message;
		try {
			message = await readMessage(request);
			await answerMessage(request, response, message);
		} catch (error) {
			if (response.headersSent) response.destroy();
			else sendJson(response, message ? 200 : 400, createErrorMessage(message?.id ?? null, error.code ?? errorCodes.invalidRequest, error.message));
		}
	};
}
