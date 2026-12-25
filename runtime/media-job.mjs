function describeFailure({ message, code, params }) {
	return { error: message, ...(params !== undefined && { errorCode: code, errorParams: params }) };
}

/**
 * Runs one job at a time and remembers the last one, so whoever asked may leave and come back. `make(request, { input,
 * signal, onStart })` resolves to what a finished job adds to its state. `request` is part of the state and `input` is
 * not. A state's `phase` is `idle`, `running`, `finished`, `failed` or `cancelled`, and `isWaiting` marks a running job
 * that is still in the queue.
 */
export function createMediaJob({ make, getNowMs = Date.now }) {
	let state = { phase: "idle" };
	let startedAtMs = 0;
	let controller;
	let settled = Promise.resolve();

	function recordStart() {
		startedAtMs = getNowMs();
		const { isWaiting: _isWaiting, ...started } = state;
		state = started;
	}

	async function run(request, input) {
		const { signal } = controller;
		try {
			// What was saved before the cancel arrived is still finished.
			state = { phase: "finished", ...request, ...(await make(request, { input, signal, onStart: recordStart })) };
		} catch (error) {
			state = signal.aborted ? { phase: "cancelled", ...request } : { phase: "failed", ...request, ...describeFailure(error) };
		}
	}

	const getState = () => (state.phase === "running" ? { ...state, elapsedMs: getNowMs() - startedAtMs } : state);

	return {
		getState,
		isRunning: () => state.phase === "running",
		start(request, input) {
			if (state.phase === "running") throw new Error("another job of this kind is running");
			controller = new AbortController();
			startedAtMs = getNowMs();
			state = { phase: "running", isWaiting: true, ...request };
			settled = run(request, input);
			return getState();
		},
		async cancel() {
			controller?.abort();
			await settled;
			return getState();
		},
	};
}
