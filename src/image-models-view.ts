import type { Translator } from "../runtime/i18n/translator.mjs";
import { createBadge, createHint, createIconButton, createList, createListRow, createStatusIcon } from "orca-plugin-ui";
import { canMakeOrEditImages, hasTask } from "../runtime/model-tasks.mjs";
import { getModelName } from "../model-names.mjs";
import { formatModelCount } from "./format.ts";
import { isSameImageModel } from "./image-model-choice.ts";
import { createElement, createNote, setFocusKey } from "./panel-elements.ts";
import { getImageModelRowKey, type PanelState } from "./panel-store.ts";
import type { ImageModelRef, NewPinnedImageModel, RouterConfig } from "./protocol.ts";
import { createRememberedSection, type SectionMemory } from "./section-memory.ts";

export const imageModelsSectionId = "image-models";

export type ImageModelsViewActions = {
	pinImageModel(imageModel: NewPinnedImageModel): void;
	unpinImageModel(imageModel: ImageModelRef): void;
	setDefaultImageModel(imageModel: ImageModelRef): void;
	openImageModelDialog(rowKey: string, imageModel: ImageModelRef): void;
};

type PinnedImageModel = RouterConfig["imageSettings"]["pinnedModels"][number];

/** The image models of every provider: the pinned ones first, which the Images tab offers, then the others. */
export function createImageModelsSection(state: PanelState, config: RouterConfig, actions: ImageModelsViewActions, sections: SectionMemory, { translate }: Translator): HTMLElement {
	const { catalogs } = state;
	const { pinnedModels, defaultModel } = config.imageSettings;
	const offeredModels = (catalogs ?? []).flatMap((catalog) => catalog.models.filter(canMakeOrEditImages).map((model) => ({ providerId: catalog.providerId, model: model.id, canEdit: hasTask(model, "imageToImage"), canGenerate: hasTask(model, "textToImage") })));

	function describeProblem(imageModel: ImageModelRef, providerName: string): string | undefined {
		const catalog = catalogs?.find(({ providerId }) => providerId === imageModel.providerId);
		if (!catalog || offeredModels.some((offered) => isSameImageModel(offered, imageModel))) return undefined;
		return catalog.isReachable ? translate("models.providerLostModel", { provider: providerName }) : translate("models.providerUnreachable", { error: catalog.error, provider: providerName });
	}

	function createRow(imageModel: ImageModelRef, pinned: PinnedImageModel | undefined): HTMLElement {
		const { providerId, model } = imageModel;
		const rowKey = getImageModelRowKey(imageModel);
		const isDisabled = state.busyRowKeys.includes(rowKey);
		const isDefault = isSameImageModel(imageModel, defaultModel);
		const name = getModelName(config.modelNames, providerId, model);
		const providerName = config.providers.find((provider) => provider.id === providerId)?.name ?? providerId;
		const offered = offeredModels.find((candidate) => isSameImageModel(candidate, imageModel));
		const isEditOnly = offered ? !offered.canGenerate : pinned?.isEditOnly === true;
		const starReason = isDefault ? "imageModels.alreadyDefault" : isEditOnly ? "imageModels.onlyEdits" : undefined;
		const problem = pinned && describeProblem(imageModel, providerName);
		const editLabel = translate(pinned ? "imageModels.edit" : "models.rename");
		const rowActions = [
			...(pinned
				? [
						setFocusKey(
							createIconButton({
								label: translate("imageModels.makeDefault"),
								icon: "star",
								isDisabled,
								unavailableReason: starReason && translate(starReason),
								onClick: () => actions.setDefaultImageModel(imageModel),
							}),
							rowKey,
							"default",
						),
					]
				: []),
			setFocusKey(
				pinned
					? createIconButton({ label: translate("models.unpin"), icon: "pin-off", isDisabled, onClick: () => actions.unpinImageModel(imageModel) })
					: createIconButton({ label: translate("models.pin"), icon: "pin", isDisabled, onClick: () => actions.pinImageModel({ ...imageModel, isEditOnly }) }),
				rowKey,
				"pin",
			),
			setFocusKey(createIconButton({ label: editLabel, icon: "edit", isDisabled, onClick: () => actions.openImageModelDialog(rowKey, imageModel) }), rowKey, "rename"),
		];
		const abilities = offered?.canEdit ? [translate("imageModels.canEdit")] : [];
		const steps = pinned?.steps === undefined ? [] : [translate("imageModels.steps", { count: pinned.steps })];
		const row = createListRow({
			title: name,
			subtitle: [providerName, ...abilities, ...steps].join(" · "),
			leading: problem ? createStatusIcon({ state: "down", text: problem }) : pinned ? createStatusIcon({ state: "pinned", text: translate("models.pinned") }) : undefined,
			info: isDefault ? [createBadge({ text: translate("imageModels.default") })] : [],
			actions: rowActions,
		});
		row.setAttribute("aria-busy", String(isDisabled));
		if (name !== model) row.querySelector<HTMLElement>(".ds-list-row__text")!.title = model;
		const wrapper = createElement("", row);
		if (state.rowErrors[rowKey] !== undefined) wrapper.append(createNote(state.rowErrors[rowKey], "danger"));
		return wrapper;
	}

	const otherModels = offeredModels.filter((offered) => !pinnedModels.some((pinned) => isSameImageModel(pinned, offered)));
	const rows = [...pinnedModels.map((pinned) => createRow(pinned, pinned)), ...otherModels.map((imageModel) => createRow(imageModel, undefined))];
	const content: HTMLElement[] = rows.length > 0 ? [createList({ rows })] : [createHint({ text: translate(catalogs === null ? "images.loadingModels" : "imageModels.none") })];
	if (rows.length > 0) content.push(createHint({ text: translate(pinnedModels.length === 0 ? "imageModels.nothingPinned" : "imageModels.hint") }));
	return createRememberedSection(sections, {
		sectionId: imageModelsSectionId,
		title: translate("imageModels.section"),
		meta: rows.length === 0 ? undefined : formatModelCount(rows.length, translate),
		content,
	});
}
