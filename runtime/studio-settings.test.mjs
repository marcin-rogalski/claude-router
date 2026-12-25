import assert from "node:assert/strict";
import { test } from "node:test";
import { createDefaultStudioSettings, findValidStudioSettings, removeProviderStudioSettings, setModelTasks } from "./studio-settings.mjs";

const providers = [{ id: "lan" }];
const speaker = { providerId: "lan", model: "speaker", tasks: ["textToSpeech"] };

test("a choice for a model replaces the one before, and no tasks take it back", () => {
	const once = setModelTasks(createDefaultStudioSettings(), { ...speaker, tasks: ["chat"] });
	const twice = setModelTasks(once, speaker);
	assert.deepEqual(twice.chosenModelTasks, [speaker]);
	assert.deepEqual(setModelTasks(twice, { providerId: "lan", model: "speaker" }).chosenModelTasks, []);
});

test("a task that does not exist is refused", () => {
	for (const tasks of [["dance"], [], "chat", ["unknown"]]) {
		assert.throws(() => setModelTasks(createDefaultStudioSettings(), { ...speaker, tasks }), { code: "invalidModelTasks" });
	}
});

test("damaged entries and those of a provider that is gone are left out", () => {
	const saved = { chosenModelTasks: [null, speaker, { ...speaker, tasks: ["chat"] }, { ...speaker, providerId: "gone" }, { ...speaker, model: 7 }, { ...speaker, model: "other", tasks: ["dance"] }] };
	assert.deepEqual(findValidStudioSettings(saved, providers).chosenModelTasks, [speaker]);
	for (const nothing of [undefined, null, [], { chosenModelTasks: "no" }]) assert.deepEqual(findValidStudioSettings(nothing, providers), createDefaultStudioSettings());
});

test("removing a provider removes what was chosen for its models", () => {
	assert.deepEqual(removeProviderStudioSettings({ chosenModelTasks: [speaker, { ...speaker, providerId: "lan-2" }] }, "lan").chosenModelTasks, [{ ...speaker, providerId: "lan-2" }]);
});
