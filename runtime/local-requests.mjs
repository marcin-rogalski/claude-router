const maxBodyBytes = 1024 * 1024;

/**
 * Tells programs on this Mac from web pages. A page whose name was rebound to 127.0.0.1 still
 * sends its own Host, and a page elsewhere sends its own Origin.
 */
export function createLocalRequestCheck(port) {
	const ownHosts = new Set([`127.0.0.1:${port}`, `localhost:${port}`, `[::1]:${port}`]);
	const ownOrigins = new Set([...ownHosts].map((host) => `http://${host}`));
	const hasOwnHost = ({ headers }) => ownHosts.has(headers.host?.toLowerCase());
	const hasNoForeignOrigin = ({ headers }) => headers.origin === undefined || ownOrigins.has(headers.origin);
	return { hasNoForeignOrigin, isFromThisMac: (request) => hasOwnHost(request) && hasNoForeignOrigin(request) };
}

export function readBody(request, { maxBytes = maxBodyBytes } = {}) {
	return new Promise((resolve, reject) => {
		const chunks = [];
		let length = 0;
		request.on("data", (chunk) => {
			length += chunk.length;
			if (length > maxBytes) reject(new Error("the request is too large"));
			else chunks.push(chunk);
		});
		request.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
		request.on("error", reject);
	});
}

export function sendJson(response, status, body, headers = {}) {
	response.writeHead(status, { "content-type": "application/json", ...headers });
	response.end(JSON.stringify(body));
}
