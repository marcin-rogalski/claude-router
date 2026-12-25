// The providers module of version 0.13.1 with what it imports, bundled unchanged from commit 5f71464.
// runtime/providers.mjs
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

// runtime/provider-error.mjs
var englishMessages = {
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
  damagedFile: ({ path }) => `${path} is not valid JSON, so mend it first`,
  noOmlxApiKey: ({ path }) => `no auth.api_key in ${path}`
};
var providerErrorCodes = Object.keys(englishMessages);
var ProviderError = class extends Error {
  constructor(code, params = {}) {
    super(englishMessages[code](params));
    this.name = "ProviderError";
    this.code = code;
    this.params = params;
  }
};

// runtime/image-size.mjs
var usualDrawingLimits = { minSidePx: 256, maxSidePx: 2048, maxAreaPx: 2048 * 2048, stepPx: 16 };
var minExactSideShare = 0.85;
var maxImageSidePx = 8192;
var imageSizePattern = /^([1-9]\d{0,4})x([1-9]\d{0,4})$/;
var parseSides = (size) => imageSizePattern.exec(size).slice(1).map(Number);
var clamp = (value, min, max) => Math.min(Math.max(value, min), max);
function isImageSize(size) {
  return typeof size === "string" && imageSizePattern.test(size) && Math.max(...parseSides(size)) <= maxImageSidePx;
}
function assertImageSizeIsValid(size) {
  if (!isImageSize(size)) throw new ProviderError("invalidImageSize", { text: String(size), max: maxImageSidePx });
}
function parseImageSize(size) {
  assertImageSizeIsValid(size);
  const [widthPx, heightPx] = parseSides(size);
  return { widthPx, heightPx };
}
function calculateGreatestCommonDivisor(left, right) {
  return right === 0 ? left : calculateGreatestCommonDivisor(right, left % right);
}
function findExactSides(sides, { minSidePx, maxSidePx, maxAreaPx, stepPx }) {
  const divisor = calculateGreatestCommonDivisor(...sides);
  const [widthStepPx, heightStepPx] = sides.map((sidePx) => sidePx / divisor * stepPx);
  const count = Math.floor(Math.min(maxSidePx / Math.max(widthStepPx, heightStepPx), Math.sqrt(maxAreaPx / (widthStepPx * heightStepPx))));
  return Math.min(widthStepPx, heightStepPx) * count >= minSidePx ? [widthStepPx * count, heightStepPx * count] : void 0;
}
function calculateDrawnSize(size, limits = usualDrawingLimits) {
  const { minSidePx, maxSidePx, maxAreaPx, stepPx } = limits;
  const { widthPx, heightPx } = parseImageSize(size);
  const sides = [widthPx, heightPx];
  const coveringSides = sides.map((sidePx) => Math.ceil(sidePx / stepPx) * stepPx);
  const isWithinLimits = Math.min(...sides) >= minSidePx && Math.max(...coveringSides) <= maxSidePx && coveringSides[0] * coveringSides[1] <= maxAreaPx;
  if (isWithinLimits) return coveringSides.join("x");
  const longestPx = Math.max(...sides);
  const shortestPx = Math.min(...sides);
  const largestScale = Math.min(maxSidePx / longestPx, Math.sqrt(maxAreaPx / (widthPx * heightPx)));
  const scale = Math.min(largestScale, Math.max(1, minSidePx / shortestPx));
  const exactSides = scale === largestScale ? findExactSides(sides, limits) : void 0;
  if (exactSides && Math.max(...exactSides) >= longestPx * scale * minExactSideShare) return exactSides.join("x");
  const roundDown = (sidePx) => Math.floor(sidePx / stepPx) * stepPx;
  const lowestPx = Math.ceil(minSidePx / stepPx) * stepPx;
  const drawnShortestPx = clamp(Math.round(shortestPx * scale / stepPx) * stepPx, lowestPx, roundDown(Math.min(maxSidePx, Math.sqrt(maxAreaPx))));
  const drawnLongestPx = clamp(Math.round(longestPx * scale / stepPx) * stepPx, lowestPx, roundDown(Math.min(maxSidePx, maxAreaPx / drawnShortestPx)));
  return (widthPx >= heightPx ? [drawnLongestPx, drawnShortestPx] : [drawnShortestPx, drawnLongestPx]).join("x");
}

