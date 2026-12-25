import { createDialog, createField } from "orca-plugin-ui";
import type { MessageKey, Translate } from "../runtime/i18n/translator.mjs";
import type { ModelTask } from "../runtime/model-tasks.mjs";
import { getModelName } from "../model-names.mjs";
import { createSelect } from "./form-controls.ts";
import { getErrorMessage } from "./format.ts";
import { createElement, createNote } from "./panel-elements.ts";
import type { PanelStore } from "./panel-store.ts";
import type { Provider } from "./protocol.ts";

const choices: { value: string; text: MessageKey; tasks?: ModelTask[] }[] = [
	{ value: "", text: "modelTasks.notSet" },
	{ value: "chat", text: "modelTasks.chat", tasks: ["chat"] },
	{ value: "textToImage", text: "modelTasks.textToImage", tasks: ["textToImage"] },
	{ value: "imageToImage", text: "modelTasks.imageToImage", tasks: ["imageToImage"] },
	{ value: "textToImage,imageToImage", text: "modelTasks.bothImages", tasks: ["textToImage", "imageToImage"] },
	{ value: "textToSpeech", text: "modelTasks.textToSpeech", tasks: ["textToSpeech"] },
	{ value: "speechToText", text: "modelTasks.speechToText", tasks: ["speechToText"] },
	{ value: "embedding", text: "modelTasks.embedding", tasks: ["embedding"] },
];

/** Opens the list of models their provider says nothing about, each with what the owner says it does. Every change is saved at once. */
export function openModelTasksDialog(translate: Translate, store: PanelStore, provider: Provider, onClose: () => void): void {
	const { config, catalogs } = store.getState();
	if (!config) return;
	const models = catalogs?.find(({ providerId }) => providerId === provider.id)?.models.filter(({ canOwnerSetTasks }) => canOwnerSetTasks) ?? [];
	const status = createElement("ds-dialog__status");
	status.setAttribute("aria-live", "polite");

	function createModelField(model: string): HTMLElement {
		const findTasks = () => store.getState().config?.chosenModelTasks.find((chosen) => chosen.providerId === provider.id && chosen.model === model)?.tasks;
		const getSavedValue = () => choices.find(({ tasks }) => tasks?.length === findTasks()?.length && tasks?.every((task) => findTasks()?.includes(task)))?.value ?? "";
		const select = createSelect({
			value: getSavedValue(),
			options: choices.map(({ value, text }) => ({ value, label: translate(text) })),
			onChange: (value) => void save(value),
		});
		async function save(value: string) {
			status.replaceChildren();
			try {
				await store.setModelTasks(provider.id, model, choices.find((choice) => choice.value === value)?.tasks);
			} catch (error) {
				select.value = getSavedValue();
				status.replaceChildren(createNote(translate("modelTasks.saveFailed", { error: getErrorMessage(error) }), "danger"));
			}
		}
		const field = createField({ label: getModelName(config!.modelNames, provider.id, model), control: select });
		field.title = model;
		return field;
	}

	const dialog = createDialog({
		title: translate("modelTasks.title"),
		description: translate("modelTasks.description", { provider: provider.name }),
		content: [...models.map(({ id }) => createModelField(id)), status],
		primary: { label: translate("common.done"), onClick: () => dialog.close() },
		secondary: { label: translate("common.close") },
		onClose,
	});
	dialog.secondaryButton.remove();
	dialog.open();
}
