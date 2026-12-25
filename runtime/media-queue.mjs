/**
 * Runs the heavy jobs of the router one at a time: side by side they would only wait for each other inside the
 * provider, with its memory filled. A job cancelled while it waits is never run, and one that runs ends by itself.
 */
export function createMediaQueue() {
	const waitingTurns = [];
	let isBusy = false;

	function startNextTurn() {
		const nextTurn = waitingTurns.shift();
		isBusy = nextTurn !== undefined;
		nextTurn?.start();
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
							resolve(await run());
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
