import { readFileSync } from "node:fs";
import { join } from "node:path";
import { findFileText, saveFileAtomically } from "./file-store.mjs";

// What router.mjs imports goes before it: launchd may restart the router between two writes.
export const runtimeFileNames = [
	"router-port.mjs",
	"provider-error.mjs",
	"json-file.mjs",
	"provider-address.mjs",
	"media-error.mjs",
	"disk-step.mjs",
	"image-size.mjs",
	"image-settings.mjs",
	"model-tasks.mjs",
	"media-kinds.mjs",
	"studio-settings.mjs",
	"providers.mjs",
	"reported-models.mjs",
	"image-models.mjs",
	"saved-files.mjs",
	"file-details.mjs",
	"image-files.mjs",
	"photo-limits.mjs",
	"bounded-file.mjs",
	"photos.mjs",
	"image-details.mjs",
	"bounded-answer.mjs",
	"provider-request.mjs",
	"photo-consent.mjs",
	"image-generation.mjs",
	"local-requests.mjs",
	"media-queue.mjs",
	"media-job.mjs",
	"image-job.mjs",
	"image-job-endpoint.mjs",
	"image-tools.mjs",
	"audio-files.mjs",
	"wav.mjs",
	"svg-css.mjs",
	"svg-cost.mjs",
	"svg-cleaner.mjs",
	"media-makers.mjs",
	"media-details.mjs",
	"voices.mjs",
	"media-generation.mjs",
	"studio-jobs-endpoint.mjs",
	"studio-tools.mjs",
	"mcp-endpoint.mjs",
	"router.mjs",
	"i18n/en.mjs",
	"i18n/pl.mjs",
	"i18n/translator.mjs",
	"local-model-approval.mjs",
	"local-model-approval-hook.mjs",
];
export const routerFileNames = runtimeFileNames.slice(0, runtimeFileNames.indexOf("router.mjs") + 1);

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
