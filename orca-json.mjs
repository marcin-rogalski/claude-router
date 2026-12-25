const isPlainObject = (value) => Object.prototype.toString.call(value) === "[object Object]";

function findNonJsonPath(value, path) {
	if (value === null || typeof value === "string" || typeof value === "boolean" || Number.isFinite(value)) return undefined;
	if (!Array.isArray(value) && !isPlainObject(value)) return path;
	for (const [key, child] of Object.entries(value)) {
		const childPath = findNonJsonPath(child, `${path}.${key}`);
		if (childPath) return childPath;
	}
	return undefined;
}

/** Refuses what Orca refuses between a panel and its worker, a key whose value is undefined included. Nothing at all is sent as null. */
export function assertMessageIsJson(message, label) {
	const path = findNonJsonPath(message ?? null, label);
	if (path) throw new Error(`${path}: Invalid input`);
}
