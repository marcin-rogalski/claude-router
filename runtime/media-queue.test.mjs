import assert from "node:assert/strict";
import { test } from "node:test";
import { setImmediate as waitForEvents } from "node:timers/promises";
import { createMediaJob } from "./media-job.mjs";
import { createMediaQueue } from "./media-queue.mjs";

function createHeldRun(name, log) {
	let end;
	const held = new Promise((resolve) => (end = resolve));
	const run = async () => {
		log.push(`${name} started`);
		await held;
		return name;
	};
	return { run, end };
}

const neverAborted = () => new AbortController().signal;

test("one job runs at a time, in the order they came", async () => {
	const log = [];
	const queue = createMediaQueue();
	const [first, second] = ["first", "second"].map((name) => createHeldRun(name, log));
	const results = [first, second].map(({ run }) => queue.runInTurn(run, { signal: neverAborted() }));
	await waitForEvents();
	assert.deepEqual(log, ["first started"]);
	first.end();
	assert.equal(await results[0], "first");
	second.end();
	assert.equal(await results[1], "second");
});

test("a failed job does not stop the one after it", async () => {
	const queue = createMediaQueue();
	const failing = queue.runInTurn(() => { throw new Error("broken"); }, { signal: neverAborted() });
	const next = queue.runInTurn(async () => "next", { signal: neverAborted() });
	await assert.rejects(failing, /broken/);
	assert.equal(await next, "next");
});

test("a job cancelled while it waits ends at once and never runs", async () => {
	const log = [];
	const queue = createMediaQueue();
	const first = createHeldRun("first", log);
	const running = queue.runInTurn(first.run, { signal: neverAborted() });
	const controller = new AbortController();
	const waiting = queue.runInTurn(async () => log.push("second started"), { signal: controller.signal });
	controller.abort(new Error("cancelled"));
	await assert.rejects(waiting, /cancelled/);
	first.end();
	await running;
	await queue.runInTurn(async () => {}, { signal: neverAborted() });
	assert.deepEqual(log, ["first started"]);
});

test("a job tells that it waits, and counts its time only from its turn", async () => {
	const queue = createMediaQueue();
	let nowMs = 0;
	const first = createHeldRun("first", []);
	const second = createHeldRun("second", []);
	const running = queue.runInTurn(first.run, { signal: neverAborted() });
	const job = createMediaJob({ make: async (_request, { signal, onStart }) => ({ result: await queue.runInTurn(second.run, { signal, onStart }) }), getNowMs: () => nowMs });
	job.start({ text: "x" });
	nowMs = 5000;
	assert.deepEqual(job.getState(), { phase: "running", isWaiting: true, text: "x", elapsedMs: 5000 });
	first.end();
	await running;
	await waitForEvents();
	nowMs = 7000;
	assert.deepEqual(job.getState(), { phase: "running", text: "x", elapsedMs: 2000 });
	second.end();
	await waitForEvents();
	assert.deepEqual(job.getState(), { phase: "finished", text: "x", result: "second" });
});
