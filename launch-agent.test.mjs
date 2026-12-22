import assert from "node:assert/strict";
import { test } from "node:test";
import { bootOutPreviousRouter, createLaunchAgentPlist, findNodePathInPlist, restartRouter, startRouter } from "./launch-agent.mjs";

const plistOptions = { nodePath: "/opt/node & co/bin/node", routerPath: "/home/router.mjs", logPath: "/home/router.log" };

function createRunFile(failingCommandCounts = {}) {
	const runs = [];
	const runFile = async (file, args) => {
		runs.push(args.join(" "));
		const command = args[0];
		if (failingCommandCounts[command] > 0) {
			failingCommandCounts[command] -= 1;
			throw new Error(`${command} failed`);
		}
	};
	return { runs, runFile };
}

test("the node path written into a plist reads back unchanged", () => {
	assert.equal(findNodePathInPlist(createLaunchAgentPlist(plistOptions)), plistOptions.nodePath);
});

test("a plist without program arguments has no node path", () => {
	assert.equal(findNodePathInPlist("<plist><dict></dict></plist>"), undefined);
});

test("starting a loaded router kicks it and loads nothing", async () => {
	const { runs, runFile } = createRunFile();
	await startRouter({ plistPath: "/p.plist", userId: 501, runFile });
	assert.deepEqual(runs, ["kickstart gui/501/dev.claude-router"]);
});

test("starting an unloaded router loads its plist", async () => {
	const { runs, runFile } = createRunFile({ kickstart: 1 });
	await startRouter({ plistPath: "/p.plist", userId: 501, runFile });
	assert.deepEqual(runs.at(-1), "bootstrap gui/501 /p.plist");
});

test("a restart retries the load while launchd still holds the old job", async () => {
	const { runs, runFile } = createRunFile({ bootstrap: 2 });
	const waits = [];
	await restartRouter({ plistPath: "/p.plist", userId: 501, runFile, wait: async (ms) => waits.push(ms) });
	assert.deepEqual(runs, [
		"bootout gui/501/dev.claude-router",
		"bootstrap gui/501 /p.plist",
		"bootstrap gui/501 /p.plist",
		"bootstrap gui/501 /p.plist",
	]);
	assert.equal(waits.length, 2);
});

test("a restart gives up after ten failed loads", async () => {
	const { runFile } = createRunFile({ bootstrap: 99 });
	await assert.rejects(restartRouter({ plistPath: "/p.plist", userId: 501, runFile, wait: async () => {} }), /bootstrap failed/);
});

test("the previous agent is booted out by its own label, and an agent that is not loaded is no error", async () => {
	const { runs, runFile } = createRunFile({ bootout: 1 });
	await bootOutPreviousRouter({ userId: 501, runFile });
	assert.deepEqual(runs, ["bootout gui/501/com.marcinrogalski.claude-router"]);
});

test("the plist carries the neutral label", () => {
	assert.match(createLaunchAgentPlist(plistOptions), /<key>Label<\/key>\s*<string>dev\.claude-router<\/string>/);
});
