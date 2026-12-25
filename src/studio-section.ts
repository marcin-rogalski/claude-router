import type { PanelState } from "./panel-store.ts";

/** One tab of the Studio. */
export type StudioSection = {
	element: HTMLElement;
	/** Asks the worker again for everything on the tab. */
	refresh(): void;
	clearStartErrors(): void;
	/** Runs every second while the tab is visible. */
	pollJobs(): void;
	showPanelState(state: PanelState): void;
};
