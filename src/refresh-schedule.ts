export type RefreshScheduleOptions = {
	refresh(): void;
	isVisible(): boolean;
	getNowMs(): number;
	staleAfterMs: number;
	checkEveryMs: number;
};

/**
 * Refreshes while the panel is visible once the data is stale, and at once when it becomes visible again.
 * Orca sends no visibility event to a frame, so a cheap local check notices the panel coming back.
 */
export function startRefreshSchedule(options: RefreshScheduleOptions): () => void {
	let lastRefreshAtMs = options.getNowMs();
	let wasVisible = options.isVisible();
	const refresh = () => {
		lastRefreshAtMs = options.getNowMs();
		options.refresh();
	};
	const check = () => {
		const isVisible = options.isVisible();
		const isStale = options.getNowMs() - lastRefreshAtMs >= options.staleAfterMs;
		if (isVisible && (!wasVisible || isStale)) refresh();
		wasVisible = isVisible;
	};
	const timer = setInterval(check, options.checkEveryMs);
	document.addEventListener("visibilitychange", check);
	return () => {
		clearInterval(timer);
		document.removeEventListener("visibilitychange", check);
	};
}
