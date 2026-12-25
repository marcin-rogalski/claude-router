import { join } from "node:path";
import { isApprovalHookRegistered, raiseApprovalHookTimeout } from "./claude-settings.mjs";
import { deleteFile, findFileText, saveFileAtomically } from "./file-store.mjs";
import { registerImagesPanelHandlers } from "./images-panel-handlers.mjs";
import { bootOutPreviousRouter, createLaunchAgentPlist, findNodePathInPlist, previousRouterLabel, restartRouter, routerLabel, startRouter } from "./launch-agent.mjs";
import { getModelNames } from "./model-name-store.mjs";
import { getClaudeSettings, relabelPinnedModels, saveClaudeSettings } from "./model-pins.mjs";
import { registerModelsPanelHandlers } from "./models-panel-handlers.mjs";
import { createHealthItem } from "./router-health.mjs";
import { routerFileNames, saveChangedRuntimeFiles } from "./runtime-files.mjs";
import { approvalHookTimeoutSeconds } from "./runtime/local-model-approval.mjs";
import { routerUrl } from "./runtime/router-port.mjs";
import { createStatusBarItem } from "./usage-bar.mjs";
import { registerStudioPanelHandlers } from "./studio-panel-handlers.mjs";
import { startWorkerLanguage } from "./worker-language.mjs";

const refreshIntervalMs = 30 * 1000;
const requestTimeoutMs = 5000;
const itemIdsByWindowId = { "5h": "window-5h", "7d": "window-7d" };
const restartPendingKey = "isRestartPending";
const pickerLabelsMigratedKey = "arePickerLabelsMigrated";
const hookTimeoutRaisedKey = "isApprovalHookTimeoutRaised";

export function getRouterPaths(homeDir) {
	const runtimeDir = join(homeDir, ".local", "share", "claude-router");
	return {
		homeDir,
		runtimeDir,
		routerPath: join(runtimeDir, "router.mjs"),
		hookPath: join(runtimeDir, "local-model-approval-hook.mjs"),
		plistPath: join(homeDir, "Library", "LaunchAgents", `${routerLabel}.plist`),
		previousPlistPath: join(homeDir, "Library", "LaunchAgents", `${previousRouterLabel}.plist`),
		logPath: join(homeDir, "Library", "Logs", "claude-router.log"),
		providerRoutesPath: join(runtimeDir, "provider-routes.json"),
		imageSettingsPath: join(runtimeDir, "image-settings.json"),
		studioSettingsPath: join(runtimeDir, "studio-settings.json"),
		localePath: join(runtimeDir, "locale.txt"),
		claudeSettingsPath: join(homeDir, ".claude", "settings.json"),
	};
}

