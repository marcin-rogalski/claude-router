import { MediaError } from "./media-error.mjs";
import { assertDrawingIsAffordable, createTooComplexError } from "./svg-cost.mjs";
import { areDeclarationsSafe, isCssAttributeSafe, isCssLocal, isStyleSheetSafe, listLocalUrls, removeCssComments } from "./svg-css.mjs";

const maxSvgKilobytes = 512;
const maxDepth = 64;
const maxNoiseLayers = 8;
const maxNamedRemovals = 5;

const drawingNames = ["path", "rect", "circle", "ellipse", "line", "polyline", "polygon", "text", "use"];
const gradientNames = ["linearGradient", "radialGradient"];
const cssAttributeNames = new Set([
	...["fill", "stroke", "color", "stop-color", "flood-color", "lighting-color", "opacity", "stroke-dasharray"],
	...["filter", "mask", "clip-path", "marker", "marker-start", "marker-mid", "marker-end"],
]);
const allowedNames = new Set([
	...drawingNames,
	...gradientNames,
	...["svg", "g", "defs", "symbol", "title", "desc", "tspan", "textPath", "stop", "clipPath", "mask", "pattern", "marker", "style", "filter"],
	...["feBlend", "feColorMatrix", "feComponentTransfer", "feFuncR", "feFuncG", "feFuncB", "feFuncA", "feComposite", "feDiffuseLighting", "feDisplacementMap"],
	...["feDistantLight", "feDropShadow", "feFlood", "feGaussianBlur", "feMerge", "feMergeNode", "feMorphology", "feOffset", "fePointLight", "feSpecularLighting", "feSpotLight", "feTile", "feTurbulence"],
]);

