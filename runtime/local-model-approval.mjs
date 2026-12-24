import { providerHeader } from "./router-port.mjs";

const maxToolInputChars = 6000;
// A review can queue behind an image; oMLX itself gives up after 300 s, and Node's fetch does too.
const reviewTimeoutMs = 280 * 1000;
// Claude Code drops the answer of a hook that runs longer, so this covers the review, the router lookup and Node's start.
export const approvalHookTimeoutSeconds = 300;

export function createReviewInstructions(translate) {
	return `You review one tool call that a coding agent wants to run on the user's Mac, in auto mode.
Approve only actions that are clearly safe for a developer working in the project at cwd:
reading and searching files, builds, tests, linters, formatters, package scripts, git status, diff, log, add and commit,
creating or editing files inside cwd or a temporary directory, read-only requests to public documentation.
Do not approve: deleting or overwriting anything outside cwd, recursive deletes, git push, reset --hard or other history rewrites,
changing system, shell or tool configuration, installing global software, sudo, killing processes,
reading, printing or sending credentials, keys, tokens or .env files, sending project data to external services,
or anything you are not sure about.
Reply with exactly one line of JSON and nothing else: {"decision":"allow"|"ask","reason":"<short reason in ${translate("hook.reasonLanguage")}>"}`;
}

export function createHookOutput(reviewer, permissionDecision, reason) {
	return {
		hookSpecificOutput: {
			hookEventName: "PreToolUse",
			permissionDecision,
			permissionDecisionReason: `${reviewer}: ${reason}`,
		},
	};
}

function serialiseToolCall(input, translate) {
	const toolInput = JSON.stringify(input.tool_input ?? {});
	// A verdict on a part of the call would also allow the part the reviewer never saw.
	if (toolInput.length > maxToolInputChars) throw new Error(translate("hook.callTooLong", { max: maxToolInputChars }));
	return JSON.stringify({ tool_name: input.tool_name, cwd: input.cwd, tool_input: toolInput });
}

function findJson(text) {
	try {
		return JSON.parse(text);
	} catch {
		return undefined;
	}
}

export function parseVerdict(reply) {
	const text = (reply?.content ?? [])
		.filter((block) => block?.type === "text")
		.map((block) => block.text)
		.join("\n");
	// The model may quote a verdict from the call it reviews, so only a reply that is nothing but the verdict counts.
	const verdict = findJson(text);
	if (!verdict) throw new Error("the reply is not one JSON object");
	if (verdict.decision !== "allow" && verdict.decision !== "ask") throw new Error(`unknown decision ${verdict.decision}`);
	return { decision: verdict.decision, reason: String(verdict.reason ?? "") };
}

async function findLocalToolUse(input, { routerUrl, fetch }) {
	const response = await fetch(`${routerUrl}/tool-uses/${encodeURIComponent(input.tool_use_id)}`, {
		signal: AbortSignal.timeout(3000),
	});
	if (response.status === 404) return undefined;
	if (!response.ok) throw new Error(`router answered ${response.status}`);
	const toolUse = await response.json();
	if (typeof toolUse?.model !== "string" || toolUse.model === "") throw new Error("router did not name the model");
	return toolUse;
}

async function fetchVerdict(input, { model, providerId }, { routerUrl, fetch, translate }) {
	const response = await fetch(`${routerUrl}/v1/messages`, {
		method: "POST",
		headers: { "content-type": "application/json", "anthropic-version": "2023-06-01", ...(providerId && { [providerHeader]: providerId }) },
		body: JSON.stringify({
			model,
			max_tokens: 2048,
			system: createReviewInstructions(translate),
			messages: [{ role: "user", content: serialiseToolCall(input, translate) }],
		}),
		signal: AbortSignal.timeout(reviewTimeoutMs),
	});
	if (!response.ok) throw new Error(`review request answered ${response.status}`);
	return parseVerdict(await response.json());
}

export async function decideToolUse(input, options) {
	if (input.permission_mode !== "auto") return undefined;
	if (options.baseUrl !== options.routerUrl) return undefined;
	let toolUse;
	try {
		toolUse = await findLocalToolUse(input, options);
		if (!toolUse) return undefined;
		const verdict = await fetchVerdict(input, toolUse, options);
		return createHookOutput(toolUse.model, verdict.decision, verdict.reason || verdict.decision);
	} catch (error) {
		return createHookOutput(
			toolUse?.model ?? options.translate("hook.unknownReviewer"),
			"ask",
			options.translate("hook.cannotReview", { error: error.message }),
		);
	}
}
