/** Orca refuses a message between the panel and the worker that has a key without a value. */
export function omitUndefinedKeys(value) {
	if (Array.isArray(value)) return value.map(omitUndefinedKeys);
	if (Object.prototype.toString.call(value) !== "[object Object]") return value;
	return Object.fromEntries(Object.entries(value).flatMap(([key, child]) => (child === undefined ? [] : [[key, omitUndefinedKeys(child)]])));
}
