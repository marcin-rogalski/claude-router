import { createButton } from "orca-plugin-ui";
import type { Translate } from "../runtime/i18n/translator.mjs";
import { doubleClickMs } from "./row-lock.ts";

const isLocked = (button: HTMLButtonElement) => button.getAttribute("aria-disabled") === "true";

/** The button that starts a job and the one that cancels it. They take each other's place, so both do nothing for a moment after that. */
export function createStartControls(translate: Translate, { startLabel, onStart, onCancel }: { startLabel: string; onStart(): void; onCancel(): void }) {
	const startButton = createButton({ label: startLabel, variant: "primary", onClick: () => isLocked(startButton) || onStart() });
	const cancelButton = createButton({ label: translate("common.cancel"), onClick: () => isLocked(cancelButton) || onCancel() });
	const buttons = [startButton, cancelButton];
	let wasRunning = false;
	let unlockTimer: ReturnType<typeof setTimeout> | undefined;

	/** For the second click of a double click, which would land on whatever is under the pointer by then. */
	function lock() {
		for (const button of buttons) button.setAttribute("aria-disabled", "true");
		clearTimeout(unlockTimer);
		unlockTimer = setTimeout(() => {
			for (const button of buttons) button.removeAttribute("aria-disabled");
		}, doubleClickMs);
	}

	return {
		buttons,
		lock,
		focusCancel: () => cancelButton.focus(),
		sync({ isRunning, canStart }: { isRunning: boolean; canStart: boolean }) {
			if (isRunning !== wasRunning) lock();
			wasRunning = isRunning;
			const hasCancelFocus = document.activeElement === cancelButton;
			startButton.disabled = !canStart;
			startButton.hidden = isRunning;
			cancelButton.hidden = !isRunning;
			if (hasCancelFocus && !isRunning) startButton.focus();
		},
	};
}
