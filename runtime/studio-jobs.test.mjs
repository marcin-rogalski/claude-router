import assert from "node:assert/strict";
import { readFileSync, readdirSync, existsSync } from "node:fs";
import http from "node:http";
import { join } from "node:path";
import { after, before, beforeEach, test } from "node:test";
import { drawing, startMediaProvider, waitFor } from "./fixtures/media-provider.mjs";
import { createWav } from "./fixtures/wav.mjs";
import { dictionariesByLanguage } from "./i18n/translator.mjs";
import { mediaKinds } from "./media-kinds.mjs";
import { findFreePort, startTestRouter } from "./router-harness.mjs";

const omlxApiKey = "omlx-test-key";
const recording = { path: "/somewhere/Notatka głosowa.m4a", base64: createWav({ seconds: 1 }).toString("base64") };
let provider;
let router;

before(async () => {
	provider = await startMediaProvider();
	router = await startTestRouter({ omlxApiKey, routes: provider.createRoutes() });
});

beforeEach(async () => {
	for (const { id } of mediaKinds) await ask(id, "DELETE");
	provider.reset();
	router.saveRoutes(provider.createRoutes());
});

after(() => {
	router?.stop();
	provider?.server.close();
});

function ask(kind, method = "GET", body, headers = {}) {
	return new Promise((resolve, reject) => {
		const request = http.request({ host: "127.0.0.1", port: router.port, path: `/studio/jobs/${kind}`, method, headers }, (response) => {
			const chunks = [];
			response.on("data", (chunk) => chunks.push(chunk));
			response.on("end", () => {
				const text = Buffer.concat(chunks).toString("utf8");
				resolve({ status: response.statusCode, body: text ? JSON.parse(text) : undefined });
			});
		});
		request.on("error", reject);
		request.end(body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body));
	});
}

const waitForPhase = (kind, phase) => waitFor(async () => {
	const { body } = await ask(kind);
	return body.phase === phase ? body : undefined;
});

async function make(kind, body) {
	const { status } = await ask(kind, "POST", body);
	assert.equal(status, 202);
	return waitForPhase(kind, "finished");
}

test("speech is saved as a WAV in the music folder, with its length", async () => {
	const job = await make("speech", { text: "Dzień dobry", voice: "anna", providerId: "omlx", model: "speaker" });
	assert.equal(job.text, "Dzień dobry");
	const { path, soundSeconds, provider: providerName, voice } = job.file;
	assert.match(path.slice(router.homeDir.length), /^\/Music\/claude-router\/\d{4}-\d\d-\d\d-\d{6}-dzien-dobry\.wav$/);
	assert.deepEqual([soundSeconds, providerName, voice], [2, "oMLX", "anna"]);
	assert.ok(readFileSync(path).equals(createWav({ seconds: 2 })));
	const [{ body, headers }] = provider.listRequests("/v1/audio/speech");
	assert.deepEqual(body, { model: "speaker", input: "Dzień dobry", voice: "anna", response_format: "wav" });
	assert.equal(headers.authorization, `Bearer ${omlxApiKey}`);
});

test("a recording becomes a text file named after it, and its own name never reaches the provider", async () => {
	const job = await make("transcript", { model: "listener", audioFile: recording });
	assert.deepEqual([job.sourcePath, JSON.stringify(job).includes("Dzień")], [recording.path, false]);
	assert.match(job.file.path, /Music\/claude-router\/.*-notatka-glosowa\.txt$/);
	assert.equal(readFileSync(job.file.path, "utf8"), "Dzień dobry.\n");
	const [{ body }] = provider.listRequests("/v1/audio/transcriptions");
	assert.deepEqual([body.model, body.response_format, body.file.name, body.file.type], ["listener", "json", "audio.wav", "audio/wav"]);
	assert.ok(body.file.bytes.equals(createWav({ seconds: 1 })));
});

test("a drawing goes to its own folder, without what the model wrote around it", async () => {
	const { file } = await make("vector", { text: "a dot" });
	assert.match(file.path.slice(router.homeDir.length), /^\/Pictures\/claude-router\/vectors\/.*-a-dot\.svg$/);
	assert.equal(readFileSync(file.path, "utf8"), `${drawing.replace("<svg", '<svg xmlns="http://www.w3.org/2000/svg"')}\n`);
	const [{ body }] = provider.listRequests("/v1/messages");
	assert.deepEqual([body.model, body.messages, body.stream], ["writer", [{ role: "user", content: "a dot" }], false]);
});

