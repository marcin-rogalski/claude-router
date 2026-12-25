import { readFileSync, writeFile } from "node:fs";
import http from "node:http";
import https from "node:https";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { pipeline } from "node:stream";
import { fileURLToPath } from "node:url";
import { readAnswer } from "./bounded-answer.mjs";
import { generateImage } from "./image-generation.mjs";
import { createImageJob } from "./image-job.mjs";
import { createImageJobEndpoint } from "./image-job-endpoint.mjs";
import { createImageTools } from "./image-tools.mjs";
import { createLocalRequestCheck, sendJson } from "./local-requests.mjs";
import { parseJsonFile } from "./json-file.mjs";
import { createMcpEndpoint } from "./mcp-endpoint.mjs";
import { makeMedia } from "./media-generation.mjs";
import { createMediaJob } from "./media-job.mjs";
import { mediaKinds } from "./media-kinds.mjs";
import { createMediaQueue } from "./media-queue.mjs";
import { providerHeader, routerPort } from "./router-port.mjs";
import {
	createDefaultProviderRoutes,
	findLocalTarget,
	findProviderApiKey,
	getProvider,
	isClaudeModel,
	listRoutedProviders,
	parseProviderRoutes,
	providerRoutesFileName,
} from "./providers.mjs";
import { createStudioJobsEndpoint, studioJobsPath } from "./studio-jobs-endpoint.mjs";
import { createStudioTools } from "./studio-tools.mjs";

// The tests start a router on a free port; the plugin and the hook always use routerPort.
const listenPort = Number(process.env.CLAUDE_ROUTER_PORT ?? routerPort);
const runtimeDir = dirname(fileURLToPath(import.meta.url));
const providerRoutesPath = join(runtimeDir, providerRoutesFileName);
const imageSettingsPath = join(runtimeDir, "image-settings.json");
const studioSettingsPath = join(runtimeDir, "studio-settings.json");
const anthropicHost = "api.anthropic.com";
const hopByHopHeaders = new Set([
	"connection",
	"keep-alive",
	"proxy-connection",
	"transfer-encoding",
	"upgrade",
	"host",
]);

// Damaged settings cost the images and the Studio their defaults, never the chat its routes.
function findSavedSettings(path) {
	try {
		return parseJsonFile(readFileSync(path, "utf8"), path);
	} catch (error) {
		if (error.code !== "ENOENT") console.error(`cannot read ${path}: ${error.message}`);
		return undefined;
	}
}

// Read on every request so a model pinned in the plugin panel routes without a restart.
function getProviderRoutes() {
	let text;
	try {
		text = readFileSync(providerRoutesPath, "utf8");
	} catch (error) {
		if (error.code === "ENOENT") return createDefaultProviderRoutes(homedir());
		throw error;
	}
	return parseProviderRoutes(text, findSavedSettings(imageSettingsPath), findSavedSettings(studioSettingsPath));
}

function findTarget(model, providerId) {
	try {
		const routes = getProviderRoutes();
		if (providerId !== undefined && !isClaudeModel(model)) return { provider: getProvider(routes, providerId), model };
		return findLocalTarget(routes, model);
	} catch (error) {
		if (!isClaudeModel(model)) throw error;
		// Without readable routes Claude keeps working; only a Haiku route is lost until the file is mended.
		console.error(`cannot read the routes: ${error.message}`);
		return undefined;
	}
}

function findRequestedModel(body) {
	try {
		const model = JSON.parse(body.toString("utf8"))?.model;
		return typeof model === "string" ? model : undefined;
	} catch {
		return undefined;
	}
}

function listForwardedHeaders(headers) {
	return Object.fromEntries(
		Object.entries(headers).filter(([name]) => !hopByHopHeaders.has(name)),
	);
}

const usagePath = join(runtimeDir, "usage.json");
const rateLimitWindows = [
	{ id: "5h", lengthMs: 5 * 60 * 60 * 1000 },
	{ id: "7d", lengthMs: 7 * 24 * 60 * 60 * 1000 },
];
let latestUsage = findSavedUsage();

function findSavedUsage() {
	try {
		return JSON.parse(readFileSync(usagePath, "utf8"));
	} catch {
		return undefined;
	}
}

