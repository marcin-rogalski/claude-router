import assert from "node:assert/strict";
import { test } from "node:test";
import { createTranslator } from "./i18n/translator.mjs";
import { createReviewInstructions, decideToolUse, parseVerdict } from "./local-model-approval.mjs";

const routerUrl = "http://127.0.0.1:8098";
const callingModel = "local-model-a";

function createInput(overrides) {
	return {
		permission_mode: "auto",
		tool_name: "Bash",
		tool_input: { command: "npm test" },
		tool_use_id: "call_1",
		cwd: "/tmp/project",
		...overrides,
	};
}

function createReply(text) {
	return { content: [{ type: "thinking", thinking: "..." }, { type: "text", text }] };
}

function createStubFetch({
	toolUse = { model: callingModel, recordedAtMs: 1 },
	verdictText = '{"decision":"allow","reason":"testy"}',
	failure,
} = {}) {
	const calls = [];
	const stubFetch = async (url, init) => {
		calls.push({ url, body: init?.body ? JSON.parse(init.body) : undefined });
		if (failure === "router-down") throw new TypeError("fetch failed");
		if (url.includes("/tool-uses/")) {
			return toolUse ? new Response(JSON.stringify(toolUse), { status: 200 }) : new Response("{}", { status: 404 });
		}
		if (failure === "review-error") return new Response("{}", { status: 500 });
		return new Response(JSON.stringify(createReply(verdictText)), { status: 200 });
	};
	return { stubFetch, calls };
}

function createOptions(stubFetch, overrides) {
	return { routerUrl, baseUrl: routerUrl, fetch: stubFetch, translate: createTranslator("pl").translate, ...overrides };
}

test("a local model approves a call that it made in auto mode", async () => {
	const { stubFetch } = createStubFetch();
	const output = await decideToolUse(createInput({}), createOptions(stubFetch));
	assert.equal(output.hookSpecificOutput.permissionDecision, "allow");
});

for (const model of ["local-model-a", "local-model-b"]) {
	test(`a call that ${model} made is reviewed by ${model}`, async () => {
		const { stubFetch, calls } = createStubFetch({ toolUse: { model, recordedAtMs: 1 } });
		const output = await decideToolUse(createInput({}), createOptions(stubFetch));
		assert.equal(calls[1].body.model, model);
		assert.ok(output.hookSpecificOutput.permissionDecisionReason.startsWith(`${model}: `));
	});
}

test("a call that a Claude model made gets no decision, so the auto mode classifier reviews it", async () => {
	const { stubFetch, calls } = createStubFetch({ toolUse: null });
	assert.equal(await decideToolUse(createInput({}), createOptions(stubFetch)), undefined);
	assert.equal(calls.length, 1);
});

test("outside auto mode the hook stays silent and asks nobody", async () => {
	const { stubFetch, calls } = createStubFetch();
	assert.equal(await decideToolUse(createInput({ permission_mode: "default" }), createOptions(stubFetch)), undefined);
	assert.equal(calls.length, 0);
});

test("a session that does not go through the router gets no decision", async () => {
	const { stubFetch, calls } = createStubFetch();
	assert.equal(await decideToolUse(createInput({}), createOptions(stubFetch, { baseUrl: undefined })), undefined);
	assert.equal(calls.length, 0);
});

test("a verdict of ask goes to the person", async () => {
	const { stubFetch } = createStubFetch({ verdictText: '{"decision":"ask","reason":"git push"}' });
	const output = await decideToolUse(createInput({}), createOptions(stubFetch));
	assert.equal(output.hookSpecificOutput.permissionDecision, "ask");
	assert.match(output.hookSpecificOutput.permissionDecisionReason, /git push/);
});

for (const [scenario, stubOptions] of [
	["the router is down", { failure: "router-down" }],
	["the router does not name the model", { toolUse: { recordedAtMs: 1 } }],
	["the review request answers with an error", { failure: "review-error" }],
	["the model replies without a verdict", { verdictText: "Sure, looks fine!" }],
	["the model replies with an unknown decision", { verdictText: '{"decision":"deny","reason":"x"}' }],
]) {
	test(`the call goes to the person when ${scenario}`, async () => {
		const { stubFetch } = createStubFetch(stubOptions);
		const output = await decideToolUse(createInput({}), createOptions(stubFetch));
		assert.equal(output.hookSpecificOutput.permissionDecision, "ask");
	});
}

test("no review is requested when the router does not name the model", async () => {
	const { stubFetch, calls } = createStubFetch({ toolUse: { recordedAtMs: 1 } });
	await decideToolUse(createInput({}), createOptions(stubFetch));
	assert.equal(calls.length, 1);
});

test("the verdict is read from a fenced JSON reply", () => {
	assert.deepEqual(parseVerdict(createReply('```json\n{"decision":"allow","reason":"ok"}\n```')), {
		decision: "allow",
		reason: "ok",
	});
});

for (const [locale, reasonLanguage, unknownReviewer] of [
	["pl-PL", "Polish", "lokalny model"],
	["en-GB", "English", "local model"],
	["de-DE", "English", "local model"],
]) {
	test(`the review prompt asks for the reason in ${reasonLanguage} for ${locale} and keeps its verdict format`, async () => {
		const { stubFetch, calls } = createStubFetch();
		await decideToolUse(createInput({}), createOptions(stubFetch, { translate: createTranslator(locale).translate }));
		const { system } = calls[1].body;
		assert.match(system, new RegExp(`"reason":"<short reason in ${reasonLanguage}>"`));
		assert.ok(system.includes('{"decision":"allow"|"ask"'));
	});

	test(`a review that fails names its reviewer and the failure for ${locale}`, async () => {
		const { stubFetch } = createStubFetch({ toolUse: { recordedAtMs: 1 } });
		const output = await decideToolUse(createInput({}), createOptions(stubFetch, { translate: createTranslator(locale).translate }));
		assert.ok(output.hookSpecificOutput.permissionDecisionReason.startsWith(`${unknownReviewer}: `));
		assert.match(output.hookSpecificOutput.permissionDecisionReason, /router did not name the model/);
	});
}

test("the review instructions differ between languages in the reason language only", () => {
	const instructionsIn = (locale) => createReviewInstructions(createTranslator(locale).translate);
	assert.equal(instructionsIn("pl").replace("Polish", "English"), instructionsIn("en"));
});