// runtime/image-settings.mjs
var maxSizeNameLength = 40;
var maxImageSteps = 150;
var startingSizes = ["1920x1080", "2560x1440", "3840x2160", "1024x1024", "1080x1920"];
var isSameModel = (left, right) => left?.providerId === right?.providerId && left?.model === right?.model;
var isImageStepCount = (steps) => Number.isInteger(steps) && steps >= 1 && steps <= maxImageSteps;
function assertImageStepsAreValid(steps) {
  if (!isImageStepCount(steps)) throw new ProviderError("invalidImageSteps", { text: String(steps), max: maxImageSteps });
}
function createDefaultImageSettings() {
  return { pinnedModels: [], sizes: startingSizes.map((size) => ({ size })), defaultSize: startingSizes[0] };
}
function withPinnedModels(settings, pinnedModels) {
  const { defaultModel, ...rest } = settings;
  const generatingModels = pinnedModels.filter(({ isEditOnly }) => !isEditOnly);
  const nextDefault = generatingModels.find((pinned) => isSameModel(pinned, defaultModel)) ?? generatingModels[0];
  return { ...rest, pinnedModels, ...nextDefault && { defaultModel: { providerId: nextDefault.providerId, model: nextDefault.model } } };
}
function withSizes(settings, sizes) {
  const isDefaultKept = sizes.some(({ size }) => size === settings.defaultSize);
  return { ...settings, sizes, defaultSize: isDefaultKept ? settings.defaultSize : sizes[0].size };
}
function listValidPinnedModels(pinnedModels, providers) {
  const valid = [];
  for (const { providerId, model, steps, isEditOnly } of Array.isArray(pinnedModels) ? pinnedModels.filter(Boolean) : []) {
    const isKnown = typeof model === "string" && model !== "" && providers.some((provider) => provider.id === providerId);
    if (!isKnown || valid.some((pinned) => isSameModel(pinned, { providerId, model }))) continue;
    valid.push({ providerId, model, ...isImageStepCount(steps) && { steps }, ...isEditOnly === true && { isEditOnly } });
  }
  return valid;
}
function listValidSizes(sizes) {
  const valid = [];
  for (const { size, name } of Array.isArray(sizes) ? sizes.filter(Boolean) : []) {
    if (!isImageSize(size) || valid.some((known) => known.size === size)) continue;
    valid.push({ size, ...typeof name === "string" && name.trim() !== "" && { name: name.trim().slice(0, maxSizeNameLength) } });
  }
  return valid;
}
function findValidOwnSettings(saved, providers) {
  const defaults = createDefaultImageSettings();
  if (!saved) return defaults;
  const sizes = listValidSizes(saved.sizes);
  const settings = { ...defaults, defaultSize: saved.defaultSize, defaultModel: saved.defaultModel };
  return withPinnedModels(withSizes(settings, sizes.length > 0 ? sizes : defaults.sizes), listValidPinnedModels(saved.pinnedModels, providers));
}
function findValidImageSettings({ saved, imageDefaults }, providers) {
  const settings = findValidOwnSettings(saved, providers);
  const [chosen] = listValidPinnedModels([imageDefaults], providers);
  if (!chosen || findPinnedImageModel(settings, chosen)?.isEditOnly) return settings;
  const areStepsChosen = chosen.steps !== void 0 || isSameModel(chosen, settings.defaultModel);
  const withModel = pinImageModel(settings, chosen);
  return setDefaultImageModel(areStepsChosen ? setImageModelSteps(withModel, chosen) : withModel, chosen);
}
function findImageDefaults(settings) {
  const pinned = settings.defaultModel && findPinnedImageModel(settings, settings.defaultModel);
  return pinned && { ...pinned, size: calculateDrawnSize(settings.defaultSize) };
}
function findPinnedImageModel(settings, imageModel) {
  return settings.pinnedModels.find((pinned) => isSameModel(pinned, imageModel));
}
var withoutEditOnlyMark = ({ isEditOnly: _isEditOnly, ...pinned }) => pinned;
function assertImageModelIsPinned(settings, imageModel) {
  if (!findPinnedImageModel(settings, imageModel)) throw new ProviderError("imageModelNotPinned", { model: imageModel.model });
}
function pinImageModel(settings, { providerId, model, isEditOnly }) {
  if (findPinnedImageModel(settings, { providerId, model })) return settings;
  return withPinnedModels(settings, [...settings.pinnedModels, { providerId, model, ...isEditOnly === true && { isEditOnly } }]);
}
function unpinProviderImageModels(settings, providerId) {
  return withPinnedModels(settings, settings.pinnedModels.filter((pinned) => pinned.providerId !== providerId));
}
function setDefaultImageModel(settings, { providerId, model }) {
  assertImageModelIsPinned(settings, { providerId, model });
  const pinnedModels = settings.pinnedModels.map((pinned) => isSameModel(pinned, { providerId, model }) ? withoutEditOnlyMark(pinned) : pinned);
  return { ...settings, pinnedModels, defaultModel: { providerId, model } };
}
function setImageModelSteps(settings, { providerId, model, steps }) {
  assertImageModelIsPinned(settings, { providerId, model });
  if (steps !== void 0) assertImageStepsAreValid(steps);
  const withSteps = ({ steps: _steps, ...pinned }) => ({ ...pinned, ...steps !== void 0 && { steps } });
  return { ...settings, pinnedModels: settings.pinnedModels.map((pinned) => isSameModel(pinned, { providerId, model }) ? withSteps(pinned) : pinned) };
}