function recordRateLimitHeaders(headers) {
	const windows = rateLimitWindows
		.filter(({ id }) => headers[`anthropic-ratelimit-unified-${id}-utilization`] !== undefined)
		.map(({ id, lengthMs }) => ({
			id,
			lengthMs,
			usedFraction: Number(headers[`anthropic-ratelimit-unified-${id}-utilization`]),
			resetsAtMs: Number(headers[`anthropic-ratelimit-unified-${id}-reset`]) * 1000,
			status: headers[`anthropic-ratelimit-unified-${id}-status`] ?? "unknown",
		}));
	if (windows.length === 0) return;
	latestUsage = { observedAtMs: Date.now(), windows };
	writeFile(usagePath, JSON.stringify(latestUsage), (error) => {
		if (error) console.error(`cannot save ${usagePath}: ${error.message}`);
	});
}

function sendRouterError(response, status, message) {
	if (response.headersSent) {
		response.destroy();
		return;
	}
	response.writeHead(status, { "content-type": "application/json" });
	response.end(
		JSON.stringify({ type: "error", error: { type: "api_error", message: `claude-router: ${message}` } }),
	);
}

const toolUseRetentionMs = 6 * 60 * 60 * 1000;
const localToolUsesById = new Map();

function recordLocalToolUse(id, { provider, model }) {
	const nowMs = Date.now();
	localToolUsesById.set(id, { model, providerId: provider.id, recordedAtMs: nowMs });
	for (const [recordedId, toolUse] of localToolUsesById) {
		if (nowMs - toolUse.recordedAtMs < toolUseRetentionMs) break;
		localToolUsesById.delete(recordedId);
	}
}

function listToolUseIdsFromEvent(event) {
	if (event?.content_block?.type === "tool_use") return [event.content_block.id];
	if (Array.isArray(event?.content)) return event.content.filter((block) => block?.type === "tool_use").map((block) => block.id);
	return [];
}

const maxRecordedTextLength = 16 * 1024 * 1024;

function recordToolUsesInText(text, localTarget) {
	const payload = text.startsWith("data:") ? text.slice(5) : text;
	try {
		for (const id of listToolUseIdsFromEvent(JSON.parse(payload))) recordLocalToolUse(id, localTarget);
	} catch {}
}

/** An event stream holds one JSON text per line; any other answer is one JSON text as a whole. */
function recordToolUses(answer, localTarget) {
	const isOneText = String(answer.headers["content-type"]).includes("application/json");
	let parts = [];
	let textLength = 0;
	const append = (text) => {
		textLength += text.length;
		// A provider that never ends its line must not fill the memory.
		if (textLength > maxRecordedTextLength) parts = [];
		else parts.push(text);
	};
	const endText = () => {
		if (parts.length > 0) recordToolUsesInText(parts.join(""), localTarget);
		parts = [];
		textLength = 0;
	};
	answer.on("data", (chunk) => {
		const text = chunk.toString("utf8");
		const [firstText, ...nextTexts] = isOneText ? [text] : text.split("\n");
		append(firstText);
		for (const nextText of nextTexts) {
			endText();
			append(nextText);
		}
	});
	answer.on("end", endText);
}

function createProviderRequestOptions(provider, path) {
	const baseUrl = new URL(provider.baseUrl);
	return {
		transport: baseUrl.protocol === "https:" ? https : http,
		options: {
			host: baseUrl.hostname,
			port: baseUrl.port || (baseUrl.protocol === "https:" ? 443 : 80),
			path: `${baseUrl.pathname.replace(/\/$/, "")}${path}`,
		},
	};
}

function replaceRequestedModel(body, model) {
	return Buffer.from(JSON.stringify({ ...JSON.parse(body.toString("utf8")), model }));
}

// All that Claude Code sends with a model: https://code.claude.com/docs/en/llm-gateway-protocol#api-formats
const modelRequestPattern = /^\/v1\/messages(\/count_tokens)?(\?|$)/;

const isModelRequest = ({ method, url }) => method === "POST" && modelRequestPattern.test(url);

const maxErrorAnswerBytes = 1024 * 1024;

// A provider may repeat the key it was sent, and what the client gets ends up in a transcript.
async function sendErrorAnswer(response, upstreamResponse, apiKey) {
	const text = (await readAnswer(upstreamResponse, maxErrorAnswerBytes)).toString("utf8").replaceAll(apiKey, "***");
	const headers = { ...listForwardedHeaders(upstreamResponse.headers), "content-length": String(Buffer.byteLength(text)) };
	response.writeHead(upstreamResponse.statusCode, headers);
	response.end(text);
}

