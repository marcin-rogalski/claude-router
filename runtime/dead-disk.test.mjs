import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { startMediaProvider, waitFor } from "./fixtures/media-provider.mjs";
import { startTestRouter } from "./router-harness.mjs";

let provider;
let router;

before(async () => {
	provider = await startMediaProvider();
	provider.models = [...provider.models, { id: "painter", model_type: "image" }];
	router = await startTestRouter({ omlxApiKey: "omlx-test-key", routes: provider.createRoutes(), deadDiskPath: "/dead-disk" });
});

after(() => {
	router?.stop();
	provider?.server.close();
});

const ask = async (path, method = "GET", body, signal) => (await fetch(`http://127.0.0.1:${router.port}${path}`, { method, body: body && JSON.stringify(body), signal })).text();
const getImageJob = async () => JSON.parse(await ask("/images/job"));

function callFromAgent(outputPath) {
	const controller = new AbortController();
	const params = { name: "generate_speech", arguments: { text: "x", ...(outputPath && { output_path: outputPath }) } };
	const answer = ask("/mcp", "POST", { jsonrpc: "2.0", id: 1, method: "tools/call", params }, controller.signal);
	answer.catch(() => {});
	return { answer, leave: () => controller.abort() };
}

test("a hung write of an agent holds neither the owner's image nor the next agent once that agent has left", async () => {
	provider.waitingPaths = ["/v1/images/generations"];
	const hung = callFromAgent("/dead-disk/a/x.wav");
	await waitFor(() => provider.listRequests("/v1/models").length === 1);
	assert.equal(JSON.parse(await ask("/images/job", "POST", { prompt: "waits" })).isWaiting, true);
	assert.equal(JSON.parse(await ask("/images/job", "DELETE")).phase, "cancelled", "the owner can stop waiting");
	await ask("/images/job", "POST", { prompt: "goes on" });
	hung.leave();
	await waitFor(() => provider.listRequests("/v1/images/generations").length === 1);
	assert.equal((await getImageJob()).isWaiting, undefined);
	assert.equal(JSON.parse(await ask("/images/job", "DELETE")).phase, "cancelled");
	const next = await callFromAgent().answer;
	assert.match(next, /Music\/claude-router/);
});
