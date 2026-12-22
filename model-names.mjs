const tokenSeparators = /[-\s:]+/;
// Tokens that name how a model was packed or which part of it runs, never the model itself.
const packagingTokens = [
	/^o?q\d+e?(_[a-z0-9]+)*$/i,
	/^iq\d+(_[a-z0-9]+)*$/i,
	/^(int|fp|bf)\d+$/i,
	/^\d+bit$/i,
	/^a\d+(\.\d+)?b$/i,
	/^(mtp|gguf|mlx|awq|gptq|preview)$/i,
];

/**
 * A model's name in the lists when the owner has not chosen one: the ID without its owner,
 * quantisation, format, active-parameter and preview tokens.
 * @param {string} modelId
 * @returns {string}
 */
export function calculateDefaultModelName(modelId) {
	const idWithoutOwner = modelId.slice(modelId.lastIndexOf("/") + 1);
	const nameTokens = idWithoutOwner
		.split(tokenSeparators)
		.filter((token) => token !== "" && !packagingTokens.some((pattern) => pattern.test(token)))
		.map((token) => token.replaceAll("_", " ").trim());
	return nameTokens.join(" ").replace(/\s+/g, " ").trim() || modelId;
}

/**
 * Names the owner chose, by provider ID and then model ID.
 * @typedef {Record<string, Record<string, string>>} ModelNames
 */

/**
 * @param {ModelNames} modelNames
 * @returns {string}
 */
export function getModelName(modelNames, providerId, modelId) {
	const chosenName = providerId !== undefined && Object.hasOwn(modelNames, providerId) && Object.hasOwn(modelNames[providerId], modelId) ? modelNames[providerId][modelId] : undefined;
	return chosenName ?? calculateDefaultModelName(modelId);
}

/** An empty name, or one equal to the default, removes the owner's choice so the default can follow the rule. */
export function setModelName(modelNames, { providerId, model, name }) {
	const { [providerId]: providerNames = {}, ...otherProviders } = modelNames;
	const { [model]: _replaced, ...otherNames } = providerNames;
	const trimmedName = name.trim();
	const isChosen = trimmedName !== "" && trimmedName !== calculateDefaultModelName(model);
	const names = isChosen ? { ...otherNames, [model]: trimmedName } : otherNames;
	return Object.keys(names).length === 0 ? otherProviders : { ...otherProviders, [providerId]: names };
}

export function removeProviderModelNames(modelNames, providerId) {
	const { [providerId]: _removed, ...otherProviders } = modelNames;
	return otherProviders;
}

const isRecord = (value) => typeof value === "object" && value !== null && !Array.isArray(value);

/** Keeps what storage returned only if it has the shape of ModelNames; anything else is no names. */
export function toModelNames(stored) {
	if (!isRecord(stored)) return {};
	const namesByProvider = Object.entries(stored)
		.filter(([, names]) => isRecord(names))
		.map(([providerId, names]) => [providerId, Object.fromEntries(Object.entries(names).filter(([, name]) => typeof name === "string" && name.trim() !== ""))])
		.filter(([, names]) => Object.keys(names).length > 0);
	return Object.fromEntries(namesByProvider);
}
