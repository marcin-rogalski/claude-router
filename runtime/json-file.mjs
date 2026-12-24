import { ProviderError } from "./provider-error.mjs";

// Node's own message quotes the text around the fault, and these files hold keys.
/** Parses the text of a file, or throws an error that names the file and nothing of what is in it. */
export function parseJsonFile(text, path) {
	try {
		return JSON.parse(text);
	} catch {
		throw new ProviderError("damagedFile", { path });
	}
}
