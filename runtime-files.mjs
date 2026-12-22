import { readFileSync } from "node:fs";
import { join } from "node:path";
import { findFileText, saveFileAtomically } from "./file-store.mjs";

// providers.mjs goes before router.mjs: launchd may restart the router between two writes.
export const runtimeFileNames = ["providers.mjs", "router.mjs", "local-model-approval.mjs", "local-model-approval-hook.mjs"];
export const routerFileNames = ["providers.mjs", "router.mjs"];

export function saveChangedRuntimeFiles(sourceDir, runtimeDir) {
	const changedFileNames = [];
	for (const fileName of runtimeFileNames) {
		const text = readFileSync(join(sourceDir, fileName), "utf8");
		const targetPath = join(runtimeDir, fileName);
		if (findFileText(targetPath) === text) continue;
		saveFileAtomically(targetPath, text);
		changedFileNames.push(fileName);
	}
	return changedFileNames;
}
