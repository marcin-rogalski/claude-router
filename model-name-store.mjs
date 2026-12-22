import { toModelNames } from "./model-names.mjs";

const modelNamesKey = "modelNames";

export async function getModelNames(orca) {
	return toModelNames(await orca.storage.get(modelNamesKey));
}

export async function saveModelNames(orca, modelNames) {
	await orca.storage.set(modelNamesKey, modelNames);
}
