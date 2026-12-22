const maxTooltipLength = 256;

function clipTooltip(text) {
	return text.length <= maxTooltipLength ? text : `${text.slice(0, maxTooltipLength - 1)}…`;
}

function createRouterItem(health, translate) {
	if (health.kind === "unreachable") {
		return {
			icon: "error",
			tone: "danger",
			tooltip: translate("health.unreachable", { reason: health.reason }),
		};
	}
	if (health.body?.hasProviders === false) {
		return {
			icon: "warning",
			tone: "warning",
			tooltip: translate("health.noProviders"),
		};
	}
	const providers = Array.isArray(health.body?.providers) ? health.body.providers : [];
	if (health.body?.isHealthy) {
		const names = providers.map((provider) => provider.name).join(", ");
		return { icon: "check", tone: "success", tooltip: translate("health.working", { names }) };
	}
	const problems = providers
		.filter((provider) => !provider.isReachable)
		.map((provider) => `${provider.name}: ${provider.error ?? (provider.status ? `HTTP ${provider.status}` : translate("health.noDetails"))}`);
	return {
		icon: "warning",
		tone: "warning",
		tooltip: translate("health.degraded", { problems: problems.join("; ") }),
	};
}

export function listDeploymentWarnings(deployment, translate) {
	if (deployment.error) return [translate("health.deployFailed", { error: deployment.error })];
	const warnings = [];
	if (!deployment.isApprovalHookRegistered) warnings.push(translate("health.hookMissing"));
	if (deployment.isRestartPending) warnings.push(translate("health.restartPending"));
	return warnings;
}

export function createHealthItem(health, deployment, translate) {
	const item = createRouterItem(health, translate);
	const warnings = listDeploymentWarnings(deployment, translate);
	if (warnings.length === 0) return { ...item, tooltip: clipTooltip(item.tooltip) };
	const isOtherwiseHealthy = item.tone === "success";
	return {
		icon: isOtherwiseHealthy ? "warning" : item.icon,
		tone: isOtherwiseHealthy ? "warning" : item.tone,
		tooltip: clipTooltip([item.tooltip, ...warnings].join("\n")),
	};
}
