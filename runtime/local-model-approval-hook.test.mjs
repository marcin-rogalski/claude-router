import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { saveChangedRuntimeFiles } from "../runtime-files.mjs";

const sourceDir = fileURLToPath(new URL("./", import.meta.url));

/** A router on a free loopback port, standing in for the real one, that records what the hook asks of it. */
async function startStubRouter({ isReviewing }) {
	const requests = [];
	const server = http.createServer((request, response) => {
		const chunks = [];
		request.on("data", (chunk) => chunks.push(chunk));
		request.on("end", () => {
			requests.push({ url: request.url, body: chunks.length > 0 ? JSON.parse(Buffer.concat(chunks).toString()) : undefined });
			response.setHeader("content-type", "application/json");
			if (request.url.startsWith("/tool-uses/")) return response.end(JSON.stringify({ model: "local-model-a" }));
			if (!isReviewing) return response.writeHead(500).end("{}");
			response.end(JSON.stringify({ content: [{ type: "text", text: '{"decision":"allow","reason":"ok"}' }] }));
		});
	});
	await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
	return { requests, port: server.address().port, close: () => server.close() };
}

/** Deploys the runtime files as the plugin does, points the copy at the stub router and runs the hook the way Claude Code does. */
async function runHook({ locale, isReviewing = true }) {
	const router = await startStubRouter({ isReviewing });
	try {
		const runtimeDir = mkdtempSync(join(tmpdir(), "hook-runtime-"));
		saveChangedRuntimeFiles(sourceDir, runtimeDir);
		const routerPortPath = join(runtimeDir, "router-port.mjs");
		writeFileSync(routerPortPath, readFileSync(routerPortPath, "utf8").replace("8098", String(router.port)));
		if (locale !== undefined) writeFileSync(join(runtimeDir, "locale.txt"), locale);
		const input = { permission_mode: "auto", tool_name: "Bash", tool_input: { command: "npm test" }, tool_use_id: "call_1", cwd: "/tmp/project" };
		const child = execFile(process.execPath, [join(runtimeDir, "local-model-approval-hook.mjs")], {
			env: { ...process.env, ANTHROPIC_BASE_URL: `http://127.0.0.1:${router.port}`, LANG: "C", LC_ALL: "C" },
		});
		child.stdin.end(JSON.stringify(input));
		const stdout = await new Promise((resolve, reject) => {
			let text = "";
			child.stdout.on("data", (chunk) => (text += chunk));
			child.on("error", reject);
			child.on("close", (code) => (code === 0 ? resolve(text) : reject(new Error(`the hook exited with ${code}`))));
		});
		return { output: JSON.parse(stdout), requests: router.requests };
	} finally {
		router.close();
	}
}

for (const [locale, reasonLanguage] of [["pl-PL", "Polish"], ["en-US", "English"], ["de-DE", "English"]]) {
	test(`the deployed hook asks for the reason in ${reasonLanguage} when the worker saved ${locale}`, async () => {
		const { output, requests } = await runHook({ locale });
		assert.equal(output.hookSpecificOutput.permissionDecision, "allow");
		assert.match(requests.find((request) => request.url === "/v1/messages").body.system, new RegExp(`short reason in ${reasonLanguage}>`));
	});
}

test("the deployed hook says it cannot review in the saved language", async () => {
	assert.match((await runHook({ locale: "pl-PL", isReviewing: false })).output.hookSpecificOutput.permissionDecisionReason, /^local-model-a: nie mogę ocenić/);
	assert.match((await runHook({ locale: "en-US", isReviewing: false })).output.hookSpecificOutput.permissionDecisionReason, /^local-model-a: cannot review/);
});

test("the deployed hook still works when the worker saved no language", async () => {
	const { output } = await runHook({ locale: undefined });
	assert.equal(output.hookSpecificOutput.permissionDecision, "allow");
});
