export const barCellCount = 12;
const filledCell = "█";
const emptyCell = "░";
const windowMarker = "┃";
const staleAfterMs = 15 * 60 * 1000;

function calculateClampedFraction(value) {
	return Math.min(1, Math.max(0, value));
}

export function calculateWindowProgress(window, nowMs) {
	const hasReset = nowMs >= window.resetsAtMs;
	return {
		hasReset,
		usedFraction: hasReset ? 0 : calculateClampedFraction(window.usedFraction),
		elapsedFraction: hasReset ? 0 : calculateClampedFraction(1 - (window.resetsAtMs - nowMs) / window.lengthMs),
	};
}

export function renderBar(usedFraction, elapsedFraction) {
	const filledCellCount = Math.round(usedFraction * barCellCount);
	const markerIndex = Math.min(barCellCount - 1, Math.floor(elapsedFraction * barCellCount));
	return Array.from({ length: barCellCount }, (_, index) => {
		if (index === markerIndex) return windowMarker;
		return index < filledCellCount ? filledCell : emptyCell;
	}).join("");
}

export function calculateTone(window, progress) {
	if (progress.hasReset) return "neutral";
	if (window.status !== "allowed" || progress.usedFraction >= 0.9) return "danger";
	return progress.usedFraction > progress.elapsedFraction ? "warning" : "neutral";
}

function formatPercent(fraction) {
	return `${Math.round(fraction * 100)}%`;
}

function formatClock(ms, locale) {
	return new Date(ms).toLocaleString(locale, { weekday: "short", hour: "2-digit", minute: "2-digit" });
}

export function createStatusBarItem(window, observedAtMs, nowMs, language) {
	const { translate } = language;
	const formatTime = (ms) => formatClock(ms, language.getLocale());
	const progress = calculateWindowProgress(window, nowMs);
	const tooltipLines = progress.hasReset
		? [translate("usage.reset", { window: window.id, time: formatTime(window.resetsAtMs) }), translate("usage.resetHint")]
		: [
				translate("usage.used", { window: window.id, used: formatPercent(progress.usedFraction), elapsed: formatPercent(progress.elapsedFraction) }),
				translate(progress.usedFraction > progress.elapsedFraction ? "usage.ahead" : "usage.within"),
				translate("usage.resetsAt", { time: formatTime(window.resetsAtMs) }),
			];
	if (nowMs - observedAtMs > staleAfterMs) tooltipLines.push(translate("usage.stale", { time: formatTime(observedAtMs) }));
	return {
		text: `${window.id} ${renderBar(progress.usedFraction, progress.elapsedFraction)} ${formatPercent(progress.usedFraction)}`,
		tone: calculateTone(window, progress),
		tooltip: tooltipLines.join("\n"),
	};
}
