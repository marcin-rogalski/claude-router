import type { ModelRef } from "./protocol.ts";

/** Writes a model as the value of an option in a list. */
export const createModelValue = ({ providerId, model }: ModelRef) => JSON.stringify([providerId, model]);

export const isSameModel = (left: Partial<ModelRef> | undefined, right: Partial<ModelRef> | undefined) => left?.providerId === right?.providerId && left?.model === right?.model;

export function parseModelValue(value: string): ModelRef {
	const [providerId, model] = JSON.parse(value) as [string, string];
	return { providerId, model };
}
