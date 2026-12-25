import { basename } from "node:path";
import { listSavedFiles } from "./runtime/saved-files.mjs";

// Orca refuses an answer to the panel over 1 MiB.
const maxAnswerLength = 600 * 1024;
const maxPageLength = 200;

export const createFileKey = ({ path, changedAtMs }) => `${changedAtMs}:${path}`;

/** Case and diacritics do not matter, and ł has no decomposed form. */
const normaliseText = (text) => text.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().replaceAll("ł", "l");

const isAfter = (file, cursor) => file.savedAtMs < cursor.savedAtMs || (file.savedAtMs === cursor.savedAtMs && file.path < cursor.path);

export function takeWhileShort(items, maxCount) {
	const taken = [];
	let length = 0;
	for (const item of items.slice(0, maxCount)) {
		length += Buffer.byteLength(JSON.stringify(item));
		if (taken.length > 0 && length > maxAnswerLength) break;
		taken.push(item);
	}
	return taken;
}

/**
 * The files directly inside `folder`, read anew on every call, so a file changed in Finder counts at once.
 * `getSearchText` tells what a search looks through besides the name of a file.
 */
export function createFileLibrary({ folder, extensions, listDetails, getSearchText }) {
	let detailsByKey = new Map();

	async function listFiles() {
		const files = await listSavedFiles(folder, extensions);
		// Another list may replace `detailsByKey` during the wait below, and drop what this one relies on.
		const knownDetailsByKey = detailsByKey;
		const newFiles = files.filter((file) => !knownDetailsByKey.has(createFileKey(file)));
		const newDetails = await listDetails(newFiles.map(({ path }) => path));
		const listed = files.map((file) => ({ ...file, details: knownDetailsByKey.get(createFileKey(file)) ?? newDetails.get(file.path) ?? null }));
		detailsByKey = new Map(listed.map((file) => [createFileKey(file), file.details]));
		return listed;
	}

	return {
		listFiles,
		/** One page of `files`, the newest first, after the file `after`. */
		createPage(files, { query = "", after, limit = maxPageLength }) {
			const words = normaliseText(String(query)).split(/\s+/).filter(Boolean);
			const matching = files.filter(({ path, details }) => {
				const text = normaliseText(`${details ? getSearchText(details) : ""} ${basename(path)}`);
				return words.every((word) => text.includes(word));
			});
			const following = after ? matching.filter((file) => isAfter(file, after)) : matching;
			const listed = following.map(({ path, savedAtMs, details }) => ({ path, name: basename(path), savedAtMs, details }));
			const items = takeWhileShort(listed, Math.min(limit, maxPageLength));
			return { items, matchCount: matching.length, totalCount: files.length, hasMore: items.length < following.length };
		},
	};
}
