/** What a model can do. Everything outside the readers of `reported-models.mjs` goes by these and never by a provider's own fields. */
export const modelTasks = ["chat", "textToImage", "imageToImage", "textToSpeech", "speechToText", "embedding"];

/** The only task of a model whose provider reports a name and nothing else. */
export const unknownTask = "unknown";

/**
 * `tasks` is empty when the provider says the model does none of the known tasks, or that it will not run it.
 * @typedef {"chat" | "textToImage" | "imageToImage" | "textToSpeech" | "speechToText" | "embedding" | "unknown"} ModelTask
 * @typedef {{ providerId: string, model: string, tasks: ModelTask[] }} ChosenModelTasks
 */

/** @param {{ tasks: ModelTask[] }} model @param {ModelTask} task */
export const hasTask = ({ tasks }, task) => tasks.includes(task);

/** A model nobody describes counts as a chat model, because many servers report only names. @param {{ tasks: ModelTask[] }} model */
export const canChat = (model) => hasTask(model, "chat") || hasTask(model, unknownTask);

/** @param {{ tasks: ModelTask[] }} model */
export const canMakeOrEditImages = (model) => hasTask(model, "textToImage") || hasTask(model, "imageToImage");

/** The owner's choice describes a model only while its provider does not. */
export function withChosenTasks(model, { providerId, chosenModelTasks }) {
	if (!hasTask(model, unknownTask)) return model;
	const chosen = chosenModelTasks.find((candidate) => candidate.providerId === providerId && candidate.model === model.id);
	return { ...model, tasks: chosen?.tasks ?? model.tasks, canOwnerSetTasks: true };
}
