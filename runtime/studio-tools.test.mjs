import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, beforeEach, test } from "node:test";
import { startMediaProvider, waitFor } from "./fixtures/media-provider.mjs";
import { createWav } from "./fixtures/wav.mjs";
import { listMediaDetails } from "./media-details.mjs";
import { startTestRouter } from "./router-harness.mjs";

const anthropicCredential = "sk-ant-oat01-must-not-leave";
let provider;
let router;
let outputDir;
let recordingPath;

before(async () => {
	provider = await startMediaProvider();
	router = await startTestRouter({ omlxApiKey: "omlx-test-key", routes: provider.createRoutes() });
});

beforeEach(() => {
	provider.reset();
	router.saveRoutes(provider.createRoutes());
	outputDir = mkdtempSync(join(tmpdir(), "studio-tools-"));
	recordingPath = join(outputDir, "secret name.wav");
	writeFileSync(recordingPath, createWav({ seconds: 1 }));
});

after(() => {
	router?.stop();
	provider?.server.close();
});

async function call(name, input = {}) {
	const response = await fetch(`http://127.0.0.1:${router.port}/mcp`, {
		method: "POST",
		headers: { "content-type": "application/json", authorization: `Bearer ${anthropicCredential}` },
		body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: input } }),
	});
	const lines = (await response.text()).split("\n").filter((line) => line.startsWith("data: "));
	return JSON.parse(lines.at(-1).slice(6)).result;
}

async function getError(name, input) {
	const { content, isError } = await call(name, input);
	assert.equal(isError, true, JSON.stringify(content));
	return content[0].text;
}

const getValue = ({ content }) => JSON.parse(content[0].text);

test("each tool saves its file where the agent asked", async () => {
	const inputs = [
		["generate_speech", { text: "Hello", voice: "anna" }, "a.wav"],
		["transcribe_audio", { audio_path: recordingPath }, "b.txt"],
		["generate_vector", { prompt: "a dot" }, "c.svg"],
	];
	for (const [name, input, fileName] of inputs) {
		const path = join(outputDir, "new folder", fileName);
		const result = await call(name, { ...input, output_path: path });
		assert.equal(getValue(result).path, path);
		assert.ok(existsSync(path));
		assert.match(await getError(name, { ...input, output_path: path }), /already exists/);
		assert.match(await getError(name, { ...input, output_path: join(outputDir, "a.exe") }), /must end in/);
	}
	for (const { headers } of provider.requests) assert.ok(!JSON.stringify(headers).includes(anthropicCredential));
});

test("a transcript comes back as text, and the file keeps how it was made", async () => {
	const result = await call("transcribe_audio", { audio_path: recordingPath });
	assert.equal(result.content[1].text, "Dzień dobry.");
	const { path } = getValue(result);
	assert.equal(readFileSync(path, "utf8"), "Dzień dobry.\n");
	assert.equal(provider.listRequests("/v1/audio/transcriptions")[0].body.file.name, "audio.wav");
	// The details are kept with a macOS tool.
	if (process.platform !== "darwin") return;
	const details = (await listMediaDetails([path])).get(path);
	assert.deepEqual({ ...details, seconds: 0 }, { kindId: "transcript", text: "Dzień dobry.", providerId: "omlx", model: "listener", seconds: 0, sourcePath: recordingPath });
});

test("the list tells the models of each kind, their voices and the default", async () => {
	provider.models = [...provider.models, { id: "speaker-2", model_type: "audio_tts" }, { id: "nameless" }];
	router.saveRoutes(provider.createRoutes({ studioSettings: { defaultModels: { speech: { providerId: "omlx", model: "speaker-2" } } } }));
	const { speech, transcript, vector, notAnswering } = getValue(await call("list_media_models"));
	assert.deepEqual(speech.map(({ model, isDefault, voices }) => [model, isDefault, voices]), [["speaker", false, ["anna", "marek"]], ["speaker-2", true, ["anna", "marek"]]]);
	assert.deepEqual(transcript, [{ model: "listener", provider: "oMLX", isDefault: true, isOnThisComputer: true }]);
	assert.deepEqual([vector.map(({ model }) => model), vector.some(({ isDefault }) => isDefault), notAnswering], [["writer", "nameless"], false, []]);
	await call("generate_speech", { text: "x" });
	assert.equal(provider.listRequests("/v1/audio/speech")[0].body.model, "speaker-2");
	assert.match(await getError("generate_vector", { prompt: "x" }), /pass model; available for vector: writer, nameless/);
});

test("an oMLX model that only helps another one is not offered and does not count as a second model", async () => {
	provider.models = [{ id: "writer", model_type: "llm" }, { id: "writer-draft", model_type: "llm" }, { id: "draft-alias", model_type: "llm" }];
	provider.answers["/v1/models/status"] = (response, sendJson) =>
		sendJson(response, { models: [{ id: "writer", is_helper: false }, { id: "writer-draft", is_helper: true, additional_aliases: ["draft-alias"] }, null] });
	assert.deepEqual(getValue(await call("list_media_models")).vector.map(({ model, isDefault }) => [model, isDefault]), [["writer", true]]);
	assert.equal(getValue(await call("generate_vector", { prompt: "x" })).model, "writer");
	assert.match(await getError("generate_vector", { prompt: "x", model: "writer-draft" }), /cannot do this/);
	assert.equal(provider.listRequests("/v1/models/status")[0].headers.authorization, "Bearer omlx-test-key");
});

