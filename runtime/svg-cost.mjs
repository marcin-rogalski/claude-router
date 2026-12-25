import { MediaError } from "./media-error.mjs";
import { countFilterFunctions, listDeclarations, listLocalUrls } from "./svg-css.mjs";

// One unit is about what a plain shape costs, up to 0.05 ms in Chromium, so the dearest drawing let through takes a few seconds.
const maxDrawingCost = 100_000;
const filterStepCost = 50;
const lightingCost = 200;
const layerCost = 10;
const patternCost = 5;
const maxDashCost = 1500;
const dashesPerUnit = 700;
const pathTokensPerUnit = 10;
const charactersPerUnit = 20;
const styleCharactersPerUnit = 1000;
// Far above any real drawing, and far below what overflows the stack of the router or of a browser.
const maxReferenceDepth = 500;
const maxInheritedReferences = 64;

const textNames = new Set(["text", "tspan", "textPath"]);
const paintedNames = new Set(["path", "rect", "circle", "ellipse", "line", "polyline", "polygon", ...textNames]);
const lightingNames = new Set(["feDiffuseLighting", "feSpecularLighting"]);
const filterPartNames = new Set(["feMergeNode", "feFuncR", "feFuncG", "feFuncB", "feFuncA", "feDistantLight", "fePointLight", "feSpotLight"]);
const inheritedKindsByName = { fill: "paint", stroke: "paint", "marker-start": "end", "marker-end": "end", "marker-mid": "point", marker: "point" };
const pathTokenPattern = /[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?|[a-df-z]/gi;
const contextPaintPattern = /context-(?:fill|stroke)/i;
// Then a line is longer on the screen, or in a style, than its own attributes say.
const unknownLengthPattern = /non-scaling-stroke|(?<![\w-])(?:width|height|rx?|ry)\s*:/i;
// A rectangle has the most: four sides and four round corners.
const maxShapePoints = 8;

export const createTooComplexError = () => new MediaError("vectorTooComplex", {}, "the drawing would take too long to show, so nothing was saved");

/** The length after which a dash pattern repeats, `unknown` when it is not in plain numbers, or undefined for a solid line. */
function findDashPeriod(value) {
	const text = value.replace(/!important/i, "").trim().toLowerCase();
	if (text === "" || text === "none" || text === "inherit") return undefined;
	const lengths = text.split(/[\s,]+/).map((length) => Number(length.replace(/px$/, "")));
	const period = lengths.reduce((sum, length) => sum + length, 0);
	return lengths.every((length) => length >= 0) ? period || undefined : "unknown";
}

/** What an element refers to: `inherited` counts again for each shape inside, `own` once. */
function listReferences({ name, attributes }) {
	const inherited = [];
	const own = [];
	let filterFunctionCount = 0;
	const addDeclaration = (property, value) => {
		const kind = inheritedKindsByName[property];
		for (const id of listLocalUrls(value)) (kind ? inherited : own).push(kind ? `${kind} ${id}` : id);
		filterFunctionCount += countFilterFunctions(value);
		const dashPeriod = property === "stroke-dasharray" ? findDashPeriod(value) : undefined;
		if (dashPeriod !== undefined) inherited.push(`dash ${dashPeriod}`);
	};
	for (const [attributeName, value] of attributes) {
		if (attributeName.toLowerCase() === "style") for (const [property, propertyValue] of listDeclarations(value)) addDeclaration(property, propertyValue);
		else addDeclaration(attributeName.toLowerCase(), value);
	}
	const linkedId = attributes.get("href")?.slice(1);
	return { inherited, own: name === "use" ? own : [...own, ...(linkedId ? [linkedId] : [])], usedId: name === "use" ? linkedId : undefined, filterFunctionCount };
}

function measureShape({ name, attributes, children }) {
	if (textNames.has(name)) {
		const characterCount = children.reduce((sum, child) => sum + (typeof child === "string" ? child.length : 0), 0);
		return { points: 0, drawnCost: characterCount / charactersPerUnit, lineLength: Number.POSITIVE_INFINITY };
	}
	const isPath = name === "path";
	const outline = isPath || name.startsWith("poly") ? (attributes.get(isPath ? "d" : "points") ?? "") : undefined;
	const lengths = [...attributes].filter(([attributeName]) => /^(?:[xyr]|[rc][xy]|[xy][12]|width|height)$/.test(attributeName)).map(([, value]) => value);
	const tokens = outline === undefined ? lengths : (outline.match(pathTokenPattern) ?? []);
	const largest = tokens.reduce((most, token) => (/^[a-z]$/i.test(token) ? most : Math.max(most, Math.abs(Number(token)))), 0);
	const points = outline === undefined ? maxShapePoints : tokens.length;
	// A T command mirrors the one before it, so its size is written nowhere.
	const isLengthUnknown = Number.isNaN(largest) || attributes.has("pathLength") || (isPath && /t/i.test(outline));
	return { points, drawnCost: outline === undefined ? 0 : tokens.length / pathTokensPerUnit, lineLength: isLengthUnknown ? Number.POSITIVE_INFINITY : 4 * points * largest };
}

/**
 * Throws when a drawing would take too long to show. A few elements that refer to each other can stand for billions,
 * so this follows every reference the way a browser does, with what a shape inherits from around it.
 * @param {string} styleText All style sheets of the drawing. They reach elements by rules this does not follow, so they count for each one.
 */
export function assertDrawingIsAffordable(drawing, { elementsById, styleText }) {
	const contextsByKey = new Map();
	const outerContexts = new Map();
	const referencesByElement = new Map();
	const shapesByElement = new Map();
	const openElements = new Set();
	let skippedCycleCount = 0;
	let hasContextPaint = contextPaintPattern.test(styleText);
	let areLengthsUnknown = unknownLengthPattern.test(styleText);

	function getContext(references) {
		const sorted = [...new Set(references)].sort();
		if (sorted.length > maxInheritedReferences) throw createTooComplexError();
		const key = sorted.join("\n");
		if (!contextsByKey.has(key)) contextsByKey.set(key, { references: sorted, costs: new Map() });
		return contextsByKey.get(key);
	}

	function getInnerContext(element, outer) {
		const { inherited } = referencesByElement.get(element);
		return inherited.length === 0 ? outer : getContext([...outer.references, ...inherited]);
	}

	function readElements(element, outer) {
		outerContexts.set(element, outer);
		referencesByElement.set(element, listReferences(element));
		if (paintedNames.has(element.name)) shapesByElement.set(element, measureShape(element));
		for (const value of element.attributes.values()) {
			hasContextPaint ||= contextPaintPattern.test(value);
			areLengthsUnknown ||= unknownLengthPattern.test(value);
		}
		const inner = getInnerContext(element, outer);
		for (const child of element.children) if (typeof child !== "string") readElements(child, inner);
	}

	const styleReferences = listDeclarations(styleText.replace(/[{}]/g, ";")).flatMap(([property, value]) => {
		const dashPeriod = property === "stroke-dasharray" ? findDashPeriod(value) : undefined;
		return [...listLocalUrls(value).map((id) => `paint ${id}`), ...(dashPeriod === undefined ? [] : [`dash ${dashPeriod}`])];
	});
	const elementCost = 1 + styleText.length / styleCharactersPerUnit + countFilterFunctions(styleText) * filterStepCost;

	function calculateDashCost({ lineLength }, period) {
		const dashCount = areLengthsUnknown || period === "unknown" ? Number.POSITIVE_INFINITY : lineLength / Number(period);
		return Math.min(maxDashCost, dashCount / dashesPerUnit);
	}

	/** A browser leaves out a paint that would paint itself. */
	function calculatePaintCost(id, extraReferences, depth) {
		const target = elementsById.get(id);
		if (!target) return 0;
		if (openElements.has(target)) {
			skippedCycleCount += 1;
			return 0;
		}
		const cost = calculateCost(target, getContext([...outerContexts.get(target).references, ...extraReferences]), depth);
		return target.name === "pattern" ? cost + patternCost : cost;
	}

	function calculateShapeCost(shape, { references }, depth) {
		let cost = shape.drawnCost;
		for (const reference of references) {
			const [kind, value] = reference.split(" ");
			if (kind === "dash") cost += calculateDashCost(shape, value);
			else if (kind === "paint") cost += calculatePaintCost(value, [], depth);
			else if (shape.points > 0) cost += calculatePaintCost(value, hasContextPaint ? references : [], depth) * (kind === "point" ? shape.points : 1);
		}
		return cost;
	}

	function calculateOwnCost({ name }, { filterFunctionCount }) {
		if (lightingNames.has(name)) return lightingCost;
		return elementCost + filterFunctionCount * filterStepCost + (name.startsWith("fe") && !filterPartNames.has(name) ? filterStepCost : 0);
	}

	function calculateCost(element, outer, depth) {
		const context = getInnerContext(element, outer);
		const knownCost = context.costs.get(element);
		if (knownCost !== undefined) return knownCost;
		if (openElements.has(element) || depth > maxReferenceDepth) throw createTooComplexError();
		openElements.add(element);
		const skippedBefore = skippedCycleCount;
		const references = referencesByElement.get(element);
		let cost = 0;
		const add = (addedCost) => {
			cost += addedCost;
			if (!(cost <= maxDrawingCost)) throw createTooComplexError();
		};
		add(calculateOwnCost(element, references));
		const shape = shapesByElement.get(element);
		if (shape) add(calculateShapeCost(shape, context, depth + 1));
		for (const id of references.own) {
			const target = elementsById.get(id);
			if (target) add(layerCost + calculateCost(target, outerContexts.get(target), depth + 1));
		}
		const used = elementsById.get(references.usedId);
		if (used) add(calculateCost(used, context, depth + 1));
		for (const child of element.children) if (typeof child !== "string") add(calculateCost(child, context, depth + 1));
		openElements.delete(element);
		// Without the skipped part the cost holds only here.
		if (skippedCycleCount === skippedBefore) context.costs.set(element, cost);
		return cost;
	}

	const rootContext = getContext(styleReferences);
	readElements(drawing, rootContext);
	calculateCost(drawing, rootContext, 0);
}
