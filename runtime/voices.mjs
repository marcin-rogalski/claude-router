const requestTimeoutMs = 10 * 1000;
const maxVoiceCount = 500;
const maxVoiceLength = 200;

function createRequest(provider, model) {
	const baseUrl = provider.baseUrl.replace(/\/$/, "");
	if (provider.kind === "ollama") return [`${baseUrl}/api/show`, { method: "POST", body: JSON.stringify({ model }) }];
	return [`${baseUrl}/v1/audio/voices?model=${encodeURIComponent(model)}`, {}];
}

const getVoiceName = (voice) => (typeof voice === "string" ? voice : (voice?.id ?? voice?.voice_id ?? voice?.name));

/** The voices a speech model can use. Empty when the provider names none, and then the model uses a voice of its own. */
export async function listVoices(provider, { model, apiKey, fetch, signal }) {
	const [url, options] = createRequest(provider, model);
	try {
		const response = await fetch(url, {
			...options,
			headers: { ...(options.body && { "content-type": "application/json" }), ...(apiKey && { authorization: `Bearer ${apiKey}` }) },
			signal: AbortSignal.any([AbortSignal.timeout(requestTimeoutMs), ...(signal ? [signal] : [])]),
		});
		const voices = response.ok ? (await response.json())?.voices : undefined;
		if (!Array.isArray(voices)) return [];
		const names = voices.map(getVoiceName).filter((name) => typeof name === "string" && name !== "" && name.length <= maxVoiceLength);
		return [...new Set(names)].slice(0, maxVoiceCount);
	} catch {
		return [];
	}
}
