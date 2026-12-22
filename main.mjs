import { execFile } from "node:child_process";
import { homedir } from "node:os";
import { setTimeout as wait } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { startRouterPlugin } from "./router-plugin.mjs";

let stopRouterPlugin;

export default async function activate(orca) {
	stopRouterPlugin = await startRouterPlugin(orca, {
		homeDir: homedir(),
		sourceDir: fileURLToPath(new URL("./runtime/", import.meta.url)),
		execPath: process.execPath,
		userId: process.getuid(),
		runFile: promisify(execFile),
		fetch,
		wait,
		getNowMs: Date.now,
		systemLocale: Intl.DateTimeFormat().resolvedOptions().locale,
	});
}

export function deactivate() {
	stopRouterPlugin?.();
}