// Not a loopback name, so it counts as another computer, yet the system connects it to this one.
const createLanProvider = (changes) => ({ id: "lan", name: "Studio", kind: "compatible", baseUrl: `http://0.0.0.0:${provider.port}`, photoConsentBaseUrl: `http://0.0.0.0:${provider.port}`, ...changes });
const missingPath = "/no such folder/recording.wav";
const listTranscriptModels = async () => getValue(await call("list_media_models")).transcript.map(({ model, provider: name, isDefault }) => [model, name, isDefault]);

test("a provider on another computer gets no recording from an agent, also with the consent for photos", async () => {
	for (const changes of [{}, { photoConsentBaseUrl: undefined }]) {
		router.saveRoutes(provider.createRoutes({ providers: [createLanProvider(changes)], defaultProviderId: "lan" }));
		for (const input of [{}, { model: "listener" }, { model: "unknown" }]) {
			const message = await getError("transcribe_audio", { audio_path: missingPath, ...input });
			assert.match(message, /agents cannot send recordings off this Mac.*the file was not read/);
			assert.doesNotMatch(message, /setting|allow|panel|owner/i);
		}
		assert.deepEqual(await listTranscriptModels(), []);
	}
	assert.equal((await call("generate_speech", { text: "a text alone may go there" })).isError, undefined);
	assert.equal(provider.listRequests("/v1/audio/transcriptions").length, 0);
});

test("a recording of an agent takes the model on this Mac when the owner chose one elsewhere", async () => {
	const { providers } = provider.createRoutes();
	const studioSettings = { defaultModels: { transcript: { providerId: "lan", model: "listener" } } };
	router.saveRoutes(provider.createRoutes({ providers: [createLanProvider(), ...providers], defaultProviderId: "lan", studioSettings }));
	assert.deepEqual(await listTranscriptModels(), [["listener", "oMLX", true]]);
	for (const input of [{}, { model: "listener" }]) assert.equal(getValue(await call("transcribe_audio", { audio_path: recordingPath, ...input })).provider, "oMLX");
	assert.deepEqual(provider.listRequests("/v1/audio/transcriptions").map(({ headers }) => headers.host), Array(2).fill(`127.0.0.1:${provider.port}`));
});

test("a model that an Ollama on this Mac passes on to its cloud gets no recording from an agent", async () => {
	const capabilities = ["completion", "audio"];
	provider.answers["/api/tags"] = (response, sendJson) =>
		sendJson(response, { models: [{ model: "far", capabilities, remote_host: "https://ollama.com:443", remote_model: "far" }, { model: "near", capabilities }] });
	const ollama = { id: "ollama", name: "Ollama", kind: "ollama", baseUrl: `http://127.0.0.1:${provider.port}` };
	const studioSettings = { defaultModels: { transcript: { providerId: "ollama", model: "far" } } };
	router.saveRoutes(provider.createRoutes({ providers: [ollama], defaultProviderId: "ollama", studioSettings }));
	assert.deepEqual(await listTranscriptModels(), [["near", "Ollama", true]]);
	assert.match(await getError("transcribe_audio", { audio_path: missingPath, model: "far" }), /far is not a model on this Mac.*that can: near/);
	assert.equal(getValue(await call("transcribe_audio", { audio_path: recordingPath })).model, "near");
	assert.deepEqual(getValue(await call("list_media_models")).vector.map(({ model, isOnThisComputer }) => [model, isOnThisComputer]), [["far", false], ["near", true]]);
});

test("a recording that cannot be sent is refused at once, also while another job runs", async () => {
	provider.waitingPaths = ["/v1/audio/speech"];
	const running = call("generate_speech", { text: "long" });
	await waitFor(() => provider.held.length === 1);
	assert.match(await getError("transcribe_audio", { audio_path: missingPath }), /there is no file/);
	provider.held[0]();
	assert.equal((await running).isError, undefined);
});

test("a file that is not a recording never leaves this Mac", async () => {
	const keyPath = join(outputDir, "key.wav");
	writeFileSync(keyPath, "sk-secret");
	assert.match(await getError("transcribe_audio", { audio_path: keyPath }), /not a sound recording/);
	assert.match(await getError("transcribe_audio", { audio_path: "key.wav" }), /must be an absolute path/);
	assert.deepEqual(provider.requests.filter(({ path }) => path !== "/v1/models"), []);
});

test("a wrong input is refused at once, also while another job runs", async () => {
	provider.waitingPaths = ["/v1/audio/speech"];
	const running = call("generate_speech", { text: "long" });
	await waitFor(() => provider.held.length === 1);
	assert.match(await getError("generate_vector", { prompt: "" }), /must not be empty/);
	assert.match(await getError("generate_speech", { text: "x", speed: 2 }), /no input speed; use text, voice, model, output_path/);
	assert.match(await getError("generate_speech", { text: "x", voice: 5 }), /voice must be/);
	provider.held[0]();
	assert.equal((await running).isError, undefined);
});

test("a cleaned drawing tells the agent what was taken out of it", async () => {
	provider.answers["/v1/messages"] = (response, sendJson) => sendJson(response, { content: [{ type: "text", text: "<svg><script>1</script><rect/></svg>" }] });
	assert.match(getValue(await call("generate_vector", { prompt: "x" })).note, /Removed from the drawing.*script/);
});
