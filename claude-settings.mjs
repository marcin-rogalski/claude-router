const isApprovalHook = (hook, hookPath) => typeof hook?.command === "string" && hook.command.includes(hookPath);

/** Raises a shorter timeout on the entries that run the hook. Returns the same object when there is nothing to raise. */
export function raiseApprovalHookTimeout(settings, hookPath, timeoutSeconds) {
	const hookGroups = settings?.hooks?.PreToolUse;
	if (!Array.isArray(hookGroups)) return settings;
	let isRaised = false;
	const raiseHook = (hook) => {
		// An entry without a timeout has Claude Code's default of 600 s.
		if (!isApprovalHook(hook, hookPath) || typeof hook.timeout !== "number" || hook.timeout >= timeoutSeconds) return hook;
		isRaised = true;
		return { ...hook, timeout: timeoutSeconds };
	};
	const raisedGroups = hookGroups.map((group) => (Array.isArray(group?.hooks) ? { ...group, hooks: group.hooks.map(raiseHook) } : group));
	return isRaised ? { ...settings, hooks: { ...settings.hooks, PreToolUse: raisedGroups } } : settings;
}

export function isApprovalHookRegistered(settingsText, hookPath) {
	let settings;
	try {
		settings = JSON.parse(settingsText ?? "");
	} catch {
		return false;
	}
	const hookGroups = Array.isArray(settings?.hooks?.PreToolUse) ? settings.hooks.PreToolUse : [];
	return hookGroups.some((group) => Array.isArray(group?.hooks) && group.hooks.some((hook) => isApprovalHook(hook, hookPath)));
}