test("jobs of every kind take turns, and one that waits says so", async () => {
	provider.waitingPaths = ["/v1/audio/speech"];
	assert.equal((await ask("speech", "POST", { text: "first" })).body.isWaiting, undefined);
	await waitFor(() => provider.held.length === 1);
	assert.equal((await ask("vector", "POST", { text: "second" })).body.isWaiting, true);
	assert.equal((await ask("speech", "POST", { text: "third" })).status, 409);
	await new Promise((resolve) => setTimeout(resolve, 50));
	assert.equal(provider.listRequests("/v1/messages").length, 0);
	provider.held[0]();
	await waitForPhase("vector", "finished");
	assert.equal((await ask("speech")).body.phase, "finished");
});

test("a cancel ends a running job and a waiting one, and saves nothing", async () => {
	provider.waitingPaths = ["/v1/audio/speech"];
	await ask("speech", "POST", { text: "cancelled words" });
	await waitFor(() => provider.held.length === 1);
	await ask("vector", "POST", { text: "cancelled drawing" });
	assert.equal((await ask("vector", "DELETE")).body.phase, "cancelled");
	assert.equal((await ask("speech", "DELETE")).body.phase, "cancelled");
	await waitFor(() => provider.closedCount === 1);
	assert.equal(provider.listRequests("/v1/messages").length, 0);
	for (const folder of [["Music", "claude-router"], ["Pictures", "claude-router", "vectors"]]) {
		const dir = join(router.homeDir, ...folder);
		assert.deepEqual((existsSync(dir) ? readdirSync(dir) : []).filter((name) => name.includes("cancelled")), []);
	}
});

test("a provider that is slow to list its models is called slow, not without the model", async () => {
	provider.waitingPaths = ["/v1/models"];
	await ask("speech", "POST", { text: "x", providerId: "omlx", model: "speaker" });
	const { errorCode, errorParams, error } = await waitFor(async () => {
		await new Promise((resolve) => setTimeout(resolve, 50));
		const { body } = await ask("speech");
		return body.phase === "failed" ? body : undefined;
	});
	assert.deepEqual([errorCode, errorParams], ["providerTooSlow", { provider: "oMLX", seconds: 5 }], error);
	for (const dictionary of Object.values(dictionariesByLanguage)) assert.match(dictionary["mediaError.providerTooSlow"], /\{provider\}.*\{seconds\}/);
});

test("the drawing is found inside another one, before talk about its tags and after a draft", async () => {
	const nested = '<svg viewBox="0 0 9 9"><svg x="1"><circle r="3"/></svg><rect width="3"/></svg>';
	const draft = '<svg><line x1="1"/></svg>';
	const cases = [
		[nested, nested],
		[`${drawing}\nThe closing </svg> tag ends it.`, drawing],
		[`An <svg> element:\n${drawing}\nIt has no nested <svg> </svg> inside.`, drawing],
		[`${draft} Better:\n${nested}\nDone </svg>.`, nested],
		[`<think>${draft}</think>${drawing}`, drawing],
	];
	for (const [text, expected] of cases) {
		provider.answers["/v1/messages"] = (response, sendJson) => sendJson(response, { content: [{ type: "text", text }], stop_reason: "end_turn" });
		const { file } = await make("vector", { text: "x" });
		assert.equal(readFileSync(file.path, "utf8"), `${expected.replace("<svg", '<svg xmlns="http://www.w3.org/2000/svg"')}\n`, text);
	}
});

