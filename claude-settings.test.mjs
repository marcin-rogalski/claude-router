import assert from "node:assert/strict";
import { test } from "node:test";
import { isApprovalHookRegistered, raiseApprovalHookTimeout } from "./claude-settings.mjs";

const hookPath = "/home/.local/share/claude-router/local-model-approval-hook.mjs";

test("a PreToolUse command that runs the hook counts as registered", () => {
	const settings = { hooks: { PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: `/bin/node ${hookPath}` }] }] } };
	assert.equal(isApprovalHookRegistered(JSON.stringify(settings), hookPath), true);
});

test("a hook script with another name does not count as the approval hook", () => {
	const settings = { hooks: { PreToolUse: [{ hooks: [{ command: "/bin/node /home/.local/share/claude-router/other-hook.mjs" }] }] } };
	assert.equal(isApprovalHookRegistered(JSON.stringify(settings), hookPath), false);
});

test("the hook under another event does not count", () => {
	const settings = { hooks: { PostToolUse: [{ hooks: [{ command: hookPath }] }] } };
	assert.equal(isApprovalHookRegistered(JSON.stringify(settings), hookPath), false);
});

test("missing or broken settings count as not registered", () => {
	assert.equal(isApprovalHookRegistered(undefined, hookPath), false);
	assert.equal(isApprovalHookRegistered("{ not json", hookPath), false);
});

test("a shorter timeout is raised in the existing entry and everything else stays", () => {
	const otherHook = { type: "command", command: "/bin/other", timeout: 5 };
	const createSettings = (timeout) => ({
		model: "opus",
		hooks: { Stop: [], PreToolUse: [{ matcher: "Bash", hooks: [otherHook, { type: "command", command: `/bin/node ${hookPath}`, timeout }] }] },
	});
	assert.deepEqual(raiseApprovalHookTimeout(createSettings(60), hookPath, 300), createSettings(300));
});

test("a longer timeout, no timeout and settings without the hook are returned as they are", () => {
	const entries = [{ command: hookPath, timeout: 400 }, { command: hookPath }, { command: "/bin/other", timeout: 5 }];
	for (const entry of entries) {
		const settings = { hooks: { PreToolUse: [{ hooks: [entry] }] } };
		assert.equal(raiseApprovalHookTimeout(settings, hookPath, 300), settings);
	}
	const settings = {};
	assert.equal(raiseApprovalHookTimeout(settings, hookPath, 300), settings);
});
