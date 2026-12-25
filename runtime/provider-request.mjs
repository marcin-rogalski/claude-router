import { randomUUID } from "node:crypto";
import http from "node:http";
import https from "node:https";
import { Readable } from "node:stream";
import { setImmediate as waitForEvents, setTimeout as waitMs } from "node:timers/promises";
import { readAnswer } from "./bounded-answer.mjs";
import { MediaError } from "./media-error.mjs";

// A provider can queue for minutes and then load the model; this only ends a request that will never answer.
const answerTimeoutMs = 15 * 60 * 1000;
// Far above anything a model makes, and below the longest text Node can hold.
const maxAnswerBytes = 256 * 1024 * 1024;
const sentPartBytes = 64 * 1024;
const earlyRefusalWaitMs = 100;
const maxErrorDetailLength = 500;

// A provider can refuse a large body by its headers and close: writing on would fail and lose its answer.
async function* splitRequest(requestBytes) {
	if (requestBytes.length > sentPartBytes) await waitMs(earlyRefusalWaitMs);
	for (let start = 0; start < requestBytes.length; start += sentPartBytes) {
		yield requestBytes.subarray(start, start + sentPartBytes);
		await waitForEvents();
	}
}

// Node's fetch gives up when response headers take longer than 300 s, and a job can queue that long.
function post(url, { headers, requestBytes, signal }) {
	return new Promise((resolve, reject) => {
		let hasResponse = false;
		const request = (url.startsWith("https:") ? https : http).request(url, { method: "POST", headers, signal }, (response) => {
			hasResponse = true;
			readAnswer(response, maxAnswerBytes).then((bytes) => {
				resolve({ status: response.statusCode, bytes });
				if (!request.writableFinished) request.destroy();
			}, reject);
		});
		request.on("error", (error) => {
			if (!hasResponse) reject(error);
		});
		request.flushHeaders();
		Readable.from(splitRequest(requestBytes)).pipe(request);
	});
}

export const createJsonBody = (fields) => ({ contentType: "application/json", requestBytes: Buffer.from(JSON.stringify(fields)) });

/**
 * `files` are `{ field, name, contentType, bytes }`. Give them neutral names, because a file name can say more than the owner wants to share.
 */
export function createMultipartBody(fields, files) {
	// `FormData` would turn every line break of a prompt into CRLF.
	const boundary = `----claude-router-${randomUUID()}`;
	const parts = [
		...Object.entries(fields)
			.filter(([, value]) => value !== undefined)
			.map(([name, value]) => ({ disposition: `name="${name}"`, content: String(value) })),
		...files.map(({ field, name, contentType, bytes }) => ({ disposition: `name="${field}"; filename="${name}"\r\nContent-Type: ${contentType}`, content: bytes })),
	];
	const encodedParts = parts.flatMap(({ disposition, content }) => [
		Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; ${disposition}\r\n\r\n`),
		Buffer.from(content),
		Buffer.from("\r\n"),
	]);
	return { contentType: `multipart/form-data; boundary=${boundary}`, requestBytes: Buffer.concat([...encodedParts, Buffer.from(`--${boundary}--\r\n`)]) };
}

export function findJson(bytes) {
	try {
		return JSON.parse(bytes.toString("utf8"));
	} catch {
		return undefined;
	}
}

function getErrorDetail(bytes, apiKey) {
	const text = bytes.toString("utf8");
	const body = findJson(bytes);
	const detail = body?.error?.message ?? body?.detail ?? body?.message ?? body?.error ?? text;
	const detailText = typeof detail === "string" ? detail : JSON.stringify(detail);
	const maskedText = apiKey ? detailText.replaceAll(apiKey, "***") : detailText;
	return maskedText.slice(0, maxErrorDetailLength) || "no details";
}

function createRefusal(provider, { status, bytes }, { apiKey, seconds }) {
	const { name } = provider;
	const detail = getErrorDetail(bytes, apiKey);
	if (status === 507) return new MediaError("outOfMemory", { provider: name, seconds, detail }, `${name} got no memory for the model after ${seconds} s: ${detail}`);
	if (status === 400 || status === 422) return new MediaError("requestRefused", { provider: name, detail }, `${name} refused the request: ${detail}`);
	if (status === 401 || status === 403) return new MediaError("apiKeyRefused", { provider: name, status }, `${name} refused the API key of this provider (HTTP ${status})`);
	return new MediaError("badStatus", { provider: name, status, detail }, `${name} answered HTTP ${status}: ${detail}`);
}

/**
 * Sends one heavy job to a provider and waits for the whole answer, however long the model takes.
 * Every failure of the provider is a `MediaError`.
 * @returns {Promise<{ bytes: Buffer, seconds: number }>}
 */
export async function postToProvider(provider, { path, apiKey, headers, body, signal, getNowMs = Date.now }) {
	if (signal.aborted) throw new Error("the job was cancelled");
	const startedAtMs = getNowMs();
	const timeoutSignal = AbortSignal.timeout(answerTimeoutMs);
	const { contentType, requestBytes } = body;
	const sentHeaders = { ...headers, "content-type": contentType, "content-length": String(requestBytes.length), ...(apiKey && { authorization: `Bearer ${apiKey}` }) };
	let answer;
	try {
		answer = await post(`${provider.baseUrl.replace(/\/$/, "")}${path}`, { headers: sentHeaders, requestBytes, signal: AbortSignal.any([signal, timeoutSignal]) });
	} catch (error) {
		if (signal.aborted) throw new Error("the job was cancelled");
		const { name, baseUrl } = provider;
		const minutes = answerTimeoutMs / 60_000;
		if (timeoutSignal.aborted) throw new MediaError("timedOut", { provider: name, minutes }, `${name} did not finish in ${minutes} minutes`);
		if (error.code === "ANSWER_TOO_LARGE") {
			const maxMegabytes = maxAnswerBytes / 1024 ** 2;
			throw new MediaError("answerTooLarge", { provider: name, maxMegabytes }, `${name} sent an answer over ${maxMegabytes} MB, so nothing was saved`);
		}
		const reason = error.code ?? error.message;
		throw new MediaError("stoppedAnswering", { provider: name, address: baseUrl, reason }, `${name} at ${baseUrl} stopped answering (${reason})`);
	}
	const seconds = Math.round((getNowMs() - startedAtMs) / 1000);
	if (answer.status !== 200) throw createRefusal(provider, answer, { apiKey, seconds });
	return { bytes: answer.bytes, seconds };
}