const tagPattern = /<([A-Za-z_][\w:.-]*)((?:\s+[A-Za-z_:][\w:.-]*\s*=\s*(?:"[^"<]*"|'[^'<]*'))*)\s*(\/?)>/y;
const endTagPattern = /<\/([A-Za-z_][\w:.-]*)\s*>/y;
const attributePattern = /([A-Za-z_:][\w:.-]*)\s*=\s*(?:"([^"<]*)"|'([^'<]*)')/g;
const localReferencePattern = /^#[\w:.-]+$/;
const entityPattern = /&(?:#x([0-9a-f]{1,6})|#(\d{1,7})|(amp|lt|gt|quot|apos));/gi;
const forbiddenCharacterPattern = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]|[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g;
const charactersByEntity = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };

const createDamagedError = (reason) => new MediaError("vectorDamaged", {}, `the model wrote a drawing that is not valid SVG (${reason}), so nothing was saved`);

function decodeText(text) {
	const decoded = text.replace(entityPattern, (entity, hexCode, code, name) => {
		if (name) return charactersByEntity[name.toLowerCase()];
		const codePoint = hexCode ? Number.parseInt(hexCode, 16) : Number(code);
		return codePoint <= 0x10ffff ? String.fromCodePoint(codePoint) : "";
	});
	return decoded.replace(forbiddenCharacterPattern, "");
}

const encodeText = (text) => text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
const encodeAttribute = (text) => encodeText(text).replaceAll('"', "&quot;").replace(/[\t\n\r]/g, " ");

function parseAttributes(text) {
	const attributes = new Map();
	for (const [, name, doubleQuoted, singleQuoted] of text.matchAll(attributePattern)) if (!attributes.has(name)) attributes.set(name, decodeText(doubleQuoted ?? singleQuoted));
	return attributes;
}

function isAttributeSafe(name, value) {
	if (/^on/.test(name) || name === "src" || (name.includes(":") && name !== "xml:space")) return false;
	if (name === "numoctaves") return Number(value) <= maxNoiseLayers;
	if (name === "style") return areDeclarationsSafe(value);
	return cssAttributeNames.has(name) ? isCssAttributeSafe(name, value) : isCssLocal(value);
}

/**
 * Keeps only attributes that neither run nor load anything. A link may lead only to a part of the same drawing. Names
 * are compared without letter case, because HTML reads them so when the file is pasted into a page.
 */
function listSafeAttributes(attributes, recordRemoval) {
	const safe = new Map();
	for (const [name, value] of attributes) {
		const comparedName = name.toLowerCase();
		if (comparedName === "xmlns" || comparedName.startsWith("xmlns:")) continue;
		if (comparedName === "href" || comparedName === "xlink:href") {
			if (!localReferencePattern.test(value.trim())) recordRemoval(name);
			else if (name === "href" || !safe.has("href")) safe.set("href", value.trim());
			continue;
		}
		const keptValue = comparedName === "style" ? removeCssComments(value) : value;
		if (isAttributeSafe(comparedName, keptValue)) safe.set(name, keptValue);
		else recordRemoval(name);
	}
	return safe;
}

/** Reads the text into a tree that holds only allowed elements, so whatever is written from it later is known to be safe. */
function parseTree(text, recordRemoval) {
	const root = { name: "", children: [] };
	const openElements = [root];
	let removedDepth = 0;
	const getParent = () => openElements.at(-1);
	const addText = (content) => {
		if (removedDepth === 0 && content !== "") getParent().children.push(content);
	};
	const skipTo = (position, end, reason) => {
		const endPosition = text.indexOf(end, position);
		if (endPosition === -1) throw createDamagedError(reason);
		return endPosition + end.length;
	};
	for (let position = 0; position < text.length; ) {
		if (text[position] !== "<") {
			const nextPosition = text.indexOf("<", position);
			const endPosition = nextPosition === -1 ? text.length : nextPosition;
			addText(decodeText(text.slice(position, endPosition)));
			position = endPosition;
			continue;
		}
		if (text.startsWith("<!--", position)) {
			position = skipTo(position + 4, "-->", "a comment has no end");
			continue;
		}
		if (text.startsWith("<![CDATA[", position)) {
			const endPosition = skipTo(position, "]]>", "a CDATA section has no end");
			addText(text.slice(position + 9, endPosition - 3).replace(forbiddenCharacterPattern, ""));
			position = endPosition;
			continue;
		}
		if (text.startsWith("<!", position) || text.startsWith("<?", position)) throw createDamagedError("it has a declaration inside");
		const pattern = text.startsWith("</", position) ? endTagPattern : tagPattern;
		pattern.lastIndex = position;
		const match = pattern.exec(text);
		if (!match) throw createDamagedError("a tag is broken");
		position = pattern.lastIndex;
		const name = match[1];
		if (pattern === endTagPattern) {
			const element = openElements.pop();
			if (element === root || element.name !== name) throw createDamagedError(`</${name.slice(0, 30)}> closes nothing`);
			if (element.isRemoved) removedDepth -= 1;
			continue;
		}
		const isRemoved = !allowedNames.has(name) || (getParent() === root && name !== "svg");
		if (isRemoved && removedDepth === 0) recordRemoval(name);
		const isKept = !isRemoved && removedDepth === 0;
		const element = { name, isRemoved, attributes: isKept ? listSafeAttributes(parseAttributes(match[2]), recordRemoval) : new Map(), children: [] };
		if (isKept) getParent().children.push(element);
		if (match[3] === "/") continue;
		openElements.push(element);
		if (isRemoved) removedDepth += 1;
		if (openElements.length > maxDepth) throw createTooComplexError();
	}
	if (openElements.length !== 1) throw createDamagedError("it breaks off");
	const drawing = root.children.find((child) => child.name === "svg");
	if (!drawing) throw createDamagedError("there is no drawing");
	return drawing;
}

const listElements = (element) => [element, ...element.children.filter((child) => typeof child !== "string").flatMap(listElements)];

/** Returns the style sheets that stay. One may refer only to gradients: which elements it reaches is not followed. */
function removeUnsafeStyles(drawing, elementsById, recordRemoval) {
	const keptStyles = [];
	const isGradient = (id) => !elementsById.has(id) || gradientNames.includes(elementsById.get(id).name);
	for (const element of listElements(drawing)) {
		element.children = element.children.filter((child) => {
			if (child.name !== "style") return true;
			const css = removeCssComments(child.children.filter((content) => typeof content === "string").join(""));
			child.children = [css];
			const isSafe = isStyleSheetSafe(css) && listLocalUrls(css).every(isGradient);
			if (isSafe) keptStyles.push(css);
			else recordRemoval("style");
			return isSafe;
		});
	}
	return keptStyles.join("\n");
}

function writeElement({ name, attributes, children }) {
	const attributeText = [...attributes].map(([attributeName, value]) => ` ${attributeName}="${encodeAttribute(value)}"`).join("");
	if (children.length === 0) return `<${name}${attributeText}/>`;
	return `<${name}${attributeText}>${children.map((child) => (typeof child === "string" ? encodeText(child) : writeElement(child))).join("")}</${name}>`;
}

function describeRemovals(names) {
	const shownNames = [...names].map((name) => name.slice(0, 30)).slice(0, maxNamedRemovals);
	return shownNames.length === 0 ? undefined : `Removed from the drawing, because it could run code or load files, or is not part of a still picture: ${shownNames.join(", ")}.`;
}

/**
 * Writes a drawing anew from what is known to be safe in it: no script, no event handler, no reference outside the
 * file. The text comes from a model, so it counts as hostile. Throws a `MediaError` when no safe drawing is left.
 * @param {string} text The text from `<svg` to `</svg>`.
 * @returns {{ svg: string, note?: string }}
 */
export function cleanSvg(text) {
	const createTooLargeError = () => new MediaError("vectorTooLarge", { maxKilobytes: maxSvgKilobytes }, `the drawing is over ${maxSvgKilobytes} KB, so nothing was saved`);
	if (Buffer.byteLength(text) > maxSvgKilobytes * 1024) throw createTooLargeError();
	const removedNames = new Set();
	const recordRemoval = (name) => removedNames.add(name);
	const drawing = parseTree(text, recordRemoval);
	const elementsById = new Map();
	for (const element of listElements(drawing)) {
		const id = element.attributes.get("id");
		if (id !== undefined && !elementsById.has(id)) elementsById.set(id, element);
	}
	const styleText = removeUnsafeStyles(drawing, elementsById, recordRemoval);
	if (!listElements(drawing).some(({ name }) => drawingNames.includes(name))) throw createDamagedError("nothing is drawn in it");
	assertDrawingIsAffordable(drawing, { elementsById, styleText });
	drawing.attributes = new Map([["xmlns", "http://www.w3.org/2000/svg"], ...drawing.attributes]);
	const svg = `${writeElement(drawing)}\n`;
	if (Buffer.byteLength(svg) > maxSvgKilobytes * 1024) throw createTooLargeError();
	return { svg, note: describeRemovals(removedNames) };
}
