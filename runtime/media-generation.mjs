import { dirname, join } from "node:path";
import { assertAgentsCanSendFiles, canAgentsSendFiles } from "./file-consent.mjs";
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

function getModel(kind, { models: allModels, failures }, routes, { model: requestedModel, providerId }) {
	if (routes.providers.length === 0) throw new MediaError("noProvider", {}, "no provider is configured: add one in the Claude Router panel");
	const models = allModels.filter((model) => canModelMake(kind, model));
	const downNote = failures.length > 0 ? `. Not answering: ${describeFailures(failures)}` : "";
	const advice = `available for ${kind.id}: ${models.map(({ model }) => model).join(", ")}${downNote}`;
	if (requestedModel !== undefined) {
		const isRequested = ({ model, provider }) => model === requestedModel && (providerId === undefined || provider.id === providerId);
		const requested = [findDefaultModel(models, routes.studioSettings.defaultModels[kind.id]), ...models].find((model) => model && isRequested(model));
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
	const chosen = routes.studioSettings.defaultModels[kind.id];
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
 * Makes one file of a kind and saves it as a new file. An `audioFile` is `{ path, bytes }`. One the owner did not
 * pick themselves needs consent before it leaves this computer: see `isOwnerRequest`.
 */
export async function makeMedia(kindId, input, { routes, homeDir, findApiKey, fetch, isOwnerRequest = false, signal, getNowMs = Date.now }) {
	assertMediaInputIsValid(kindId, input);
	const kind = getMediaKind(kindId);
	const maker = makersByKind[kind.id];
	const catalog = await fetchModelCatalog(routes, { findApiKey, fetch, signal, findsHelpers: kind.task === "chat" });
	const { model, provider } = getModel(kind, catalog, routes, input);
	const { audioFile, outputPath } = input;
	if (audioFile && !isOwnerRequest) assertAgentsCanSendFiles(provider);
	const kindInput = Object.fromEntries(kindInputNames.map((name) => [name, input[name]]));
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
		await recordMediaDetails(path, { kindId: kind.id, text: text ?? title, providerId: provider.id, model, seconds, voice: input.voice, soundSeconds, sourcePath: audioFile?.path });
	}
	return { path, text, model, provider: provider.name, voice: input.voice, soundSeconds, seconds, note };
}

/** Lists the models for every kind, with what an agent needs to choose one. */
export async function listMediaModels({ routes, findApiKey, fetch, signal }) {
	const catalog = await fetchModelCatalog(routes, { findApiKey, fetch, signal, findsHelpers: true });
	const describeModel = async (kind, { model, provider }, isDefault) => ({
		model,
		provider: provider.name,
		isDefault,
		isOnThisComputer: isLoopbackBaseUrl(provider.baseUrl),
		...(kind.fields.includes("audioFile") && { canAgentsSendFiles: canAgentsSendFiles(provider) }),
		...(kind.fields.includes("voice") && { voices: await listVoices(provider, { model, apiKey: findApiKey(provider), fetch, signal }) }),
	});
	const describeKind = async (kind) => {
		const models = catalog.models.filter((model) => canModelMake(kind, model));
		const defaultModel = findDefaultModel(models, routes.studioSettings.defaultModels[kind.id]);
		return [kind.id, await Promise.all(models.map((model) => describeModel(kind, model, model === defaultModel)))];
	};
	return { ...Object.fromEntries(await Promise.all(mediaKinds.map(describeKind))), notAnswering: catalog.failures.map(({ provider, reason }) => ({ provider: provider.name, reason })) };
}
