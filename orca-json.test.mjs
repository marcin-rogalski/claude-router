import assert from "node:assert/strict";
import { mountWorker, test } from "orca/testing";
import { assertMessageIsJson } from "./orca-json.mjs";

const accepted = [null, "text", 1.5, false, [], {}, { deep: [{ text: "x", none: null }] }];
const refused = [{ size: undefined }, { deep: [{ steps: undefined }] }, [undefined], { seed: Number.NaN }, { count: Infinity }, { at: new Date(0) }, { run() {} }, { names: new Map() }, { big: 1n }];

test("the check of the test stubs accepts and refuses the same messages as Orca", async () => {
	let storage;
	const worker = await mountWorker({ default: (orca) => void ({ storage } = orca) }, { commands: [], hooks: [] });
	for (const value of accepted) {
		await storage.set("value", value);
		assert.doesNotThrow(() => assertMessageIsJson(value, "input"));
	}
	for (const value of refused) {
		await assert.rejects(storage.set("value", value), Object.keys(value).join());
		assert.throws(() => assertMessageIsJson(value, "input"), /^Error: input\..*: Invalid input$/);
	}
	await worker.deactivate();
});
