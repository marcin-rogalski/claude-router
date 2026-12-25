// Shorter than the time the panel gives the router to answer a cancel.
const defaultEndingMs = 3000;

/**
 * Runs the heavy jobs of the router one at a time: side by side they would only wait for each other inside the
 * provider, with its memory filled. A job cancelled while it waits is never run. One cancelled while it runs gets
 * `endingMs` to end, and then the next job starts without it.
 */
export function createMediaQueue({ endingMs = defaultEndingMs } = {}) {
	const waitingTurns = [];
	let isBusy = false;

	function startNextTurn() {
		const nextTurn = waitingTurns.shift();
		isBusy = nextTurn !== undefined;
		nextTurn?.start();
	}

	/** Settles with the run, or with the reason of the cancel when the run does not end in time after it. */
	function runUntilGivenUp(run, signal) {
		return new Promise((resolve, reject) => {
			let timer;
			const startEnding = () => {
				timer = setTimeout(() => reject(signal.reason), endingMs);
			};
			signal.addEventListener("abort", startEnding, { once: true });
			const settle = (finish) => (value) => {
				clearTimeout(timer);
				signal.removeEventListener("abort", startEnding);
				finish(value);
			};
			new Promise((start) => start(run())).then(settle(resolve), settle(reject));
		});
	}

	return {
		runInTurn(run, { signal, onStart = () => {} }) {
			return new Promise((resolve, reject) => {
				if (signal.aborted) return reject(signal.reason);
				const giveUp = () => {
					waitingTurns.splice(waitingTurns.indexOf(turn), 1);
					reject(signal.reason);
				};
				const turn = {
					async start() {
						signal.removeEventListener("abort", giveUp);
						onStart();
						try {
							resolve(await runUntilGivenUp(run, signal));
						} catch (error) {
							reject(error);
						}
						startNextTurn();
					},
				};
				if (isBusy) {
					waitingTurns.push(turn);
					signal.addEventListener("abort", giveUp, { once: true });
					return;
				}
				isBusy = true;
				turn.start();
			});
		},
	};
}
