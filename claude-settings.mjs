export function isApprovalHookRegistered(settingsText, hookPath) {
	let settings;
	try {
		settings = JSON.parse(settingsText ?? "");
	} catch {
		return false;
	}
	const hookGroups = Array.isArray(settings?.hooks?.PreToolUse) ? settings.hooks.PreToolUse : [];
	return hookGroups.some(
		(group) =>
			Array.isArray(group?.hooks) &&
			group.hooks.some((hook) => typeof hook?.command === "string" && hook.command.includes(hookPath)),
	);
}
