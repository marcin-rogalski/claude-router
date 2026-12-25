import assert from "node:assert/strict";
import { test } from "node:test";
import { createPhotoChoice } from "./photo-choice.mjs";

function createWindows() {
	const windows = [];
	const chooseFiles = () => new Promise((resolve, reject) => windows.push({ resolve, reject }));
	return { windows, choice: createPhotoChoice({ chooseFiles, answerWithinMs: 20 }) };
}

test("a window that stays open answers nothing yet, and the next question gets the files", async () => {
	const { windows, choice } = createWindows();
	assert.equal(await choice.findChoice({ isWaiting: false }), undefined);
	windows[0].resolve(["/a.png"]);
	assert.equal(choice.hasChosen("/a.png"), false);
	assert.deepEqual(await choice.findChoice({ isWaiting: true }), ["/a.png"]);
	assert.equal(choice.hasChosen("/a.png"), true);
	assert.equal(choice.hasChosen("/b.png"), false);
	assert.equal(windows.length, 1);
});

test("a second panel joins the window that is already open", async () => {
	const { windows, choice } = createWindows();
	const answers = Promise.all([choice.findChoice({ isWaiting: false }), choice.findChoice({ isWaiting: false })]);
	windows[0].resolve(["/a.png"]);
	assert.deepEqual(await answers, [["/a.png"], ["/a.png"]]);
	assert.equal(windows.length, 1);
});

test("files chosen for a panel that was closed do not answer the next one", async () => {
	const { windows, choice } = createWindows();
	await choice.findChoice({ isWaiting: false });
	windows[0].resolve(["/old.png"]);
	await new Promise(setImmediate);
	const answer = choice.findChoice({ isWaiting: false });
	windows[1].resolve(["/new.png"]);
	assert.deepEqual(await answer, ["/new.png"]);
});

test("after the worker restarted, waiting for its old window ends with no files", async () => {
	const { windows, choice } = createWindows();
	assert.deepEqual(await choice.findChoice({ isWaiting: true }), []);
	assert.equal(windows.length, 0);
});

test("a window that fails says so once, and the next one opens", async () => {
	const { windows, choice } = createWindows();
	const failed = choice.findChoice({ isWaiting: false });
	windows[0].reject(new Error("no window"));
	await assert.rejects(failed, /no window/);
	const answer = choice.findChoice({ isWaiting: false });
	windows[1].resolve([]);
	assert.deepEqual(await answer, []);
});
