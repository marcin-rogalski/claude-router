import assert from "node:assert/strict";
import { test } from "node:test";
import { getMediaKind } from "./runtime/media-kinds.mjs";
import { findMediaModelChoice, listAbleModels } from "./src/media-model-choice.ts";

const [speech, vector] = ["speech", "vector"].map(getMediaKind);
const catalogs = [
	{ providerId: "omlx", models: [{ id: "chatty", tasks: ["chat"] }, { id: "nameless", tasks: ["unknown"] }, { id: "speaker", tasks: ["textToSpeech"] }] },
	{ providerId: "lan", models: [{ id: "chatty", tasks: ["chat"] }, { id: "embedder", tasks: ["embedding"] }] },
];
const createConfig = (changes) => ({ providers: [{ id: "omlx", name: "oMLX" }, { id: "lan", name: "LAN" }], pinnedModels: [], defaultMediaModels: {}, ...changes });

test("drawings are offered every model that chats, also one nobody describes, with the pinned ones first", () => {
	const pinned = { providerId: "lan", model: "chatty" };
	assert.deepEqual(listAbleModels(vector, createConfig({ pinnedModels: [pinned] }), catalogs), [pinned, { providerId: "omlx", model: "chatty" }, { providerId: "omlx", model: "nameless" }]);
});

test("the chosen model comes before the default, and the first one stands in while nothing was chosen", () => {
	const config = createConfig({ defaultMediaModels: { vector: { providerId: "lan", model: "chatty" } } });
	const chosen = { providerId: "omlx", model: "nameless" };
	assert.deepEqual(findMediaModelChoice(vector, config, catalogs, chosen), { status: "ready", ...chosen });
	assert.deepEqual(findMediaModelChoice(vector, config, catalogs), { status: "ready", providerId: "lan", model: "chatty" });
	assert.deepEqual(findMediaModelChoice(speech, config, catalogs), { status: "ready", providerId: "omlx", model: "speaker" });
});

test("a default whose provider does not answer is unavailable and not replaced", () => {
	const speaker = { providerId: "lan", model: "speaker" };
	assert.deepEqual(findMediaModelChoice(speech, createConfig({ defaultMediaModels: { speech: speaker } }), catalogs), { status: "unavailable", ...speaker, providerName: "LAN" });
	assert.deepEqual(findMediaModelChoice(speech, createConfig(), [catalogs[1]]), { status: "noneAble" });
	assert.deepEqual(findMediaModelChoice(speech, createConfig(), null), { status: "loading" });
});
