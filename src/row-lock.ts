/** The time in which a second click still belongs to a double click. */
export const doubleClickMs = 500;

const rowButtons = "[data-focus-row]";

const listRowKeys = (container: HTMLElement) => [...container.querySelectorAll<HTMLElement>(rowButtons)].map(({ dataset }) => `${dataset.focusRow} ${dataset.focusAction}`);

/**
 * Keeps the second click of a double click, or a held Enter, from pressing the row that took the place of
 * the first one: after the rows of `container` move, their buttons do nothing for a moment.
 */
export function createRowLock(container: HTMLElement) {
	let isLocked = false;
	let lockedButtons: Element[] = [];
	let unlockTimer: ReturnType<typeof setTimeout> | undefined;

	function markButtons() {
		const buttons = [...container.querySelectorAll(`${rowButtons}:not([aria-disabled="true"])`)];
		for (const button of buttons) button.setAttribute("aria-disabled", "true");
		lockedButtons.push(...buttons);
	}

	function unlock() {
		isLocked = false;
		for (const button of lockedButtons) button.removeAttribute("aria-disabled");
		lockedButtons = [];
	}

	function lock() {
		if (isLocked) unlock();
		isLocked = true;
		markButtons();
		clearTimeout(unlockTimer);
		unlockTimer = setTimeout(unlock, doubleClickMs);
	}

	container.addEventListener(
		"click",
		(event) => {
			if (isLocked && event.target instanceof Element && event.target.closest(rowButtons)) event.stopPropagation();
		},
		{ capture: true },
	);

	return {
		lock,
		/** Runs `draw`, which redraws the rows, and locks them when one is no longer where it was. */
		redraw(draw: () => void) {
			const previousKeys = listRowKeys(container);
			draw();
			const keys = listRowKeys(container);
			if (previousKeys.some((key, index) => keys[index] !== key)) lock();
			else if (isLocked) markButtons();
		},
	};
}
