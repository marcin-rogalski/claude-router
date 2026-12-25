import { dirname, join } from "node:path";
import { readAudioFile } from "./audio-files.mjs";
import { assertProviderWasInTime, fetchModelCatalog } from "./image-models.mjs";
import { recordMediaDetails } from "./media-details.mjs";
import { MediaError } from "./media-error.mjs";
import { canModelMake, getMediaKind, getMediaLibrary, mediaKinds } from "./media-kinds.mjs";
import { makersByKind } from "./media-makers.mjs";
import { isLoopbackBaseUrl } from "./provider-address.mjs";
import { postToProvider } from "./provider-request.mjs";
import { prepareChosenPath, prepareDefaultPath, saveNewFile } from "./saved-files.mjs";
import { listVoices } from "./voices.mjs";

/** @param {string} homeDir @param {import("./media-kinds.mjs").MediaLibraryId} libraryId */
export const getLibraryDir = (homeDir, libraryId) => join(homeDir, ...getMediaLibrary(libraryId).folderNames);

const describeFailures = (failures) => failures.map(({ provider, reason }) => `${provider.name} (${provider.baseUrl}, ${reason})`).join("; ");

/** The model used when nobody names one: the chosen one, else the only one there is. A chosen one that is not offered now has no substitute. */
function findDefaultModel(models, chosen) {
	if (!chosen) return models.length === 1 ? models[0] : undefined;
	return models.find(({ model, provider }) => model === chosen.model && provider.id === chosen.providerId);
}

/** Whether what a model gets stays on this computer. An Ollama on it can pass a model on to its cloud. */
const isOnThisComputer = ({ provider, isRemote }) => isLoopbackBaseUrl(provider.baseUrl) && !isRemote;

/** What is left for a recording an agent names, because the owner lets none of them leave this computer. */
function keepOnThisComputer({ models, failures }) {
	return { models: models.filter(isOnThisComputer), failures: failures.filter(({ provider }) => isLoopbackBaseUrl(provider.baseUrl)) };
}

function assertRecordingCanStay(kind, catalog, requestedModel) {
	const { models, failures } = keepOnThisComputer(catalog);
	const isWanted = (model) => (requestedModel === undefined ? canModelMake(kind, model) : model.model === requestedModel);
	const leftOutCount = catalog.models.length + catalog.failures.length - models.length - failures.length;
	if (models.some(isWanted) || leftOutCount === 0) return;
	assertProviderWasInTime(failures);
	const names = models.filter((model) => canModelMake(kind, model)).map(({ model }) => model);
	const missing = requestedModel === undefined ? "no model on this Mac can transcribe now" : `${requestedModel} is not a model on this Mac`;
	const downNote = failures.length > 0 ? `. Not answering: ${describeFailures(failures)}` : "";
	throw new Error(`agents cannot send recordings off this Mac, and ${missing}, so the file was not read. Models on this Mac that can: ${names.join(", ") || "none"}${downNote}`);
}

/** The model the owner chose for a kind. For a recording of an agent, one that is not on this computer counts as no choice. */
function findChosenModel(kind, routes, { models }, { isForAgentRecording }) {
	const chosen = routes.studioSettings.defaultModels[kind.id];
	if (!chosen || !isForAgentRecording) return chosen;
	const provider = routes.providers.find(({ id }) => id === chosen.providerId);
	const isRemote = models.some((model) => model.isRemote && model.model === chosen.model && model.provider.id === chosen.providerId);
	return provider && !isOnThisComputer({ provider, isRemote }) ? undefined : chosen;
}

function getModel(kind, { models: allModels, failures }, chosen, { model: requestedModel, providerId }) {
	const models = allModels.filter((model) => canModelMake(kind, model));
	const downNote = failures.length > 0 ? `. Not answering: ${describeFailures(failures)}` : "";
	const advice = `available for ${kind.id}: ${models.map(({ model }) => model).join(", ")}${downNote}`;
	if (requestedModel !== undefined) {
		const isRequested = ({ model, provider }) => model === requestedModel && (providerId === undefined || provider.id === providerId);
		const requested = [findDefaultModel(models, chosen), ...models].find((model) => model && isRequested(model));
		if (requested) return requested;
		if (allModels.some(isRequested)) throw new MediaError("modelCannotDoThis", { model: requestedModel }, `${requestedModel} cannot do this; ${advice}`);
		assertProviderWasInTime(failures, providerId);
		throw new MediaError("mediaModelGone", { model: requestedModel }, `there is no model ${requestedModel}; ${advice}`);
	}
	if (models.length === 0) {
		assertProviderWasInTime(failures);
		if (failures.length > 0) throw new MediaError("noMediaModelAvailable", { failures: describeFailures(failures) }, `no model for ${kind.id} is available${downNote}`);
		throw new MediaError("noMediaModelOffered", {}, `no provider offers a model for ${kind.id}`);
	}
	const model = findDefaultModel(models, chosen);
	if (model) return model;
	if (chosen) assertProviderWasInTime(failures, chosen.providerId);
	if (chosen) throw new MediaError("mediaModelGone", { model: chosen.model }, `the default model ${chosen.model} is not available: pass model; ${advice}`);
	throw new MediaError("noDefaultMediaModel", {}, `there are several models and no default: pass model; ${advice}`);
}

