import { createHealthItem } from "./router-health.mjs";
import { startRouter } from "./router-launch.mjs";
import { createStatusBarItem } from "./usage-bar.mjs";

const routerUrl = "http://127.0.0.1:8098";
const refreshIntervalMs = 30 * 1000;
const itemIdsByWindowId = { "5h": "window-5h", "7d": "window-7d" };

async function fetchHealth() {
	try {
		const response = await fetch(`${routerUrl}/health`, { signal: AbortSignal.timeout(5000) });
		return { kind: "answered", body: await response.json() };
	} catch (error) {
		return { kind: "unreachable", reason: error.cause?.code ?? error.message };
	}
}

async function fetchUsage() {
	const response = await fetch(`${routerUrl}/usage`, { signal: AbortSignal.timeout(5000) });
	if (response.status === 204) return undefined;
	if (!response.ok) throw new Error(`claude-router answered ${response.status}`);
	return response.json();
}

function showUsageUnavailable(orca, reason) {
	return Promise.all(
		Object.entries(itemIdsByWindowId).map(([windowId, id]) =>
			orca.host.call("statusBar.update", { id, text: `${windowId} —`, tone: "neutral", tooltip: reason }),
		),
	);
}

async function refreshHealth(orca) {
	const health = await fetchHealth();
	await orca.host.call("statusBar.update", { id: "router-health", text: "router", ...createHealthItem(health) });
	if (health.kind === "unreachable") {
		await startRouter().catch((error) => console.error(`claude-usage-bars: cannot start claude-router: ${error.message}`));
	}
}

async function refreshUsage(orca) {
	let usage;
	try {
		usage = await fetchUsage();
	} catch (error) {
		await showUsageUnavailable(orca, `Brak połączenia z claude-router (${routerUrl}): ${error.message}`);
		return;
	}
	if (!usage) {
		await showUsageUnavailable(orca, "claude-router nie widział jeszcze odpowiedzi Anthropic z limitami.");
		return;
	}
	const nowMs = Date.now();
	await Promise.all(
		usage.windows
			.filter((window) => itemIdsByWindowId[window.id])
			.map((window) =>
				orca.host.call("statusBar.update", {
					id: itemIdsByWindowId[window.id],
					...createStatusBarItem(window, usage.observedAtMs, nowMs),
				}),
			),
	);
}

export default function activate(orca) {
	const refresh = () =>
		Promise.all([refreshHealth(orca), refreshUsage(orca)]).catch((error) =>
			console.error(`claude-usage-bars: ${error.message}`),
		);
	refresh();
	setInterval(refresh, refreshIntervalMs);
}
