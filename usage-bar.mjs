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

function formatClock(ms) {
	return new Date(ms).toLocaleString("pl-PL", { weekday: "short", hour: "2-digit", minute: "2-digit" });
}

export function createStatusBarItem(window, observedAtMs, nowMs) {
	const progress = calculateWindowProgress(window, nowMs);
	const tooltipLines = progress.hasReset
		? [`Okno ${window.id} zresetowane o ${formatClock(window.resetsAtMs)}.`, "Nowe dane po następnym zapytaniu do Claude w Orca."]
		: [
				`Okno ${window.id}: zużyte ${formatPercent(progress.usedFraction)} limitu, minęło ${formatPercent(progress.elapsedFraction)} okna.`,
				progress.usedFraction > progress.elapsedFraction
					? "Zużycie wyprzedza czas okna: w tym tempie limit skończy się przed resetem."
					: "Zużycie nie wyprzedza czasu okna: limit wystarczy do resetu.",
				`Reset: ${formatClock(window.resetsAtMs)}.`,
			];
	if (nowMs - observedAtMs > staleAfterMs) tooltipLines.push(`Dane z ${formatClock(observedAtMs)}, z ostatniego zapytania przez claude-router.`);
	return {
		text: `${window.id} ${renderBar(progress.usedFraction, progress.elapsedFraction)} ${formatPercent(progress.usedFraction)}`,
		tone: calculateTone(window, progress),
		tooltip: tooltipLines.join("\n"),
	};
}
