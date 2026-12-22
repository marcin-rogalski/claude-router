import assert from "node:assert/strict";
import { test } from "orca/testing";
import { describeEngineType, formatAddress, formatModelCount, formatModelSize } from "./src/format.ts";

test("sizes are in decimal gigabytes, rounded from 10 GB up and with a comma below", () => {
	assert.equal(formatModelSize(51_000_000_000), "51 GB");
	assert.equal(formatModelSize(4_240_000_000), "4,2 GB");
	assert.equal(formatModelSize(1_000_000_000), "1,0 GB");
	assert.equal(formatModelSize(250_000_000), "250 MB");
});

test("model counts follow Polish plural forms", () => {
	assert.deepEqual([1, 2, 5, 12, 22, 112].map(formatModelCount), ["1 model", "2 modele", "5 modeli", "12 modeli", "22 modele", "112 modeli"]);
});

test("engine types read as Polish descriptions, and an unknown one stays as it is", () => {
	assert.equal(describeEngineType("audio_stt"), "mowa na tekst");
	assert.equal(describeEngineType("future_engine"), "future_engine");
	assert.equal(describeEngineType(undefined), undefined);
});

test("an address loses its http scheme and trailing slash", () => {
	assert.equal(formatAddress("http://127.0.0.1:8099/"), "127.0.0.1:8099");
	assert.equal(formatAddress("https://models.example/v1"), "https://models.example/v1");
});
