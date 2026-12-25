import { MediaError } from "./media-error.mjs";

const diskTimeoutMs = 30 * 1000;
// Node runs file calls on 4 threads, and a call to a disk that is gone keeps its thread. The rest must stay free for the owner's own folders.
const maxOutsideSteps = 2;

let outsideStepCount = 0;
const waitingStarts = [];

function endOutsideStep() {
	outsideStepCount -= 1;
	waitingStarts.shift()?.();
}

/**
 * Runs one step on a disk, and stops waiting for it when the time is up or `signal` aborts: a call to a disk that is
 * gone may never end. `run(stepSignal)` may still go on then, so it checks `stepSignal` before it leaves anything behind.
 * `isOutside` marks a path somebody chose, which may lead to any disk. Throws a `MediaError`.
 * @template Result
 * @param {string} path
 * @param {(stepSignal: AbortSignal) => Promise<Result>} run
 * @param {{ signal?: AbortSignal, isOutside?: boolean, timeoutMs?: number }} [options]
 * @returns {Promise<Result>}
 */
export function runDiskStep(path, run, { signal, isOutside = false, timeoutMs = diskTimeoutMs } = {}) {
	return new Promise((resolve, reject) => {
		if (signal?.aborted) return reject(signal.reason);
		const controller = new AbortController();
		const giveUp = (reason) => {
			settle();
			controller.abort(reason);
			reject(reason);
		};
		const giveUpOnAbort = () => giveUp(signal.reason);
		const giveUpOnTime = () => giveUp(new MediaError("diskNotAnswering", { path }, `the disk with ${path} does not answer`));
		const timer = timeoutMs === Number.POSITIVE_INFINITY ? undefined : setTimeout(giveUpOnTime, timeoutMs);
		signal?.addEventListener("abort", giveUpOnAbort, { once: true });
		function settle() {
			clearTimeout(timer);
			signal?.removeEventListener("abort", giveUpOnAbort);
			const waitingIndex = waitingStarts.indexOf(start);
			if (waitingIndex !== -1) waitingStarts.splice(waitingIndex, 1);
		}
		async function start() {
			if (isOutside) outsideStepCount += 1;
			try {
				resolve(await run(controller.signal));
			} catch (error) {
				reject(error);
			}
			settle();
			if (isOutside) endOutsideStep();
		}
		if (isOutside && outsideStepCount >= maxOutsideSteps) waitingStarts.push(start);
		else start();
	});
}
