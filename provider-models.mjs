const requestTimeoutMs = 5000;
const nonChatEngineTypes = new Set(["audio_stt", "audio_tts", "embedding", "reranker"]);

function trimBaseUrl(provider) {
	return provider.baseUrl.replace(/\/$/, "");
}

export async function fetchProviderModelIds(provider, { apiKey, fetch }) {
	const url = `${trimBaseUrl(provider)}/v1/models`;
	let response;
	try {
		response = await fetch(url, {
			headers: apiKey ? { authorization: `Bearer ${apiKey}` } : {},
			signal: AbortSignal.timeout(requestTimeoutMs),
		});
	} catch (error) {
		throw new Error(`${provider.name} nie odpowiada pod ${provider.baseUrl} (${error.cause?.code ?? error.message})`);
	}
	if (!response.ok) throw new Error(`${provider.name} odpowiedział ${response.status} na ${url}`);
	const body = await response.json();
	if (!Array.isArray(body?.data)) throw new Error(`${provider.name} nie podał listy modeli w polu data`);
	return body.data
		.map((model) => model?.id)
		.filter((id) => typeof id === "string" && id.length > 0)
		.sort((left, right) => left.localeCompare(right));
}

function isOmlxHelper(model) {
	return model?.is_helper === true || model?.is_dflash_draft === true;
}

// Only the oMLX admin API says which models are drafts and helpers, or speech and embeddings.
async function fetchOmlxModelKinds(provider, { apiKey, fetch }) {
	const login = await fetch(`${trimBaseUrl(provider)}/admin/api/login`, {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({ api_key: apiKey }),
		signal: AbortSignal.timeout(requestTimeoutMs),
	});
	if (!login.ok) throw new Error(`oMLX admin login answered ${login.status}`);
	const cookie = login.headers.getSetCookie().map((header) => header.split(";")[0]).join("; ");
	const response = await fetch(`${trimBaseUrl(provider)}/admin/api/models`, {
		headers: { cookie },
		signal: AbortSignal.timeout(requestTimeoutMs),
	});
	if (!response.ok) throw new Error(`oMLX admin models answered ${response.status}`);
	const models = (await response.json())?.models ?? [];
	return {
		helperIds: new Set(models.filter(isOmlxHelper).map((model) => model.id)),
		nonChatIds: new Set(models.filter((model) => nonChatEngineTypes.has(model?.engine_type)).map((model) => model.id)),
	};
}

export async function fetchProviderModels(provider, { apiKey, fetch }) {
	const ids = await fetchProviderModelIds(provider, { apiKey, fetch });
	let kinds = { helperIds: new Set(), nonChatIds: new Set() };
	if (provider.kind === "omlx" && apiKey) {
		try {
			kinds = await fetchOmlxModelKinds(provider, { apiKey, fetch });
		} catch (error) {
			console.error(`claude-router: cannot read oMLX model kinds: ${error.message}`);
		}
	}
	return ids.filter((id) => !kinds.helperIds.has(id)).map((id) => ({ id, canChat: !kinds.nonChatIds.has(id) }));
}
