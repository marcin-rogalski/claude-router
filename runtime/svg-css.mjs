const localUrlPattern = /url\(\s*(["']?)#([\w:.-]+)\1\s*\)/gi;
const filterFunctionNames = ["blur", "brightness", "contrast", "drop-shadow", "grayscale", "hue-rotate", "invert", "opacity", "saturate", "sepia"];
const filterFunctionPattern = new RegExp(`(?<![\\w-])(?:${filterFunctionNames.join("|")})\\(`, "gi");
// Every other function could load a file, hide a cost or paint a picture of its own.
const knownFunctionNames = new Set([
	...filterFunctionNames,
	...["url", "var", "calc", "rgb", "rgba", "hsl", "hsla", "hwb", "lab", "lch", "oklab", "oklch", "color", "color-mix"],
	...["matrix", "translate", "translatex", "translatey", "rotate", "scale", "scalex", "scaley", "skew", "skewx", "skewy"],
	...["inset", "circle", "ellipse", "polygon", "not", "nth-child", "nth-last-child", "nth-of-type", "nth-last-of-type", "@media", ""],
]);

const hasOnlyKnownFunctions = (css) => [...css.matchAll(/([^\s:;,(){}]*)\(/g)].every(([, name]) => knownFunctionNames.has(name.toLowerCase()));

// These do not pass from an element to its children by themselves, so one filter would otherwise count once and run for each child.
const inheritedLayerPattern = /(?:filter|mask|clip-path|all)[\w-]*\s*:[^;}]*\binherit\b/i;
const movingPattern = /(?:animation|transition)[\w-]*\s*:/i;
const nestedVariablePattern = /--[\w-]+\s*:[^;}]*var\(/i;

export const removeCssComments = (css) => css.replace(/\/\*[\s\S]*?(?:\*\/|$)/g, " ");

export const listLocalUrls = (css) => [...css.matchAll(localUrlPattern)].map((match) => match[2]);

export const countFilterFunctions = (css) => css.match(filterFunctionPattern)?.length ?? 0;

/** CSS can load a file with url(), src(), image() and @import, and an escape can hide each of them. */
export function isCssLocal(css) {
	const withoutLocalUrls = css.replace(localUrlPattern, "");
	return !/\\|(url|src|image|image-set|cross-fade|element|expression)\s*\(|@(import|font-face|charset|namespace)|-moz-binding|behavior\s*:|javascript:/i.test(withoutLocalUrls);
}

/** Whether the declarations of a style attribute load nothing and hide no cost from `svg-cost.mjs`. */
export const areDeclarationsSafe = (css) => isCssLocal(css) && hasOnlyKnownFunctions(css) && !css.includes("--") && !movingPattern.test(css) && !inheritedLayerPattern.test(css);

/** The same for the value of one attribute that is read as CSS, such as `fill`. */
export const isCssAttributeSafe = (name, value) => isCssLocal(value) && hasOnlyKnownFunctions(value) && !inheritedLayerPattern.test(`${name}:${value}`);

/** The same for a whole style sheet. A sibling selector (`~`) can make the browser compare every element with every other. */
export function isStyleSheetSafe(css) {
	const hasOnlyMediaRules = [...css.matchAll(/@([\w-]*)/g)].every(([, name]) => name.toLowerCase() === "media");
	return isCssLocal(css) && hasOnlyKnownFunctions(css) && hasOnlyMediaRules && !css.includes("~") && !movingPattern.test(css) && !inheritedLayerPattern.test(css) && !nestedVariablePattern.test(css);
}

/** @returns {[name: string, value: string][]} */
export function listDeclarations(css) {
	return css.split(";").map((declaration) => {
		const separatorIndex = declaration.indexOf(":");
		return [declaration.slice(0, separatorIndex).trim().toLowerCase(), declaration.slice(separatorIndex + 1)];
	});
}