const kindInputNames = ["text", "voice", "audioFile"];

/** Checks what needs no provider, so a wrong input is refused before any wait. */
export function assertMediaInputIsValid(kindId, input) {
	if (input.model !== undefined && typeof input.model !== "string") throw new Error("model must be a text");
	if (input.outputPath !== undefined && typeof input.outputPath !== "string") throw new Error("output_path must be a text");
	makersByKind[getMediaKind(kindId).id].assertInputIsValid(input);
}

/**
 * Chooses the model and reads the recording at `audioPath`. A recording the owner did not pick themselves is read only
 * for a model on this computer: see `isOwnerRequest`.
 */
export async function prepareMedia(kindId, input, { routes, findApiKey, fetch, isOwnerRequest = false, signal }) {
	assertMediaInputIsValid(kindId, input);
	if (routes.providers.length === 0) throw new MediaError("noProvider", {}, "no provider is configured: add one in the Claude Router panel");
	const kind = getMediaKind(kindId);
	const isForAgentRecording = kind.fields.includes("audioFile") && !isOwnerRequest;
	const catalog = await fetchModelCatalog(routes, { findApiKey, fetch, signal, findsHelpers: kind.task === "chat" });
	if (isForAgentRecording) assertRecordingCanStay(kind, catalog, input.model);
	const chosen = findChosenModel(kind, routes, catalog, { isForAgentRecording });
	const { model, provider } = getModel(kind, isForAgentRecording ? keepOnThisComputer(catalog) : catalog, chosen, input);
	const audioFile = input.audioPath === undefined ? input.audioFile : await readAudioFile(input.audioPath, { signal });
	return { model, provider, kindInput: Object.fromEntries(kindInputNames.map((name) => [name, { ...input, audioFile }[name]])) };
}

/** Makes one file of a kind and saves it as a new file. An `audioFile` is `{ path, bytes }`. */
export async function makeMedia(kindId, input, options) {
	const { homeDir, findApiKey, signal, getNowMs = Date.now } = options;
	const { model, provider, kindInput } = await prepareMedia(kindId, input, options);
	const kind = getMediaKind(kindId);
	const maker = makersByKind[kind.id];
	const { outputPath } = input;
	const request = maker.createRequest(kindInput, { model, provider });
	const libraryDir = getLibraryDir(homeDir, kind.libraryId);
	const title = maker.getTitle(kindInput);
	const chosenPath = await (outputPath === undefined
		? prepareDefaultPath({ folder: libraryDir, text: title, fallbackName: kind.id, extension: kind.extension, at: new Date(getNowMs()), signal })
		: prepareChosenPath(outputPath, [kind.extension], { signal }));
	const answer = await postToProvider(provider, { ...request, apiKey: findApiKey(provider), signal, getNowMs });
	const { bytes, text, soundSeconds, note } = maker.readResult(answer.bytes, { provider });
	const path = await saveNewFile(chosenPath, bytes, { signal, isOutside: outputPath !== undefined });
	const { seconds } = answer;
	if (dirname(path) === libraryDir) {
		await recordMediaDetails(path, { kindId: kind.id, text: text ?? title, providerId: provider.id, model, seconds, voice: input.voice, soundSeconds, sourcePath: kindInput.audioFile?.path });
	}
	return { path, text, model, provider: provider.name, voice: input.voice, soundSeconds, seconds, note };
}

/** Lists the models an agent can use for every kind, with what it needs to choose one. */
export async function listMediaModels({ routes, findApiKey, fetch, signal }) {
	const catalog = await fetchModelCatalog(routes, { findApiKey, fetch, signal, findsHelpers: true });
	const describeModel = async (kind, { model, provider, isRemote }, isDefault) => ({
		model,
		provider: provider.name,
		isDefault,
		isOnThisComputer: isOnThisComputer({ provider, isRemote }),
		...(kind.fields.includes("voice") && { voices: await listVoices(provider, { model, apiKey: findApiKey(provider), fetch, signal }) }),
	});
	const describeKind = async (kind) => {
		const isForAgentRecording = kind.fields.includes("audioFile");
		const { models: usableModels } = isForAgentRecording ? keepOnThisComputer(catalog) : catalog;
		const models = usableModels.filter((model) => canModelMake(kind, model));
		const defaultModel = findDefaultModel(models, findChosenModel(kind, routes, catalog, { isForAgentRecording }));
		return [kind.id, await Promise.all(models.map((model) => describeModel(kind, model, model === defaultModel)))];
	};
	return { ...Object.fromEntries(await Promise.all(mediaKinds.map(describeKind))), notAnswering: catalog.failures.map(({ provider, reason }) => ({ provider: provider.name, reason })) };
}
