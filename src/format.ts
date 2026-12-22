const engineTypeDescriptions: Record<string, string> = {
	audio_stt: "mowa na tekst",
	audio_tts: "tekst na mowę",
	embedding: "embedding",
	reranker: "reranker",
};

export function formatModelCount(count: number): string {
	const lastDigit = count % 10;
	const lastTwoDigits = count % 100;
	if (count === 1) return "1 model";
	if (lastDigit >= 2 && lastDigit <= 4 && (lastTwoDigits < 12 || lastTwoDigits > 14)) return `${count} modele`;
	return `${count} modeli`;
}

export function formatModelSize(sizeBytes: number): string {
	const sizeGb = sizeBytes / 1e9;
	if (sizeGb < 1) return `${Math.max(1, Math.round(sizeBytes / 1e6))} MB`;
	return `${sizeGb >= 10 ? Math.round(sizeGb) : sizeGb.toFixed(1).replace(".", ",")} GB`;
}

export function describeEngineType(engineType: string | undefined): string | undefined {
	return engineType === undefined ? undefined : (engineTypeDescriptions[engineType] ?? engineType);
}

export function formatAddress(baseUrl: string): string {
	return baseUrl.replace(/^http:\/\//, "").replace(/\/$/, "");
}

export function getErrorMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}
