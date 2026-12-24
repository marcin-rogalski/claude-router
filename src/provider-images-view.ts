import { createBadge, createField, createInput } from "orca-plugin-ui";
import type { Translate } from "../runtime/i18n/translator.mjs";
import { getModelName } from "../model-names.mjs";
import { createSelect } from "./form-controls.ts";
import { findImageModelChoice } from "./image-model-choice.ts";
import { createImageSizeSelect } from "./image-size-select.ts";
import { createNote, setFocusKey } from "./panel-elements.ts";
import { getProviderImagesRowKey, type PanelState } from "./panel-store.ts";
import type { ImageDefaults, ProviderCatalog, RouterConfig } from "./protocol.ts";

type ReachableCatalog = Extract<ProviderCatalog, { isReachable: true }>;
export type SetImageDefaults = (providerId: string, imageDefaults: ImageDefaults) => void;

function createCapabilityBadges({ capabilities }: ReachableCatalog, translate: Translate): HTMLElement {
	const badges = document.createElement("div");
	badges.className = "router-provider-details__badges";
	if (capabilities.canChat) badges.append(createBadge({ text: translate("providers.canChat") }));
	if (capabilities.canGenerateImages) badges.append(createBadge({ text: translate("providers.canGenerateImages") }));
	return badges;
}

function findDefaultHere(config: RouterConfig, state: PanelState, providerId: string): string | undefined {
	const choice = findImageModelChoice(config, state.catalogs);
	const hasDefault = choice.status === "ready" || choice.status === "defaultGone";
	return hasDefault && choice.providerId === providerId ? choice.model : undefined;
}

function createModelSelect(catalog: ReachableCatalog, config: RouterConfig, defaultModel: string | undefined, setDefaults: SetImageDefaults, translate: Translate): HTMLSelectElement {
	const { providerId, imageModels } = catalog;
	const nameOf = (model: string) => getModelName(config.modelNames, providerId, model);
	const options = imageModels.map(({ id }) => ({ value: id, label: nameOf(id) }));
	if (defaultModel === undefined) options.unshift({ value: "", label: translate("providers.imageModelNone") });
	else if (!imageModels.some(({ id }) => id === defaultModel)) options.unshift({ value: defaultModel, label: translate("providers.imageModelGone", { model: nameOf(defaultModel) }) });
	// Size and steps were chosen for the previous model, so a new one starts without them.
	const select = createSelect({ value: defaultModel ?? "", options, onChange: (model) => model && setDefaults(providerId, { providerId, model }) });
	if (defaultModel !== undefined) select.title = defaultModel;
	return select;
}

function createStepsInput(steps: number | undefined, onChange: (steps: number | undefined) => void, translate: Translate): HTMLInputElement {
	const input = createInput({ value: steps === undefined ? "" : String(steps), placeholder: translate("providers.imageStepsAuto") });
	input.defaultValue = input.value;
	input.inputMode = "numeric";
	input.addEventListener("change", () => {
		const text = input.value.trim();
		// What is not a number goes to the worker as typed, and its refusal quotes it.
		onChange(text === "" ? undefined : /^\d+$/.test(text) ? Number(text) : (text as unknown as number));
	});
	return input;
}

/** What one provider can do, and its image settings when it has image models. */
export function createProviderDetails(catalog: ReachableCatalog, state: PanelState, setDefaults: SetImageDefaults, translate: Translate): HTMLElement {
	const { config } = state;
	const { providerId } = catalog;
	const details = document.createElement("div");
	details.className = "router-provider-details";
	const { canChat, canGenerateImages } = catalog.capabilities;
	if (canChat || canGenerateImages) details.append(createCapabilityBadges(catalog, translate));
	if (!canGenerateImages || !config) {
		details.append(createNote(translate("providers.noImages")));
		return details;
	}

	const rowKey = getProviderImagesRowKey(providerId);
	const defaultModel = findDefaultHere(config, state, providerId);
	const modelSelect = setFocusKey(createModelSelect(catalog, config, defaultModel, setDefaults, translate), rowKey, "model");
	details.append(createField({ label: translate("providers.imageModel"), control: modelSelect }));
	if (defaultModel !== undefined) {
		const { size, steps } = config.imageDefaults ?? {};
		const saved = { providerId, model: defaultModel, size, steps };
		const sizeSelect = setFocusKey(createImageSizeSelect(size, translate, (newSize) => setDefaults(providerId, { ...saved, size: newSize })), rowKey, "size");
		const stepsInput = setFocusKey(createStepsInput(steps, (newSteps) => setDefaults(providerId, { ...saved, steps: newSteps }), translate), rowKey, "steps");
		const pair = document.createElement("div");
		pair.className = "router-field-pair";
		pair.append(createField({ label: translate("providers.imageSize"), control: sizeSelect }), createField({ label: translate("providers.imageSteps"), control: stepsInput }));
		details.append(pair);
	}
	details.append(createNote(translate("providers.imageDefaultsHint")));
	const error = state.rowErrors[rowKey];
	if (error !== undefined) details.append(createNote(error, "danger"));
	return details;
}
