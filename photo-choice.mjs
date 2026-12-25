/**
 * Lets the owner choose files in a window of macOS, and remembers which ones they chose. The window can stay open
 * longer than a request from the panel may take, so the panel asks again until there is an answer.
 */
export function createPhotoChoice({ chooseFiles, answerWithinMs }) {
	const chosenPaths = new Set();
	let choice;

	function openWindow() {
		const opened = { isOpen: true };
		opened.paths = chooseFiles().finally(() => (opened.isOpen = false));
		// The panel may be closed by the time the window fails.
		opened.paths.catch(() => {});
		return opened;
	}

	return {
		hasChosen: (path) => chosenPaths.has(path),
		/** With `isWaiting` it asks about the window opened before. Undefined while the owner is still choosing. */
		async findChoice({ isWaiting }) {
			// An answer nobody collected belongs to a panel that was closed.
			if (!isWaiting && !choice?.isOpen) choice = openWindow();
			if (!choice) return [];
			const asked = choice;
			let timer;
			const isStillOpen = new Promise((resolve) => (timer = setTimeout(resolve, answerWithinMs)));
			try {
				const paths = await Promise.race([asked.paths, isStillOpen]);
				for (const path of paths ?? []) chosenPaths.add(path);
				return paths;
			} finally {
				clearTimeout(timer);
				if (!asked.isOpen && choice === asked) choice = undefined;
			}
		},
	};
}
