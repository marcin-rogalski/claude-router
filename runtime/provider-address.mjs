const loopbackHostnames = new Set(["127.0.0.1", "localhost", "[::1]"]);

export function isLoopbackBaseUrl(baseUrl) {
	return loopbackHostnames.has(new URL(baseUrl).hostname);
}

/** Whether others on the network could read what goes to this address. False for a text that is no address yet. */
export function isReadableOnNetwork(text) {
	return URL.canParse(text) && new URL(text).protocol === "http:" && !isLoopbackBaseUrl(text);
}