test("every failure carries a code that each dictionary has, with the values it needs", async () => {
	const downUrl = `http://127.0.0.1:${await findFreePort()}`;
	const withDefault = { studioSettings: { defaultModels: { speech: { providerId: "omlx", model: "gone" } } } };
	const twoSpeakers = [{ id: "a", model_type: "audio_tts" }, { id: "b", model_type: "audio_tts" }];
	const sendAnswer = (body) => (response, sendJson) => sendJson(response, body);
	const sendText = (text, stop_reason = "end_turn") => ({ "/v1/messages": sendAnswer({ content: [{ type: "text", text }], stop_reason }) });
	const cases = [
		["speech", { request: { text: " " } }, "emptyText", {}],
		["speech", { request: { text: "x".repeat(10_001) } }, "textTooLong", { max: 10_000 }],
		["speech", { routes: { providers: [{ id: "o", name: "Ollama", kind: "ollama", baseUrl: `http://127.0.0.1:${provider.port}` }], defaultProviderId: "o" }, answers: { "/api/tags": sendAnswer({ models: [{ name: "kokoro", capabilities: ["speech"] }] }) }, request: { text: "x".repeat(4097) } }, "textTooLong", { max: 4096 }],
		["speech", { routes: { providers: [] } }, "noProvider", {}],
		["speech", { models: [{ id: "writer", model_type: "llm" }] }, "noMediaModelOffered", {}],
		["speech", { routes: { providers: [{ id: "omlx", name: "oMLX", kind: "omlx", baseUrl: downUrl }] } }, "noMediaModelAvailable", { failures: `oMLX (${downUrl}, ECONNREFUSED)` }],
		["speech", { models: twoSpeakers }, "noDefaultMediaModel", {}],
		["speech", { routes: withDefault }, "mediaModelGone", { model: "gone" }],
		["speech", { request: { text: "x", model: "writer" } }, "modelCannotDoThis", { model: "writer" }],
		["speech", { answers: { "/v1/audio/speech": sendAnswer({ ok: true }) } }, "noSoundInAnswer", { provider: "oMLX" }],
		["speech", { answers: { "/v1/audio/speech": (response, sendJson) => sendJson(response, { error: { message: `no ${omlxApiKey}` } }, 400) } }, "requestRefused", { provider: "oMLX", detail: "no ***" }],
		["speech", { answers: { "/v1/audio/speech": (response) => response.writeHead(200).write(createWav({ seconds: 1 }).subarray(0, 100), () => response.destroy()) } }, "stoppedAnswering", undefined],
		["transcript", { request: {} }, "noAudioFile", {}],
		["transcript", { request: { audioFile: recording }, answers: { "/v1/audio/transcriptions": sendAnswer({ segments: [] }) } }, "noTextInAnswer", { provider: "oMLX" }],
		["transcript", { request: { audioFile: recording }, answers: { "/v1/audio/transcriptions": sendAnswer({ text: " " }) } }, "noSpeechHeard", {}],
		["vector", { answers: sendText("I cannot draw.") }, "noVectorInAnswer", { provider: "oMLX" }],
		["vector", { answers: sendText("<svg><rect", "max_tokens") }, "vectorCutOff", { max: 16_000 }],
		["vector", { answers: sendText('<svg><g/><svg x="1"><rect/></svg><path', "max_tokens") }, "vectorCutOff", { max: 16_000 }],
		["vector", { answers: sendText('<svg><g/><svg x="1"><rect/></svg>') }, "vectorDamaged", {}],
		["vector", { answers: sendText(`<svg>${'<path stroke-dasharray="0.0001" d="M0 0L100 100"/>'.repeat(2000)}</svg>`) }, "vectorTooComplex", {}],
		["vector", { answers: sendText("<svg><g></svg>") }, "vectorDamaged", {}],
	];
	for (const [kind, { request = { text: "x" }, routes, models, answers }, code, params] of cases) {
		provider.reset();
		if (models) provider.models = models;
		if (answers) provider.answers = answers;
		router.saveRoutes(provider.createRoutes(routes));
		await ask(kind, "POST", request);
		const job = await waitForPhase(kind, "failed");
		assert.equal(job.errorCode, code, job.error);
		if (params) assert.deepEqual(job.errorParams, params);
		for (const dictionary of Object.values(dictionariesByLanguage)) {
			const text = dictionary[`mediaError.${code}`];
			assert.deepEqual([...text.matchAll(/\{(\w+)\}/g)].map((match) => match[1]).sort(), Object.keys(job.errorParams).sort(), code);
		}
	}
});

test("a file that is not a recording is refused before a job starts", async () => {
	const { body: jobBefore } = await ask("transcript");
	for (const [audioFile, message] of [[{ path: "/etc/hosts", base64: "eHh4" }, /not a sound recording/], [{ path: "/a.wav" }, /needs a path and base64/]]) {
		const { status, body } = await ask("transcript", "POST", { audioFile });
		assert.equal(status, 400);
		assert.match(body.error, message);
	}
	assert.deepEqual((await ask("transcript")).body, jobBefore);
});

test("a web page can neither start, read nor cancel a job, and the caller cannot choose where a file is saved", async () => {
	for (const headers of [{ host: "evil.example" }, { origin: "https://evil.example" }, { origin: "null" }]) {
		for (const method of ["GET", "POST", "DELETE"]) assert.equal((await ask("speech", method, method === "POST" ? { text: "x" } : undefined, headers)).status, 403);
	}
	assert.ok((await make("speech", { text: "x", outputPath: "/tmp/elsewhere.wav", output_path: "/tmp/elsewhere.wav" })).file.path.startsWith(router.homeDir));
	for (const kind of ["dance", "", "speech/", "constructor"]) assert.equal((await ask(kind)).status, 404);
	assert.equal((await ask("speech", "PUT", {})).status, 405);
	assert.equal((await ask("speech", "POST", "null")).status, 400);
});
