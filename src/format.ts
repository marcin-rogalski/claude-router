import type { Translate } from "../runtime/i18n/translator.mjs";

export function formatModelCount(count: number, translate: Translate): string {
	return translate("models.count", { count });
}

export function formatModelSize(sizeBytes: number, locale: string): string {
	const sizeGb = sizeBytes / 1e9;
	if (sizeGb < 1) return `${Math.max(1, Math.round(sizeBytes / 1e6))} MB`;
	const digits = sizeGb >= 10 ? 0 : 1;
	return `${sizeGb.toLocaleString(locale, { minimumFractionDigits: digits, maximumFractionDigits: digits })} GB`;
}

export function formatAddress(baseUrl: string): string {
	return baseUrl.replace(/^http:\/\//, "").replace(/\/$/, "");
}

export function getErrorMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}
