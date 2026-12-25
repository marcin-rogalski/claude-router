import { createTranslator } from "./runtime/i18n/translator.mjs";
import { ProviderError } from "./runtime/provider-error.mjs";

const localeKey = "locale";

/**
 * Orca tells only a panel its language, so the worker speaks the one a panel last reported,
 * saved across worker restarts, and the system's until a panel has.
 */
export async function startWorkerLanguage(orca, { systemLocale, onChange }) {
	let translator = createTranslator((await orca.storage.get(localeKey)) ?? systemLocale);
	return {
		translate: (key, params) => translator.translate(key, params),
		getLocale: () => translator.locale,
		async changeLocale(locale) {
			const next = createTranslator(locale);
			if (next.locale === translator.locale) return;
			translator = next;
			await orca.storage.set(localeKey, locale);
			await onChange(next);
		},
	};
}

export function getMessageFromError(error, translate) {
	return error instanceof ProviderError ? translate(`providerError.${error.code}`, error.params) : error.message;
}
