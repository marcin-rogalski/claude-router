import { readFileSync } from "node:fs";
import { join } from "node:path";
import { findFileText, saveFileAtomically } from "./file-store.mjs";

// What router.mjs imports goes before it: launchd may restart the router between two writes.
export const runtimeFileNames = [
	"router-port.mjs",
	"providers.mjs",
	"router.mjs",
	"i18n/en.mjs",
	"i18n/pl.mjs",
	"i18n/translator.mjs",
	"local-model-approval.mjs",
	"local-model-approval-hook.mjs",
];
export const routerFileNames = ["router-port.mjs", "providers.mjs", "router.mjs"];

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
