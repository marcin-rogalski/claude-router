import assert from "node:assert/strict";
import { test } from "node:test";
import { createTranslator } from "./runtime/i18n/translator.mjs";
import { calculateTone, calculateWindowProgress, createStatusBarItem as createStatusBarItemIn, renderBar } from "./usage-bar.mjs";

function createStatusBarItem(window, observedAtMs, nowMs, locale = "pl-PL") {
	const translator = createTranslator(locale);
	return createStatusBarItemIn(window, observedAtMs, nowMs, { translate: translator.translate, getLocale: () => translator.locale });
}

const hourMs = 60 * 60 * 1000;
const nowMs = Date.UTC(2026, 11, 7, 10, 0);

function createWindow(overrides) {
	return { id: "5h", lengthMs: 5 * hourMs, usedFraction: 0.2, resetsAtMs: nowMs + 3 * hourMs, status: "allowed", ...overrides };
}

test("elapsed fraction counts from the window start implied by its reset and length", () => {
	const progress = calculateWindowProgress(createWindow({}), nowMs);
	assert.equal(progress.elapsedFraction, 0.4);
	assert.equal(progress.usedFraction, 0.2);
});

test("a window past its reset shows nothing used and nothing elapsed", () => {
	const progress = calculateWindowProgress(createWindow({ resetsAtMs: nowMs - 1 }), nowMs);
	assert.deepEqual(progress, { hasReset: true, usedFraction: 0, elapsedFraction: 0 });
});

test("the bar fills used cells and puts the window marker at the elapsed cell", () => {
	assert.equal(renderBar(0.25, 0.5), "███░░░┃░░░░░");
	assert.equal(renderBar(0.75, 0.25), "███┃█████░░░");
});

test("the marker stays inside the bar at the end of the window", () => {
	assert.equal(renderBar(0, 1), "░░░░░░░░░░░┃");
});

test("usage behind the window marker is neutral and usage past it is a warning", () => {
	const window = createWindow({});
	assert.equal(calculateTone(window, { hasReset: false, usedFraction: 0.3, elapsedFraction: 0.4 }), "neutral");
	assert.equal(calculateTone(window, { hasReset: false, usedFraction: 0.5, elapsedFraction: 0.4 }), "warning");
});

test("usage at 90 percent or a blocked window is danger", () => {
	assert.equal(calculateTone(createWindow({}), { hasReset: false, usedFraction: 0.9, elapsedFraction: 0.95 }), "danger");
	assert.equal(calculateTone(createWindow({ status: "rejected" }), { hasReset: false, usedFraction: 0.1, elapsedFraction: 0.5 }), "danger");
});

test("the status bar item shows the window, the bar and the used percent", () => {
	const item = createStatusBarItem(createWindow({}), nowMs, nowMs);
	assert.equal(item.text, "5h ██░░┃░░░░░░░ 20%");
	assert.equal(item.tone, "neutral");
	assert.match(item.tooltip, /zużyte 20% limitu, minęło 40% okna/);
});

test("the tooltip names the data age once it is older than 15 minutes", () => {
	const item = createStatusBarItem(createWindow({}), nowMs - 20 * 60 * 1000, nowMs);
	assert.match(item.tooltip, /Dane z /);
});

test("the tooltip reads in English, with the clock in the English format", () => {
	const item = createStatusBarItem(createWindow({}), nowMs, nowMs, "en-GB");
	assert.match(item.tooltip, /Window 5h: 20% of the limit used, 40% of the window elapsed\./);
	assert.match(item.tooltip, /\nReset: [A-Z][a-z]{2} \d{2}:\d{2}\.$/);
});

test("the tooltip of a window past its reset and of old data reads in English", () => {
	const item = createStatusBarItem(createWindow({}), nowMs - 20 * 60 * 1000, nowMs + 10 * 60 * 60 * 1000, "en-GB");
	assert.match(item.tooltip, /^Window 5h reset at /);
	assert.match(item.tooltip, /New data after the next Claude request in Orca\./);
	assert.match(item.tooltip, /Data from .*, from the last request through Claude Router\.$/);
});