function forwardRequest(request, response, originalBody, model) {
	const headers = listForwardedHeaders(request.headers);
	let transport;
	let options;
	let body = originalBody;
	let target = "anthropic";
	let apiKey;
	const localTarget = findTarget(model, headers[providerHeader]);
	delete headers[providerHeader];
	const isLocal = localTarget !== undefined;
	if (isLocal) {
		if (!isModelRequest(request)) {
			sendRouterError(response, 404, "a provider gets only POST /v1/messages and /v1/messages/count_tokens");
			return "refused";
		}
		const { provider } = localTarget;
		target = localTarget.model === model ? provider.id : `${provider.id} as ${localTarget.model}`;
		if (localTarget.model !== model) body = replaceRequestedModel(originalBody, localTarget.model);
		apiKey = findProviderApiKey(provider, homedir());
		// The Anthropic credential must never reach a local provider.
		delete headers["x-api-key"];
		delete headers.authorization;
		delete headers["accept-encoding"];
		if (apiKey) headers.authorization = `Bearer ${apiKey}`;
		({ transport, options } = createProviderRequestOptions(provider, request.url));
	} else {
		transport = https;
		options = { host: anthropicHost, port: 443, servername: anthropicHost, path: request.url };
		headers.host = anthropicHost;
	}
	headers["content-length"] = String(body.length);
	let hasAnswer = false;
	const sendUpstreamError = (error) => sendRouterError(response, 502, `${options.host}: ${error.message}`);
	const upstream = transport.request({ ...options, method: request.method, headers }, (upstreamResponse) => {
		hasAnswer = true;
		try {
			if (isLocal) {
				// The client would follow with its own headers, the Anthropic credential among them.
				if (upstreamResponse.statusCode >= 300 && upstreamResponse.statusCode < 400) {
					throw new Error(`the provider answered with a redirect (HTTP ${upstreamResponse.statusCode}), and those are not followed`);
				}
				if (apiKey && upstreamResponse.statusCode >= 400) {
					sendErrorAnswer(response, upstreamResponse, apiKey).catch(sendUpstreamError);
					return;
				}
				recordToolUses(upstreamResponse, localTarget);
			} else recordRateLimitHeaders(upstreamResponse.headers);
			response.writeHead(upstreamResponse.statusCode ?? 502, listForwardedHeaders(upstreamResponse.headers));
			// An answer that breaks off closes the client's connection too, so the client does not wait for the rest.
			pipeline(upstreamResponse, response, () => {});
		} catch (error) {
			upstreamResponse.destroy();
			sendUpstreamError(error);
		}
	});
	upstream.on("error", sendUpstreamError);
	upstream.on("close", () => {
		if (!hasAnswer && !response.headersSent) sendUpstreamError(new Error("the connection closed without an answer"));
	});
	response.on("close", () => upstream.destroy());
	upstream.end(body);
	return target;
}

function fetchProviderReachability(provider) {
	return new Promise((resolve) => {
		const apiKey = findProviderApiKey(provider, homedir());
		const { transport, options } = createProviderRequestOptions(provider, "/v1/models");
		const probe = transport.get(
			{ ...options, headers: apiKey ? { authorization: `Bearer ${apiKey}` } : {}, timeout: 2000 },
			(probeResponse) => {
				probeResponse.resume();
				resolve({ isReachable: probeResponse.statusCode === 200, status: probeResponse.statusCode });
			},
		);
		probe.on("timeout", () => probe.destroy(new Error("timeout")));
		probe.on("error", (error) => resolve({ isReachable: false, error: error.message }));
	});
}

async function sendHealth(response) {
	let routes;
	try {
		routes = getProviderRoutes();
	} catch (error) {
		return sendJson(response, 503, { isHealthy: false, hasRoutes: false, message: error.message, router: { port: listenPort }, providers: [] });
	}
	const providers = await Promise.all(
		listRoutedProviders(routes).map(async (provider) => {
			const summary = { id: provider.id, name: provider.name, baseUrl: provider.baseUrl };
			try {
				return { ...summary, ...(await fetchProviderReachability(provider)) };
			} catch (error) {
				return { ...summary, isReachable: false, error: error.message };
			}
		}),
	);
	const hasProviders = routes.providers.length > 0;
	const isHealthy = hasProviders && providers.every((provider) => provider.isReachable);
	response.writeHead(isHealthy ? 200 : 503, { "content-type": "application/json" });
	const message = hasProviders ? undefined : "no provider is configured";
	response.end(JSON.stringify({ isHealthy, hasProviders, message, router: { port: listenPort }, providers }));
}

