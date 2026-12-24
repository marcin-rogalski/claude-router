import assert from "node:assert/strict";
import { test } from "orca/testing";
import { createTranslator } from "./runtime/i18n/translator.mjs";
import { formatAddress, formatImageName, formatModelCount, formatModelSize } from "./src/format.ts";

test("sizes are in decimal gigabytes, rounded from 10 GB up, with the decimal mark of the language", () => {
	assert.equal(formatModelSize(51_000_000_000, "pl-PL"), "51 GB");
	assert.equal(formatModelSize(4_240_000_000, "pl-PL"), "4,2 GB");
	assert.equal(formatModelSize(1_000_000_000, "pl-PL"), "1,0 GB");
	assert.equal(formatModelSize(4_240_000_000, "en"), "4.2 GB");
	assert.equal(formatModelSize(250_000_000, "en"), "250 MB");
});

test("model counts follow the plural forms of the language", () => {
	const countsIn = (locale) => [1, 2, 5, 12, 22, 112].map((count) => formatModelCount(count, createTranslator(locale).translate));
	assert.deepEqual(countsIn("pl"), ["1 model", "2 modele", "5 modeli", "12 modeli", "22 modele", "112 modeli"]);
	assert.deepEqual(countsIn("en"), ["1 model", "2 models", "5 models", "12 models", "22 models", "112 models"]);
});

test("an address loses its http scheme and trailing slash", () => {
	assert.equal(formatAddress("http://127.0.0.1:8099/"), "127.0.0.1:8099");
	assert.equal(formatAddress("https://models.example/v1"), "https://models.example/v1");
});

test("an image is named by the prompt in its file name, and a file named by a person keeps that name", () => {
	assert.equal(formatImageName("2026-01-02-030405-rudy-lis-czyta-mapę.png"), "rudy lis czyta mapę");
	assert.equal(formatImageName("logo-v1.2-final.png"), "logo-v1.2-final");
});
