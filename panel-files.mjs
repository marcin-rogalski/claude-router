import { lstat, realpath } from "node:fs/promises";
import { copyText, moveToTrash, showInFinder } from "./mac-desktop.mjs";
import { MediaError } from "./runtime/media-error.mjs";
import { findSavedFile } from "./runtime/saved-files.mjs";

/** The panel never follows a link when it sends a file, so what the owner chose is remembered as the file itself. */
export async function resolveLink(path) {
	const isLink = await lstat(path).then((stats) => stats.isSymbolicLink(), () => false);
	return isLink ? realpath(path).catch(() => path) : path;
}

/** Runs `run` with every failure in the words of the panel. */
export async function translateMediaErrors(translate, run) {
	try {
		return await run();
	} catch (error) {
		throw error instanceof MediaError ? new Error(translate(`mediaError.${error.code}`, error.params), { cause: error }) : error;
	}
}

/** What the panel may do with files. It is a web page, so it may name only those `isAllowedPath` accepts. */
export function createPanelFiles({ isAllowedPath, getOutsideText, runFile, translate }) {
	/** Undefined when the file is gone. */
	async function findFile(path) {
		if (typeof path !== "string" || !isAllowedPath(path)) throw new Error(getOutsideText());
		return findSavedFile(path);
	}

	async function getPath(path) {
		if (!(await findFile(path))) throw new Error(translate("images.fileGone"));
		return path;
	}

	return {
		findFile,
		async moveToTrash(paths) {
			const files = (await Promise.all(paths.map(findFile))).filter((file) => file !== undefined);
			if (files.length > 0) await moveToTrash(files.map(({ path }) => path), { runFile });
			const remaining = await Promise.all(files.map(({ path }) => findSavedFile(path)));
			return { remainingPaths: remaining.filter((file) => file !== undefined).map(({ path }) => path) };
		},
		showInFinder: async (path) => showInFinder(await getPath(path), { runFile }),
		copyPath: async (path) => copyText(await getPath(path), { runFile }),
	};
}
