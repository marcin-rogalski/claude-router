import assert from "node:assert/strict";
import { test } from "node:test";
import { createHealthItem } from "./router-health.mjs";

const deployed = { nodePath: "/usr/bin/node", isApprovalHookRegistered: true, isRestartPending: false };

test("a healthy router and omlx show a green check", () => {
	const item = createHealthItem({ kind: "answered", body: { isHealthy: true, omlx: { port: 8099, isReachable: true } } }, deployed);
	assert.deepEqual([item.icon, item.tone], ["check", "success"]);
});

test("a router without omlx shows a warning that names omlx", () => {
	const item = createHealthItem(
		{ kind: "answered", body: { isHealthy: false, omlx: { port: 8099, isReachable: false, error: "connect ECONNREFUSED" } } },
		deployed,
	);
	assert.deepEqual([item.icon, item.tone], ["warning", "warning"]);
	assert.match(item.tooltip, /ECONNREFUSED/);
});

test("the omlx warning names no particular model", () => {
	const item = createHealthItem({ kind: "answered", body: { isHealthy: false, omlx: { port: 8099, status: 500 } } }, deployed);
	assert.doesNotMatch(item.tooltip, /qwen|glimmer|haiku|sonnet|opus/i);
});

test("omlx answering with an error status names the status", () => {
	const item = createHealthItem({ kind: "answered", body: { isHealthy: false, omlx: { port: 8099, isReachable: false, status: 401 } } }, deployed);
	assert.match(item.tooltip, /HTTP 401/);
});

test("an unreachable router shows a red error", () => {
	const item = createHealthItem({ kind: "unreachable", reason: "fetch failed" }, deployed);
	assert.deepEqual([item.icon, item.tone], ["error", "danger"]);
});

test("a healthy router with a pending restart turns into a warning that says so", () => {
	const item = createHealthItem({ kind: "answered", body: { isHealthy: true, omlx: { port: 8099 } } }, { ...deployed, isRestartPending: true });
	assert.deepEqual([item.icon, item.tone], ["warning", "warning"]);
	assert.match(item.tooltip, /uruchom router ponownie/);
});

test("a missing approval hook and node path are both named", () => {
	const item = createHealthItem(
		{ kind: "answered", body: { isHealthy: true, omlx: { port: 8099 } } },
		{ nodePath: undefined, isApprovalHookRegistered: false, isRestartPending: false },
	);
	assert.match(item.tooltip, /node/);
	assert.match(item.tooltip, /Hak oceny/);
});

test("a deployment error keeps a red router red and names the error", () => {
	const item = createHealthItem({ kind: "unreachable", reason: "ECONNREFUSED" }, { error: "EACCES: permission denied" });
	assert.equal(item.tone, "danger");
	assert.match(item.tooltip, /EACCES/);
});

test("the tooltip never exceeds the 256 characters Orca accepts", () => {
	const item = createHealthItem(
		{ kind: "answered", body: { isHealthy: false, omlx: { port: 8099, error: "x".repeat(300) } } },
		{ nodePath: undefined, isApprovalHookRegistered: false, isRestartPending: true },
	);
	assert.equal(item.tooltip.length, 256);
});

test("a healthy router names every provider it checked", () => {
	const body = { isHealthy: true, providers: [{ name: "oMLX", isReachable: true }, { name: "Ollama", isReachable: true }] };
	assert.match(createHealthItem({ kind: "answered", body }, deployed).tooltip, /oMLX, Ollama/);
});

test("only the providers that do not answer are named in the warning", () => {
	const body = {
		isHealthy: false,
		providers: [
			{ name: "oMLX", isReachable: true },
			{ name: "LM Studio", isReachable: false, error: "connect ECONNREFUSED 127.0.0.1:1234" },
		],
	};
	const item = createHealthItem({ kind: "answered", body }, deployed);
	assert.match(item.tooltip, /LM Studio: connect ECONNREFUSED/);
	assert.doesNotMatch(item.tooltip, /oMLX/);
});
