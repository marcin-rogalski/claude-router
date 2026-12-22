import { en } from "./en.mjs";
import { pl } from "./pl.mjs";

const fallbackLanguage = "en";
export const dictionariesByLanguage = { en, pl };

/** @typedef {keyof typeof en} MessageKey */
/** @typedef {Record<string, string | number>} MessageParams */
/** @typedef {(key: MessageKey, params?: MessageParams) => string} Translate */
/** @typedef {{ language: string, locale: string, translate: Translate }} Translator */

function parseLocale(locale) {
	try {
		return new Intl.Locale(locale);
	} catch {
		return undefined;
	}
}

/** The language of `locale` when it has a dictionary, English otherwise. */
export function getLanguageFromLocale(locale) {
	const language = parseLocale(locale)?.language;
	return language !== undefined && Object.hasOwn(dictionariesByLanguage, language) ? language : fallbackLanguage;
}

/**
 * `locale` is what dates and numbers are formatted in: the given tag when its language has a
 * dictionary, so text and formatting agree, and the language itself otherwise.
 * @param {string | undefined} locale
 * @returns {Translator}
 */
export function createTranslator(locale) {
	const language = getLanguageFromLocale(locale);
	const dictionary = dictionariesByLanguage[language];
	const pluralRules = new Intl.PluralRules(language);
	const parsedLocale = parseLocale(locale);
	return {
		language,
		locale: parsedLocale?.language === language ? parsedLocale.baseName : language,
		translate(key, params = {}) {
			const message = dictionary[key] ?? en[key] ?? key;
			const text = typeof message === "string" ? message : (message[pluralRules.select(Number(params.count))] ?? message.other);
			return text.replace(/\{(\w+)\}/g, (placeholder, name) => String(params[name] ?? placeholder));
		},
	};
}
