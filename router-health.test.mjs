import assert from "node:assert/strict";
import { test } from "node:test";
import { createHealthItem as createHealthItemIn } from "./router-health.mjs";
import { createTranslator } from "./runtime/i18n/translator.mjs";

const createHealthItem = (health, deployment, language = "pl") => createHealthItemIn(health, deployment, createTranslator(language).translate);

const deployed = { nodePath: "/usr/bin/node", isApprovalHookRegistered: true, isRestartPending: false };

const omlxUp = { id: "omlx", name: "oMLX", isReachable: true };

test("a healthy router and its providers show a green plug", () => {
	const item = createHealthItem({ kind: "answered", body: { isHealthy: true, hasProviders: true, providers: [omlxUp] } }, deployed);
	assert.deepEqual([item.icon, item.tone], ["plug", "success"]);
});

test("a provider that does not answer shows a warning that names the error", () => {
	const providers = [{ ...omlxUp, isReachable: false, error: "connect ECONNREFUSED" }];
	const item = createHealthItem({ kind: "answered", body: { isHealthy: false, hasProviders: true, providers } }, deployed);
	assert.deepEqual([item.icon, item.tone], ["plug", "warning"]);
	assert.match(item.tooltip, /ECONNREFUSED/);
});

test("the provider warning names no particular model", () => {
	const providers = [{ ...omlxUp, isReachable: false, status: 500 }];
	const item = createHealthItem({ kind: "answered", body: { isHealthy: false, hasProviders: true, providers } }, deployed);
	assert.doesNotMatch(item.tooltip, /qwen|glimmer|haiku|sonnet|opus/i);
});

test("a provider answering with an error status names the status", () => {
	const providers = [{ ...omlxUp, isReachable: false, status: 401 }];
	const item = createHealthItem({ kind: "answered", body: { isHealthy: false, hasProviders: true, providers } }, deployed);
	assert.match(item.tooltip, /HTTP 401/);
});

test("a router with no provider shows a warning that says so, not a green plug", () => {
	const item = createHealthItem({ kind: "answered", body: { isHealthy: false, hasProviders: false, providers: [] } }, deployed);
	assert.deepEqual([item.icon, item.tone], ["plug", "warning"]);
	assert.match(item.tooltip, /nie ma żadnego providera/);
});

test("a router that cannot read its routes shows a warning that names the file", () => {
	const item = createHealthItem({ kind: "answered", body: { isHealthy: false, hasRoutes: false, message: "x", providers: [] } }, deployed);
	assert.equal(item.tone, "warning");
	assert.match(item.tooltip, /nie może odczytać tras z pliku provider-routes\.json/);
});

test("an unreachable router shows a red plug", () => {
	const item = createHealthItem({ kind: "unreachable", reason: "fetch failed" }, deployed);
	assert.deepEqual([item.icon, item.tone], ["plug", "danger"]);
});

test("a healthy router with a pending restart turns into a warning that says so", () => {
	const item = createHealthItem({ kind: "answered", body: { isHealthy: true, hasProviders: true, providers: [omlxUp] } }, { ...deployed, isRestartPending: true });
	assert.deepEqual([item.icon, item.tone], ["plug", "warning"]);
	assert.match(item.tooltip, /uruchom router ponownie/);
});

test("a missing approval hook is named", () => {
	const item = createHealthItem(
		{ kind: "answered", body: { isHealthy: true, hasProviders: true, providers: [omlxUp] } },
		{ nodePath: "/usr/bin/node", isApprovalHookRegistered: false, isRestartPending: false },
	);
	assert.match(item.tooltip, /Hak oceny/);
});

test("every state shows the plug icon with no text, so only the tone and the tooltip differ", () => {
	const states = [
		[{ kind: "answered", body: { isHealthy: true, hasProviders: true, providers: [omlxUp] } }, "success"],
		[{ kind: "answered", body: { isHealthy: false, hasProviders: true, providers: [{ ...omlxUp, isReachable: false }] } }, "warning"],
		[{ kind: "answered", body: { isHealthy: false, hasProviders: false, providers: [] } }, "warning"],
		[{ kind: "unreachable", reason: "fetch failed" }, "danger"],
	];
	for (const [health, tone] of states) {
		const item = createHealthItem(health, deployed);
		assert.equal(item.icon, "plug");
		assert.equal(item.tone, tone);
		assert.equal("text" in item, false);
	}
});

test("a deployment error keeps a red router red and names the error", () => {
	const item = createHealthItem({ kind: "unreachable", reason: "ECONNREFUSED" }, { error: "EACCES: permission denied" });
	assert.equal(item.tone, "danger");
	assert.match(item.tooltip, /EACCES/);
});

test("the tooltip never exceeds the 256 characters Orca accepts", () => {
	const item = createHealthItem(
		{ kind: "answered", body: { isHealthy: false, hasProviders: true, providers: [{ ...omlxUp, isReachable: false, error: "x".repeat(300) }] } },
		{ nodePath: "/usr/bin/node", isApprovalHookRegistered: false, isRestartPending: true },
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

test("the tooltips read in English for an English translator and keep their structure", () => {
	const unreachable = createHealthItem({ kind: "unreachable", reason: "ECONNREFUSED" }, deployed, "en");
	assert.equal(unreachable.tooltip, "Claude Router does not answer: ECONNREFUSED\nTrying to start it through launchd.");
	const noProvider = createHealthItem({ kind: "answered", body: { isHealthy: false, hasProviders: false, providers: [] } }, deployed, "en");
	assert.match(noProvider.tooltip, /has no provider/);
	const providers = [{ ...omlxUp, isReachable: false, status: 401 }];
	const degraded = createHealthItem({ kind: "answered", body: { isHealthy: false, hasProviders: true, providers } }, { ...deployed, isRestartPending: true }, "en");
	assert.deepEqual(degraded.tooltip.split("\n").slice(0, 1), ["Claude Router is running, but oMLX: HTTP 401 does not answer."]);
	assert.match(degraded.tooltip, /A new router version is waiting: restart the router\.$/);
	assert.deepEqual([degraded.icon, degraded.tone], ["plug", "warning"]);
});

test("the tooltip stays within the 256 characters Orca accepts in every language", () => {
	const providers = Array.from({ length: 12 }, (_, index) => ({ id: `p${index}`, name: `Provider ${index}`, isReachable: false, error: "connect ECONNREFUSED" }));
	for (const language of ["pl", "en"]) {
		const item = createHealthItem({ kind: "answered", body: { isHealthy: false, hasProviders: true, providers } }, { ...deployed, isApprovalHookRegistered: false, isRestartPending: true }, language);
		assert.ok(item.tooltip.length <= 256, language);
	}
});