async function deployRouter(orca, paths, { sourceDir, execPath }) {
	const changedFileNames = saveChangedRuntimeFiles(sourceDir, paths.runtimeDir);
	const currentPlist = findFileText(paths.plistPath);
	const plistNodePath = findNodePathInPlist(currentPlist ?? findFileText(paths.previousPlistPath) ?? "");
	const nodePath = (await orca.settings.get("nodePath")) || plistNodePath || execPath;
	const plist = createLaunchAgentPlist({ nodePath, routerPath: paths.routerPath, logPath: paths.logPath });
	const isLaunchAgentChanged = plist !== currentPlist;
	if (isLaunchAgentChanged) saveFileAtomically(paths.plistPath, plist);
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

// Versions before display names wrote "<model ID> (<provider>)"; the flag keeps a later hand edit of such a label from being undone.
async function migratePickerLabels(orca, paths) {
	if ((await orca.storage.get(pickerLabelsMigratedKey)) === true) return;
	try {
		relabelPinnedModels(paths, { previousNames: {}, modelNames: await getModelNames(orca) });
		await orca.storage.set(pickerLabelsMigratedKey, true);
	} catch (error) {
		console.error(`claude-router: cannot rename the picker entries to display names: ${error.message}`);
	}
}

// Once only: the flag keeps a shorter timeout the owner sets later.
async function migrateApprovalHookTimeout(orca, paths, deployment) {
	if (!deployment.isApprovalHookRegistered || (await orca.storage.get(hookTimeoutRaisedKey)) === true) return;
	try {
		const claudeSettings = getClaudeSettings(paths);
		const settings = raiseApprovalHookTimeout(claudeSettings.settings, paths.hookPath, approvalHookTimeoutSeconds);
		if (settings !== claudeSettings.settings) saveClaudeSettings(paths, { ...claudeSettings, settings });
		await orca.storage.set(hookTimeoutRaisedKey, true);
	} catch (error) {
		console.error(`claude-router: cannot raise the timeout of the approval hook: ${error.message}`);
	}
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

async function refreshUsage(orca, fetch, nowMs, language) {
	let usage;
	try {
		usage = await fetchUsage(fetch);
	} catch (error) {
		await showUsageUnavailable(orca, language.translate("usage.noConnection", { url: routerUrl, error: error.message }));
		return;
	}
	if (!usage) {
		await showUsageUnavailable(orca, language.translate("usage.noData"));
		return;
	}
	await Promise.all(
		usage.windows
			.filter((window) => itemIdsByWindowId[window.id])
			.map((window) =>
				orca.host.call("statusBar.update", {
					id: itemIdsByWindowId[window.id],
					...createStatusBarItem(window, usage.observedAtMs, nowMs, language),
				}),
			),
	);
}

// The approval hook runs outside Orca, so it learns the language from this file.
function saveLocaleForApprovalHook(paths, locale) {
	try {
		if (findFileText(paths.localePath) !== locale) saveFileAtomically(paths.localePath, locale);
	} catch (error) {
		console.error(`claude-router: cannot save the language for the approval hook: ${error.message}`);
	}
}

export async function startRouterPlugin(orca, { homeDir, sourceDir, execPath, userId, runFile, fetch, wait, getNowMs, systemLocale }) {
	const paths = getRouterPaths(homeDir);
	const launchOptions = { plistPath: paths.plistPath, userId, runFile, wait };
	let deployment;
	try {
		deployment = await deployRouter(orca, paths, { sourceDir, execPath });
	} catch (error) {
		deployment = { error: error.message };
	}

	const language = await startWorkerLanguage(orca, {
		systemLocale,
		onChange: (translator) => {
			saveLocaleForApprovalHook(paths, translator.locale);
			return refresh();
		},
	});
	saveLocaleForApprovalHook(paths, language.getLocale());
	await migratePickerLabels(orca, paths);
	await migrateApprovalHookTimeout(orca, paths, deployment);

	async function clearRestartPending() {
		await orca.storage.set(restartPendingKey, false);
		deployment = { ...deployment, isRestartPending: false };
	}

	async function replacePreviousLaunchAgent() {
		if (deployment.error || findFileText(paths.previousPlistPath) === undefined) return;
		try {
			await bootOutPreviousRouter(launchOptions);
			deleteFile(paths.previousPlistPath);
			await startRouter(launchOptions);
			await clearRestartPending();
		} catch (error) {
			console.error(`claude-router: cannot replace the ${previousRouterLabel} launch agent: ${error.message}`);
		}
	}

	async function refreshHealth() {
		const health = await fetchHealth(fetch);
		await orca.host.call("statusBar.update", { id: "router-health", ...createHealthItem(health, deployment, language.translate) });
		if (health.kind !== "unreachable") return;
		try {
			await startRouter(launchOptions);
			await clearRestartPending();
		} catch (error) {
			console.error(`claude-router: cannot start the router: ${error.message}`);
		}
	}

	const refresh = () =>
		Promise.all([refreshHealth(), refreshUsage(orca, fetch, getNowMs(), language)]).catch((error) =>
			console.error(`claude-router: ${error.message}`),
		);

	async function restartRouterNow() {
		await restartRouter(launchOptions);
		await clearRestartPending();
		await refresh();
	}

	const router = { isRestartPending: () => deployment.isRestartPending === true, restart: restartRouterNow };
	registerModelsPanelHandlers(orca, { paths, homeDir, fetch, getNowMs, router, language });
	registerImagesPanelHandlers(orca, { homeDir, fetch, runFile, router, translate: language.translate });
	registerStudioPanelHandlers(orca, { paths, homeDir, fetch, runFile, router, translate: language.translate });

	orca.commands.register("restart-router", async () => {
		try {
			await restartRouterNow();
		} catch (error) {
			return language.translate("command.restartFailed", { error: error.message });
		}
		return language.translate("command.restarted");
	});

	await replacePreviousLaunchAgent();
	await refresh();
	const interval = setInterval(refresh, refreshIntervalMs);
	return () => clearInterval(interval);
}
