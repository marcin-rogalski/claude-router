import assert from "node:assert/strict";
import { test } from "node:test";
import { createHealthItem } from "./router-health.mjs";

test("a healthy router and omlx show a green check", () => {
	const item = createHealthItem({ kind: "answered", body: { isHealthy: true, omlx: { port: 8099, isReachable: true } } });
	assert.deepEqual([item.icon, item.tone], ["check", "success"]);
});

test("a router without omlx shows a warning that names omlx", () => {
	const item = createHealthItem({
		kind: "answered",
		body: { isHealthy: false, omlx: { port: 8099, isReachable: false, error: "connect ECONNREFUSED" } },
	});
	assert.deepEqual([item.icon, item.tone], ["warning", "warning"]);
	assert.match(item.tooltip, /ECONNREFUSED/);
});

test("omlx answering with an error status names the status", () => {
	const item = createHealthItem({ kind: "answered", body: { isHealthy: false, omlx: { port: 8099, isReachable: false, status: 401 } } });
	assert.match(item.tooltip, /HTTP 401/);
});

test("an unreachable router shows a red error", () => {
	const item = createHealthItem({ kind: "unreachable", reason: "fetch failed" });
	assert.deepEqual([item.icon, item.tone], ["error", "danger"]);
});
