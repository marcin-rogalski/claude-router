const maxTooltipLength = 256;

function clipTooltip(text) {
	return text.length <= maxTooltipLength ? text : `${text.slice(0, maxTooltipLength - 1)}…`;
}

function createRouterItem(health) {
	if (health.kind === "unreachable") {
		return {
			icon: "error",
			tone: "danger",
			tooltip: `claude-router nie odpowiada: ${health.reason}\nPróbuję go uruchomić przez launchd.`,
		};
	}
	const providers = listHealthProviders(health.body);
	if (health.body?.isHealthy) {
		const names = providers.map((provider) => provider.name).join(", ");
		return { icon: "check", tone: "success", tooltip: `claude-router działa, odpowiadają: ${names}.` };
	}
	const problems = providers
		.filter((provider) => !provider.isReachable)
		.map((provider) => `${provider.name}: ${provider.error ?? (provider.status ? `HTTP ${provider.status}` : "brak szczegółów")}`);
	return {
		icon: "warning",
		tone: "warning",
		tooltip: `claude-router działa, ale nie odpowiada ${problems.join("; ")}.\nIch modele nie odpowiedzą, a ich działania w trybie auto trafią do Ciebie. Modele Claude działają.`,
	};
}

function listHealthProviders(body) {
	if (Array.isArray(body?.providers)) return body.providers;
	// A router started before this plugin version reports only oMLX, until its restart.
	return [{ name: "oMLX", ...body?.omlx }];
}

export function listDeploymentWarnings(deployment) {
	if (deployment.error) return [`Nie mogę wdrożyć routera: ${deployment.error}`];
	const warnings = [];
	if (!deployment.nodePath) warnings.push("Brak ścieżki do node: ustaw ją w ustawieniach wtyczki.");
	if (!deployment.isApprovalHookRegistered) warnings.push("Hak oceny nie jest wpięty w ~/.claude/settings.json.");
	if (deployment.isRestartPending) warnings.push("Nowa wersja routera czeka na polecenie: uruchom router ponownie.");
	return warnings;
}

export function createHealthItem(health, deployment) {
	const item = createRouterItem(health);
	const warnings = listDeploymentWarnings(deployment);
	if (warnings.length === 0) return { ...item, tooltip: clipTooltip(item.tooltip) };
	const isOtherwiseHealthy = item.tone === "success";
	return {
		icon: isOtherwiseHealthy ? "warning" : item.icon,
		tone: isOtherwiseHealthy ? "warning" : item.tone,
		tooltip: clipTooltip([item.tooltip, ...warnings].join("\n")),
	};
}
