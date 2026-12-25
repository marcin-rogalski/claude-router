import assert from "node:assert/strict";
import { test } from "node:test";
import { ProviderError, providerErrorCodes } from "../provider-error.mjs";
import { createTranslator, dictionariesByLanguage, getLanguageFromLocale } from "./translator.mjs";

const { en, pl } = dictionariesByLanguage;
const languages = Object.keys(dictionariesByLanguage);

const listPlaceholders = (message) => [...new Set([...message.matchAll(/\{(\w+)\}/g)].map((match) => match[1]))].sort();
const listTexts = (message) => (typeof message === "string" ? [message] : Object.values(message));

for (const language of languages) {
	test(`${language} has every key English has, and no other`, () => {
		const dictionary = dictionariesByLanguage[language];
		assert.deepEqual(
			Object.keys(en).filter((key) => !Object.hasOwn(dictionary, key)),
			[],
			`keys missing in ${language}`,
		);
		assert.deepEqual(
			Object.keys(dictionary).filter((key) => !Object.hasOwn(en, key)),
			[],
			`keys ${language} has and English lacks`,
		);
	});

	test(`${language} fills every plural form its language needs, and every text says something`, () => {
		const categories = new Intl.PluralRules(language).resolvedOptions().pluralCategories;
		for (const [key, message] of Object.entries(dictionariesByLanguage[language])) {
			if (typeof message !== "string") assert.deepEqual(Object.keys(message).sort(), [...categories].sort(), `${language} ${key}`);
			for (const text of listTexts(message)) assert.ok(text.trim().length > 0, `${language} ${key} is empty`);
		}
	});

	test(`${language} uses the same placeholders as English in every key`, () => {
		for (const [key, message] of Object.entries(dictionariesByLanguage[language])) {
			for (const text of listTexts(message)) assert.deepEqual(listPlaceholders(text), listPlaceholders(listTexts(en[key]).at(-1)), `${language} ${key}`);
		}
	});
}

test("Polish counts follow the Polish plural forms", () => {
	const { translate } = createTranslator("pl");
	const count = (value) => translate("models.count", { count: value });
	assert.deepEqual([0, 1, 2, 4, 5, 12, 14, 22, 112].map(count), ["0 modeli", "1 model", "2 modele", "4 modele", "5 modeli", "12 modeli", "14 modeli", "22 modele", "112 modeli"]);
});

test("English counts have a singular and a plural", () => {
	const { translate } = createTranslator("en");
	assert.deepEqual([0, 1, 2, 5].map((count) => translate("models.count", { count })), ["0 models", "1 model", "2 models", "5 models"]);
});

test("a locale picks its language, and English is the fallback for any other", () => {
	assert.deepEqual(["pl", "pl-PL", "PL", "en-US", "de-DE", "fr", "valueOf", "constructor", "", "not a locale", undefined].map(getLanguageFromLocale), [
		"pl", "pl", "pl", "en", "en", "en", "en", "en", "en", "en", "en",
	]);
});

test("text and formatting agree: a language without a dictionary formats in English", () => {
	assert.deepEqual(["pl-PL", "en-GB", "de-DE", "pl", undefined].map((locale) => createTranslator(locale).locale), ["pl-PL", "en-GB", "en", "pl", "en"]);
});

test("a message fills its placeholders, and an unknown one stays as written", () => {
	const { translate } = createTranslator("en");
	assert.equal(translate("store.pinFailed", { model: "qwen3" }), "Could not pin qwen3");
	assert.equal(translate("store.pinFailed"), "Could not pin {model}");
});

test("an unknown key comes back as itself", () => {
	const { translate } = createTranslator("pl");
	assert.equal(translate("not.a.key"), "not.a.key");
});

test("every provider error has both languages, and its English router message equals the English dictionary text", () => {
	const { translate } = createTranslator("en");
	for (const code of providerErrorCodes) {
		const key = `providerError.${code}`;
		assert.ok(Object.hasOwn(en, key) && Object.hasOwn(pl, key), `${key} is missing`);
		const params = Object.fromEntries(listPlaceholders(en[key]).map((name) => [name, `<${name}>`]));
		assert.equal(new ProviderError(code, params).message, translate(key, params), code);
	}
});

test("every provider error key in the dictionaries has a code", () => {
	const keys = Object.keys(en).filter((key) => key.startsWith("providerError."));
	assert.deepEqual(keys.map((key) => key.slice("providerError.".length)).sort(), [...providerErrorCodes].sort());
});
