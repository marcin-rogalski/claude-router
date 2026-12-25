const englishMessages = {
	noSuchKind: ({ kind }) => `unknown provider kind: ${kind}`,
	pinIsClaude: ({ model }) => `model ${model} starts with “claude”, so the router would send it to Anthropic`,
	haikuIsClaude: ({ model }) => `model ${model} starts with “claude”, so haiku would stay at Anthropic`,
	noSuchProvider: ({ providerId }) => `there is no provider ${providerId}`,
	modelHasNoProvider: ({ model }) => `model ${model} has no provider, and no default provider is set`,
	invalidAddress: ({ text }) => `“${text}” is not an address, for example http://127.0.0.1:11434`,
	invalidScheme: () => "the address must start with http:// or https://",
	addressHasLogin: () => "the address must not hold a user name or a password: type the key in the API key field",
	remoteOmlxNeedsKey: () => "oMLX at an address other than this computer needs its own API key: the oMLX settings key does not go there",
	nameTaken: ({ name }) => `a provider named “${name}” already exists`,
	addressMovedKey: ({ name }) => `the address of ${name} changed, so type the API key again: the stored key does not go to a new address`,
	cannotRemoveDefault: () => "the default provider cannot be removed: make another one the default first",
	invalidImageSize: ({ text, max }) => `“${text}” is not an image size: use width x height, for example 1920x1080, with sides up to ${max}`,
	invalidImageSteps: ({ text, max }) => `“${text}” is not a number of steps: use a whole number from 1 to ${max}`,
	imageModelNotPinned: ({ model }) => `image model ${model} is not pinned`,
	imageSizeNameMissing: () => "the size has no name",
	imageSizeTaken: ({ size }) => `the size ${size} is already on the list`,
	noSuchImageSize: ({ size }) => `the size ${size} is not on the list`,
	cannotRemoveLastImageSize: () => "the last size cannot be removed: add another one first",
	invalidModelTasks: ({ model }) => `this is nothing model ${model} can be set to do`,
	damagedFile: ({ path }) => `${path} is not valid JSON, so mend it first`,
	noOmlxApiKey: ({ path }) => `no auth.api_key in ${path}`,
};

export const providerErrorCodes = Object.keys(englishMessages);

/**
 * A refused provider change. `message` is English for the router's log and its HTTP errors;
 * the plugin worker translates `code` and `params` for the panel.
 */
export class ProviderError extends Error {
	constructor(code, params = {}) {
		super(englishMessages[code](params));
		this.name = "ProviderError";
		this.code = code;
		this.params = params;
	}
}
