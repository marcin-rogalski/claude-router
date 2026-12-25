import { routerUrl } from "./runtime/router-port.mjs";

const requestTimeoutMs = 5000;
// Up to 100 MB of files go to the router in one request.
const filesTimeoutMs = 30 * 1000;

/** Asks the router about the job at `path`. Every failure is in the words of the panel, and `busyText` says that a job runs already. */
export async function fetchRouterJob(path, { method, body, hasFiles = false, busyText, fetch, router, translate }) {
	// A router from before this address would forward the request, and the text in it, to Anthropic.
	if (router.isRestartPending()) throw new Error(translate("images.routerOutdated"));
	let response;
	try {
		response = await fetch(`${routerUrl}${path}`, {
			method,
			...(body && { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
			signal: AbortSignal.timeout(hasFiles ? filesTimeoutMs : requestTimeoutMs),
		});
	} catch (error) {
		throw new Error(translate("images.routerUnreachable", { reason: error.cause?.code ?? error.message }));
	}
	if (response.status === 409) throw new Error(busyText);
	const job = await response.json().catch(() => undefined);
	if (!response.ok || typeof job?.phase !== "string") throw new Error(translate("images.routerRefused", { status: response.status }));
	return job;
}