// runtime/json-file.mjs
function parseJsonFile(text, path) {
  try {
    return JSON.parse(text);
  } catch {
    throw new ProviderError("damagedFile", { path });
  }
}

// runtime/provider-address.mjs
var loopbackHostnames = /* @__PURE__ */ new Set(["127.0.0.1", "localhost", "[::1]"]);
function isLoopbackBaseUrl(baseUrl) {
  return loopbackHostnames.has(new URL(baseUrl).hostname);
}
function isRemoteAddress(text) {
  return URL.canParse(text) && !isLoopbackBaseUrl(text);
}

// runtime/providers.mjs
var providerRoutesFileName = "provider-routes.json";
var providerKinds = [
  { kind: "omlx", name: "oMLX", baseUrl: "http://127.0.0.1:8099", apiKeySource: "omlx-settings" },
  { kind: "lmstudio", name: "LM Studio", baseUrl: "http://127.0.0.1:1234", apiKeySource: "routes" },
  { kind: "ollama", name: "Ollama", baseUrl: "http://127.0.0.1:11434", apiKeySource: "routes" },
  { kind: "compatible", name: "Other Anthropic-compatible", baseUrl: "", apiKeySource: "routes" }
];
function getProviderKind(kind) {
  const providerKind = providerKinds.find((candidate) => candidate.kind === kind);
  if (!providerKind) throw new ProviderError("noSuchKind", { kind });
  return providerKind;
}
function getOmlxSettingsPath(homeDir) {
  return join(homeDir, ".omlx", "settings.json");
}
function createDefaultProviderRoutes(homeDir) {
  const omlx = getProviderKind("omlx");
  const providers = existsSync(getOmlxSettingsPath(homeDir)) ? [{ id: "omlx", name: omlx.name, kind: "omlx", baseUrl: omlx.baseUrl }] : [];
  return { providers, defaultProviderId: providers[0]?.id, providerIdsByModel: {}, imageSettings: createDefaultImageSettings() };
}
function removeLogin(baseUrl) {
  if (!URL.canParse(baseUrl)) return baseUrl;
  const url = new URL(baseUrl);
  if (!url.username && !url.password) return baseUrl;
  url.username = "";
  url.password = "";
  return url.href.replace(/\/$/, "");
}
function findValidProvider(provider) {
  if (typeof provider?.id !== "string" || typeof provider.baseUrl !== "string") return void 0;
  if (!providerKinds.some((candidate) => candidate.kind === provider.kind)) return void 0;
  const parsed = { id: provider.id, name: String(provider.name ?? provider.id), kind: provider.kind, baseUrl: removeLogin(provider.baseUrl) };
  if (typeof provider.apiKey === "string" && provider.apiKey) parsed.apiKey = provider.apiKey;
  return withPhotoConsent(parsed, provider.photoConsentBaseUrl === parsed.baseUrl);
}
function hasPhotoConsent(provider) {
  return provider.photoConsentBaseUrl === provider.baseUrl;
}
function withPhotoConsent({ photoConsentBaseUrl: _previousConsent, ...provider }, isAllowed) {
  return isAllowed && isRemoteAddress(provider.baseUrl) ? { ...provider, photoConsentBaseUrl: provider.baseUrl } : provider;
}
function findValidHaikuRoute(haikuRoute, providers) {
  if (typeof haikuRoute?.model !== "string" || !providers.some((provider) => provider.id === haikuRoute.providerId)) return void 0;
  return { providerId: haikuRoute.providerId, model: haikuRoute.model };
}
function parseProviderRoutes(text, savedImageSettings) {
  const parsed = parseJsonFile(text, providerRoutesFileName);
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) throw new ProviderError("damagedFile", { path: providerRoutesFileName });
  const providers = Array.isArray(parsed.providers) ? parsed.providers.map(findValidProvider).filter(Boolean) : [];
  const { defaultProviderId = providers[0]?.id } = parsed;
  const routes = {
    providers,
    // Another provider in its place would get conversations meant for the missing one.
    defaultProviderId: providers.some((provider) => provider.id === defaultProviderId) ? defaultProviderId : void 0,
    providerIdsByModel: { ...parsed.providerIdsByModel },
    imageSettings: findValidImageSettings({ saved: savedImageSettings, imageDefaults: parsed.imageDefaults }, providers)
  };
  const haikuRoute = findValidHaikuRoute(parsed.haikuRoute, providers);
  return { ...routes, ...haikuRoute && { haikuRoute } };
}
var serialise = (value) => `${JSON.stringify(value, null, "	")}
`;
function serialiseProviderRoutes({ imageSettings, ...routes }) {
  return serialise({ ...routes, imageDefaults: findImageDefaults(imageSettings) });
}
function serialiseImageSettings(imageSettings) {
  return serialise(imageSettings);
}
function isClaudeModel(model) {
  return model === void 0 || model.startsWith("claude");
}
function isClaudeHaikuModel(model) {
  return typeof model === "string" && model.startsWith("claude") && model.includes("haiku");
}
function findLocalTarget(routes, model) {
  if (isClaudeHaikuModel(model) && routes.haikuRoute) {
    return { provider: getProvider(routes, routes.haikuRoute.providerId), model: routes.haikuRoute.model };
  }
  if (isClaudeModel(model)) return void 0;
  return { provider: getProviderForModel(routes, model), model };
}
function setHaikuRoute(routes, haikuRoute) {
  const rest = { ...routes };
  delete rest.haikuRoute;
  if (!haikuRoute) return rest;
  if (isClaudeModel(haikuRoute.model)) throw new ProviderError("haikuIsClaude", { model: haikuRoute.model });
  getProvider(routes, haikuRoute.providerId);
  return { ...rest, haikuRoute: { providerId: haikuRoute.providerId, model: haikuRoute.model } };
}
function findProvider(routes, providerId) {
  return routes.providers.find((provider) => provider.id === providerId);
}
function getProvider(routes, providerId) {
  const provider = findProvider(routes, providerId);
  if (!provider) throw new ProviderError("noSuchProvider", { providerId });
  return provider;
}
function getProviderForModel(routes, model) {
  if (Object.hasOwn(routes.providerIdsByModel, model)) return getProvider(routes, routes.providerIdsByModel[model]);
  const provider = findProvider(routes, routes.defaultProviderId);
  if (!provider) throw new ProviderError("modelHasNoProvider", { model });
  return provider;
}
function listRoutedProviders(routes) {
  const providerIds = /* @__PURE__ */ new Set([routes.defaultProviderId, routes.haikuRoute?.providerId, ...Object.values(routes.providerIdsByModel)]);
  return routes.providers.filter((provider) => providerIds.has(provider.id));
}
function addModelRoute(routes, { providerId, model }) {
  getProvider(routes, providerId);
  return { ...routes, providerIdsByModel: { ...routes.providerIdsByModel, [model]: providerId } };
}
function removeModelRoute(routes, model) {
  const providerIdsByModel = { ...routes.providerIdsByModel };
  delete providerIdsByModel[model];
  return { ...routes, providerIdsByModel };
}
function parseProviderBaseUrl(text) {
  let url;
  try {
    url = new URL(text.trim());
  } catch {
    throw new ProviderError("invalidAddress", { text });
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") throw new ProviderError("invalidScheme");
  if (url.username || url.password) throw new ProviderError("addressHasLogin");
  return url.href.replace(/\/$/, "");
}
function createProviderId(routes, kind) {
  const takenIds = new Set(routes.providers.map((provider) => provider.id));
  if (!takenIds.has(kind)) return kind;
  let suffix = 2;
  while (takenIds.has(`${kind}-${suffix}`)) suffix += 1;
  return `${kind}-${suffix}`;
}
function assertNewProviderKeyIsTyped({ kind, baseUrl, apiKey }) {
  if (getProviderKind(kind).apiKeySource !== "omlx-settings" || apiKey?.trim()) return;
  if (isLoopbackBaseUrl(parseProviderBaseUrl(baseUrl ?? ""))) return;
  throw new ProviderError("remoteOmlxNeedsKey");
}
function addProvider(routes, { kind, name, baseUrl, apiKey, canAgentsSendPhotos }) {
  assertNewProviderKeyIsTyped({ kind, baseUrl, apiKey });
  const providerKind = getProviderKind(kind);
  const trimmedName = name?.trim() || providerKind.name;
  if (routes.providers.some((provider2) => provider2.name === trimmedName)) throw new ProviderError("nameTaken", { name: trimmedName });
  const provider = { id: createProviderId(routes, kind), name: trimmedName, kind, baseUrl: parseProviderBaseUrl(baseUrl ?? "") };
  if (apiKey?.trim()) provider.apiKey = apiKey.trim();
  return {
    ...routes,
    providers: [...routes.providers, withPhotoConsent(provider, canAgentsSendPhotos === true)],
    defaultProviderId: routes.defaultProviderId ?? provider.id
  };
}
function assertStoredKeyStaysAtAddress(provider, { baseUrl, apiKey }) {
  const newBaseUrl = parseProviderBaseUrl(baseUrl ?? "");
  if (newBaseUrl === provider.baseUrl || apiKey?.trim()) return;
  const isSettingsKey = !provider.apiKey && getProviderKind(provider.kind).apiKeySource === "omlx-settings";
  if (!provider.apiKey && !isSettingsKey) return;
  if (isSettingsKey && isLoopbackBaseUrl(newBaseUrl)) return;
  throw new ProviderError("addressMovedKey", { name: provider.name });
}
function updateProvider(routes, { providerId, name, baseUrl, apiKey, canAgentsSendPhotos }) {
  const existing = getProvider(routes, providerId);
  const providerKind = getProviderKind(existing.kind);
  const trimmedName = name?.trim() || providerKind.name;
  if (routes.providers.some((provider) => provider.id !== providerId && provider.name === trimmedName)) {
    throw new ProviderError("nameTaken", { name: trimmedName });
  }
  assertStoredKeyStaysAtAddress(existing, { baseUrl, apiKey });
  const moved = { ...existing, name: trimmedName, baseUrl: parseProviderBaseUrl(baseUrl ?? "") };
  const updated = withPhotoConsent(moved, canAgentsSendPhotos === void 0 ? hasPhotoConsent(moved) : canAgentsSendPhotos === true);
  if (apiKey?.trim()) updated.apiKey = apiKey.trim();
  return { ...routes, providers: routes.providers.map((provider) => provider.id === providerId ? updated : provider) };
}
function listModelsRoutedTo(routes, providerId) {
  return Object.entries(routes.providerIdsByModel).filter(([, routedProviderId]) => routedProviderId === providerId).map(([model]) => model);
}
function removeProvider(routes, providerId) {
  getProvider(routes, providerId);
  if (providerId === routes.defaultProviderId) throw new ProviderError("cannotRemoveDefault");
  const providerIdsByModel = Object.fromEntries(
    Object.entries(routes.providerIdsByModel).filter(([, routedProviderId]) => routedProviderId !== providerId)
  );
  const remaining = {
    ...routes,
    providers: routes.providers.filter((provider) => provider.id !== providerId),
    providerIdsByModel,
    imageSettings: unpinProviderImageModels(routes.imageSettings, providerId)
  };
  return routes.haikuRoute?.providerId === providerId ? setHaikuRoute(remaining, void 0) : remaining;
}
function setDefaultProvider(routes, providerId) {
  getProvider(routes, providerId);
  return { ...routes, defaultProviderId: providerId };
}
function findProviderApiKey(provider, homeDir) {
  if (provider.apiKey) return provider.apiKey;
  if (getProviderKind(provider.kind).apiKeySource !== "omlx-settings") return void 0;
  const settingsPath = getOmlxSettingsPath(homeDir);
  const apiKey = parseJsonFile(readFileSync(settingsPath, "utf8"), settingsPath)?.auth?.api_key;
  if (!apiKey) throw new ProviderError("noOmlxApiKey", { path: settingsPath });
  return apiKey;
}
export {
  addModelRoute,
  addProvider,
  assertNewProviderKeyIsTyped,
  assertStoredKeyStaysAtAddress,
  createDefaultProviderRoutes,
  findLocalTarget,
  findProvider,
  findProviderApiKey,
  getOmlxSettingsPath,
  getProvider,
  getProviderForModel,
  getProviderKind,
  hasPhotoConsent,
  isClaudeHaikuModel,
  isClaudeModel,
  listModelsRoutedTo,
  listRoutedProviders,
  parseProviderBaseUrl,
  parseProviderRoutes,
  providerKinds,
  providerRoutesFileName,
  removeModelRoute,
  removeProvider,
  serialiseImageSettings,
  serialiseProviderRoutes,
  setDefaultProvider,
  setHaikuRoute,
  updateProvider
};
