/** The time in which a second click still belongs to a double click. */
export const doubleClickMs = 500;

const rowButtons = "[data-focus-row]";

const listButtonKeys = (container: HTMLElement) =>
	[...container.querySelectorAll<HTMLElement>(rowButtons)].map((button) => `${button.dataset.focusRow} ${button.dataset.focusAction} ${button.getAttribute("aria-label")}`);

/**
 * Keeps the second click of a double click, or a held Enter, from pressing what took the place of the button
 * just pressed. After the row buttons of `container` move or change, they do nothing for a moment.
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
		/** Runs `draw`, which redraws the rows, and locks them when a button is no longer where it was. */
		redraw(draw: () => void) {
			const previousKeys = listButtonKeys(container);
			draw();
			const keys = listButtonKeys(container);
			if (previousKeys.some((key, index) => keys[index] !== key)) lock();
			else if (isLocked) markButtons();
		},
	};
}