const { hasNoForeignOrigin, isFromThisMac } = createLocalRequestCheck(listenPort);
const ownAddressPattern = /^\/(health|usage|tool-uses\/.*)$/;
const homeDir = homedir();
const createMakingOptions = () => ({ routes: getProviderRoutes(), homeDir, findApiKey: (provider) => findProviderApiKey(provider, homeDir), fetch });

const queue = createMediaQueue();

function generateOwnerImage({ providerId, photoPaths, ...input }, { photos, signal, onStart }) {
	return queue.runInTurn(() => generateImage(input, { ...createMakingOptions(), providerId, photos, isOwnerRequest: true, signal }), { signal, onStart });
}

const handleImageJobRequest = createImageJobEndpoint({ imageJob: createImageJob({ generate: generateOwnerImage }), isFromThisMac });

const createStudioJob = ({ id }) =>
	createMediaJob({
		async make(_request, { input, signal, onStart }) {
			const makeOwnerFile = () => makeMedia(id, input, { ...createMakingOptions(), isOwnerRequest: true, signal });
			// The panel reads a long text from the file, not with every look at the job.
			const { text: _text, ...file } = await queue.runInTurn(makeOwnerFile, { signal, onStart });
			return { file };
		},
	});

const handleStudioJobRequest = createStudioJobsEndpoint({ jobsByKind: Object.fromEntries(mediaKinds.map((kind) => [kind.id, createStudioJob(kind)])), isFromThisMac });

const handleMcpRequest = createMcpEndpoint({
	serverInfo: { name: "claude-router", title: "Claude Router", version: "1.0.0" },
	instructions: "Generates and edits images, reads texts aloud, transcribes recordings and draws SVG with models on the user's own machine.",
	tools: [createImageTools, createStudioTools].flatMap((createTools) => createTools({ homeDir, createOptions: createMakingOptions, queue })),
	isFromThisMac,
});

async function readRequestBody(request) {
	const chunks = [];
	for await (const chunk of request) chunks.push(chunk);
	return Buffer.concat(chunks);
}

async function handleRequest(request, response) {
	if (request.url === "/mcp") return handleMcpRequest(request, response);
	if (request.url === "/images/job") return handleImageJobRequest(request, response);
	if (request.url.startsWith(studioJobsPath)) return handleStudioJobRequest(request, response);
	// A container reaches the router under another host name, so a forwarded request is judged by its Origin alone.
	const isAllowed = ownAddressPattern.test(request.url) ? isFromThisMac(request) : hasNoForeignOrigin(request);
	if (!isAllowed) {
		request.resume();
		return sendRouterError(response, 403, "web pages may not use this address");
	}
	if (request.method === "GET" && request.url === "/health") return sendHealth(response);
	if (request.method === "GET" && request.url.startsWith("/tool-uses/")) {
		const toolUse = localToolUsesById.get(decodeURIComponent(request.url.slice("/tool-uses/".length)));
		return sendJson(response, toolUse ? 200 : 404, toolUse ?? { error: "not a local model tool use" });
	}
	if (request.method === "GET" && request.url === "/usage") {
		if (latestUsage) return sendJson(response, 200, latestUsage);
		return response.writeHead(204).end();
	}
	const body = await readRequestBody(request);
	const model = findRequestedModel(body);
	let target = "error";
	try {
		target = forwardRequest(request, response, body, model);
	} finally {
		console.log(`${new Date().toISOString()} ${request.method} ${request.url} ${model ?? "-"} -> ${target}`);
	}
}

// One request must never end the process: every open answer and the image being made would go with it.
const server = http.createServer((request, response) => {
	handleRequest(request, response).catch((error) => sendRouterError(response, error instanceof URIError ? 400 : 500, error.message));
});

server.listen(listenPort, "127.0.0.1", () => {
	console.log(`claude-router on 127.0.0.1:${listenPort}, routes in ${providerRoutesPath}`);
});
