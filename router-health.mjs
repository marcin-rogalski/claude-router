export function createHealthItem(health) {
	if (health.kind === "unreachable") {
		return {
			icon: "error",
			tone: "danger",
			tooltip: `claude-router nie odpowiada: ${health.reason}\nPróbuję go uruchomić przez launchd.`,
		};
	}
	const omlx = health.body?.omlx ?? {};
	if (health.body?.isHealthy) {
		return { icon: "check", tone: "success", tooltip: `claude-router działa, omlx odpowiada (port ${omlx.port}).` };
	}
	const omlxProblem = omlx.error ?? (omlx.status ? `HTTP ${omlx.status}` : "brak szczegółów");
	return {
		icon: "warning",
		tone: "warning",
		tooltip: `claude-router działa, ale omlx nie odpowiada (port ${omlx.port}: ${omlxProblem}).\nHaiku i oceny Qwen nie zadziałają, a każde działanie Qwen w trybie auto trafi do Ciebie. Opus i Sonnet działają.`,
	};
}
