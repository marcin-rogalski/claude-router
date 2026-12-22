import { join } from "node:path";
import { isApprovalHookRegistered } from "./claude-settings.mjs";
import { findFileText, saveFileAtomically } from "./file-store.mjs";
import { createLaunchAgentPlist, findNodePathInPlist, restartRouter, routerLabel, startRouter } from "./launch-agent.mjs";
import { registerModelsPanelHandlers } from "./models-panel-handlers.mjs";
import { createHealthItem } from "./router-health.mjs";
import { routerFileNames, saveChangedRuntimeFiles } from "./runtime-files.mjs";
import { createStatusBarItem } from "./usage-bar.mjs";

export const routerUrl = "http://127.0.0.1:8098";
const refreshIntervalMs = 30 * 1000;
const requestTimeoutMs = 5000;
const itemIdsByWindowId = { "5h": "window-5h", "7d": "window-7d" };
const restartPendingKey = "isRestartPending";

export function getRouterPaths(homeDir) {
	const runtimeDir = join(homeDir, ".local", "share", "claude-router");
	return {
		runtimeDir,
		routerPath: join(runtimeDir, "router.mjs"),
		hookPath: join(runtimeDir, "local-model-approval-hook.mjs"),
		plistPath: join(homeDir, "Library", "LaunchAgents", `${routerLabel}.plist`),
		logPath: join(homeDir, "Library", "Logs", "claude-router.log"),
		providerRoutesPath: join(runtimeDir, "provider-routes.json"),
		claudeSettingsPath: join(homeDir, ".claude", "settings.json"),
	};
}

async function deployRouter(orca, paths, sourceDir) {
	const changedFileNames = saveChangedRuntimeFiles(sourceDir, paths.runtimeDir);
	const currentPlist = findFileText(paths.plistPath);
	const nodePath = (await orca.settings.get("nodePath")) || (currentPlist && findNodePathInPlist(currentPlist));
	let isLaunchAgentChanged = false;
	if (nodePath) {
		const plist = createLaunchAgentPlist({ nodePath, routerPath: paths.routerPath, logPath: paths.logPath });
		if (plist !== currentPlist) {
			saveFileAtomically(paths.plistPath, plist);
			isLaunchAgentChanged = true;
		}
	}
	// The hook files start fresh on every tool call; only the long-running router needs a restart.
	const isRouterChanged = changedFileNames.some((fileName) => routerFileNames.includes(fileName)) || isLaunchAgentChanged;
	// Orca stops an idle worker; the next activation finds the files equal and must still know.
	if (isRouterChanged) await orca.storage.set(restartPendingKey, true);
	return {
		nodePath,
		isRestartPending: isRouterChanged || (await orca.storage.get(restartPendingKey)) === true,
		isApprovalHookRegistered: isApprovalHookRegistered(findFileText(paths.claudeSettingsPath), paths.hookPath),
	};
}

async function fetchHealth(fetch) {
	try {
		const response = await fetch(`${routerUrl}/health`, { signal: AbortSignal.timeout(requestTimeoutMs) });
		return { kind: "answered", body: await response.json() };
	} catch (error) {
		return { kind: "unreachable", reason: error.cause?.code ?? error.message };
	}
}

async function fetchUsage(fetch) {
	const response = await fetch(`${routerUrl}/usage`, { signal: AbortSignal.timeout(requestTimeoutMs) });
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

async function refreshUsage(orca, fetch, nowMs) {
	let usage;
	try {
		usage = await fetchUsage(fetch);
	} catch (error) {
		await showUsageUnavailable(orca, `Brak połączenia z claude-router (${routerUrl}): ${error.message}`);
		return;
	}
	if (!usage) {
		await showUsageUnavailable(orca, "claude-router nie widział jeszcze odpowiedzi Anthropic z limitami.");
		return;
	}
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

export async function startRouterPlugin(orca, { homeDir, sourceDir, userId, runFile, fetch, wait, getNowMs }) {
	const paths = getRouterPaths(homeDir);
	const launchOptions = { plistPath: paths.plistPath, userId, runFile, wait };
	let deployment;
	try {
		deployment = await deployRouter(orca, paths, sourceDir);
	} catch (error) {
		deployment = { error: error.message };
	}

	async function clearRestartPending() {
		await orca.storage.set(restartPendingKey, false);
		deployment = { ...deployment, isRestartPending: false };
	}

	async function refreshHealth() {
		const health = await fetchHealth(fetch);
		await orca.host.call("statusBar.update", { id: "router-health", text: "router", ...createHealthItem(health, deployment) });
		if (health.kind !== "unreachable") return;
		try {
			await startRouter(launchOptions);
			await clearRestartPending();
		} catch (error) {
			console.error(`claude-router: cannot start the router: ${error.message}`);
		}
	}

	const refresh = () =>
		Promise.all([refreshHealth(), refreshUsage(orca, fetch, getNowMs())]).catch((error) =>
			console.error(`claude-router: ${error.message}`),
		);

	async function restartRouterNow() {
		await restartRouter(launchOptions);
		await clearRestartPending();
		await refresh();
	}

	registerModelsPanelHandlers(orca, {
		paths,
		homeDir,
		fetch,
		getNowMs,
		router: { isRestartPending: () => deployment.isRestartPending === true, restart: restartRouterNow },
	});

	orca.commands.register("restart-router", async () => {
		try {
			await restartRouterNow();
		} catch (error) {
			return `Nie udało się uruchomić routera ponownie: ${error.message}`;
		}
		return "Router uruchomiony ponownie. Zapytania, które właśnie szły przez router, zostały przerwane.";
	});

	await refresh();
	const interval = setInterval(refresh, refreshIntervalMs);
	return () => clearInterval(interval);
}
