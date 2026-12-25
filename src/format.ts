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

/** Turns `2026-01-31-120000-red-fox.png`, the router's own file name, into `red fox`; any other name loses its extension only. */
export function formatImageName(fileName: string): string {
	const nameWithoutExtension = fileName.replace(/\.[^.]+$/, "");
	const slug = nameWithoutExtension.match(/^\d{4}-\d{2}-\d{2}-\d{6}-(.+)$/)?.[1];
	return slug === undefined ? nameWithoutExtension : slug.replaceAll("-", " ");
}

export const getImageNameFromPath = (path: string) => formatImageName(path.slice(path.lastIndexOf("/") + 1));

export const formatSavedAt = (savedAtMs: number, locale: string) => new Date(savedAtMs).toLocaleString(locale, { dateStyle: "medium", timeStyle: "short" });

/** Writes 64 seconds as `1:04`. */
export function formatPlayingTime(soundSeconds: number): string {
	const wholeSeconds = Math.round(soundSeconds);
	return `${Math.floor(wholeSeconds / 60)}:${String(wholeSeconds % 60).padStart(2, "0")}`;
}
