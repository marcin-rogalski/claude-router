function describeFailure({ message, code, params }) {
	return { error: message, ...(params !== undefined && { errorCode: code, errorParams: params }) };
}

/**
 * Runs one image at a time and remembers the last one, so whoever asked may leave and come back.
 * `generate(request, { photos, signal })` makes and saves the image, and the state keeps only the paths of the photos. A state's `phase` is `idle`, `running`,
 * `finished`, `failed` or `cancelled`.
 */
export function createImageJob({ generate, getNowMs = Date.now }) {
	let state = { phase: "idle" };
	let startedAtMs = 0;
	let controller;
	let settled = Promise.resolve();

	async function run(request, photos) {
		const { signal } = controller;
		try {
			// An image that was saved before the cancel arrived is still a finished image.
			state = { phase: "finished", ...request, image: await generate(request, { photos, signal }) };
		} catch (error) {
			state = signal.aborted ? { phase: "cancelled", ...request } : { phase: "failed", ...request, ...describeFailure(error) };
		}
	}

	const getState = () => (state.phase === "running" ? { ...state, elapsedMs: getNowMs() - startedAtMs } : state);

	return {
		getState,
		isRunning: () => state.phase === "running",
		start({ prompt, size, seed, providerId, model, photos = [] }) {
			if (state.phase === "running") throw new Error("another image is being made");
			const request = { prompt, size, seed, providerId, model, ...(photos.length > 0 && { photoPaths: photos.map(({ path }) => path) }) };
			controller = new AbortController();
			startedAtMs = getNowMs();
			state = { phase: "running", ...request };
			settled = run(request, photos);
			return getState();
		},
		async cancel() {
			controller?.abort();
			await settled;
			return getState();
		},
	};
}
