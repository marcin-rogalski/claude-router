import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import http from "node:http";
import { createRequire } from "node:module";
import { after, test } from "node:test";
import { cleanSvg } from "./svg-cleaner.mjs";

// Orca's test loader allows only "orca" and relative imports, so the browser driver, which is a dev tool and never ships, loads through require.
const { chromium } = createRequire(import.meta.url)("playwright-core");

const needsChromium = { skip: !existsSync(chromium.executablePath()) && "playwright-core has no Chromium here" };

let browser;
after(() => browser?.close());

const wrap = (content, attributes = 'viewBox="0 0 10 10"') => `<svg ${attributes}>${content}</svg>`;
const shape = '<rect width="10" height="10" fill="#0a0"/>';

test("a plain drawing keeps its shapes, gradients, texts and local references", () => {
	const content = `<title>A &amp; B</title><defs><linearGradient id="sky"><stop offset="0" stop-color="#fff"/></linearGradient></defs><rect width="10" height="10" fill="url(#sky)"/><use href="#sky"/><text x="1" y="2">5 &lt; 6 ż</text>`;
	const { svg, note } = cleanSvg(wrap(content));
	assert.equal(svg, `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10">${content}</svg>\n`);
	assert.equal(note, undefined);
});

test("what could run code or load a file is removed, and the note names it", () => {
	const cases = [
		["<script>alert(1)</script>", "script"],
		['<script xlink:href="https://evil.example/x.js"/>', "script"],
		['<foreignObject><body xmlns="http://www.w3.org/1999/xhtml"><iframe src="https://evil.example"/></body></foreignObject>', "foreignObject"],
		['<image href="https://evil.example/x.png"/>', "image"],
		['<a href="javascript:alert(1)"><rect/></a>', "a"],
		['<animate attributeName="href" to="javascript:alert(1)"/>', "animate"],
		['<svg:script>alert(1)</svg:script>', "svg:script"],
		['<g onload="alert(1)"/>', "onload"],
		['<g ONCLICK="alert(1)"/>', "ONCLICK"],
		['<use href="https://evil.example/x.svg#a"/>', "href"],
		['<use xlink:href="data:image/svg+xml;base64,AAAA#a"/>', "xlink:href"],
		['<use href="java&#x73;cript:alert(1)"/>', "href"],
		['<rect fill="url(https://evil.example/x.svg#a)"/>', "fill"],
		['<rect fill="&#117;rl(//evil.example/x)"/>', "fill"],
		['<rect style="fill:u\\72l(https://evil.example)"/>', "style"],
		['<rect style="background:image-set(\'https://evil.example\' 1x)"/>', "style"],
		['<style>@import "https://evil.example/x.css";</style>', "style"],
		["<style>@im&#x70;ort 'https://evil.example/x.css';</style>", "style"],
		["<style><![CDATA[rect{fill:url(https://evil.example)}]]></style>", "style"],
		["<style>@font-face{font-family:x;src:url(https://evil.example/x)}</style>", "style"],
		['<g xml:base="https://evil.example/"/>', "xml:base"],
		["<filter id='f'><feImage href='https://evil.example/x.png'/></filter>", "feImage"],
		["<feTurbulence numOctaves='100000'/>", "numOctaves"],
	];
	for (const [content, removedName] of cases) {
		const { svg, note } = cleanSvg(wrap(content + shape));
		assert.doesNotMatch(svg, /evil|alert|script|javascript|onload|onclick|@im/i, content);
		assert.ok(note.includes(removedName), `${content}: ${note}`);
		assert.ok(svg.includes(shape));
	}
});

test("a name from the model reaches the note short, and only a few of them do", () => {
	const { note } = cleanSvg(wrap(Array.from({ length: 50 }, (_, index) => `<x${index}${"y".repeat(500)}/>`).join("") + shape));
	assert.ok(note.length < 400, note);
});

test("a text that is not one whole drawing is refused", () => {
	const cases = [
		`<svg><g>${shape}</svg>`,
		`<svg>${shape}`,
		`<svg>${shape}</svg></svg>`,
		`<svg><rect width=10 /></svg>`,
		`<svg><!-- ${shape}</svg>`,
		`<svg><!DOCTYPE svg [<!ENTITY a "b">]>${shape}</svg>`,
		`<svg><?xml-stylesheet href="https://evil.example/x.css"?>${shape}</svg>`,
		"<svg></svg>",
		"<svg><script>1</script></svg>",
		`<html>${shape}</html>`,
	];
	for (const text of cases) assert.throws(() => cleanSvg(text), { code: "vectorDamaged" }, text);
});

test("a drawing that costs too much to show is refused quickly", () => {
	const nestedUses = Array.from({ length: 30 }, (_, index) => `<g id="g${index + 1}">${`<use href="#g${index}"/>`.repeat(10)}</g>`).join("");
	const nestedPatterns = Array.from({ length: 30 }, (_, index) => `<pattern id="p${index + 1}">${`<rect style="fill:url(#p${index})"/>`.repeat(10)}</pattern>`).join("");
	const cases = [
		`<g id="g0">${shape}</g>${nestedUses}<use href="#g30"/>`,
		`<pattern id="p0">${shape}</pattern>${nestedPatterns}<rect fill="url(#p30)"/>`,
		`<g id="a"><use href="#b"/></g><g id="b"><use href="#a"/></g>${shape}`,
		`${"<g>".repeat(100)}${shape}${"</g>".repeat(100)}`,
	];
	const startedAtMs = Date.now();
	for (const content of cases) assert.throws(() => cleanSvg(wrap(content)), { code: "vectorTooComplex" });
	assert.throws(() => cleanSvg(wrap(`<text>${"x".repeat(600 * 1024)}</text>`)), { code: "vectorTooLarge" });
	assert.throws(() => cleanSvg(`<svg ${" ".repeat(400 * 1024)}`), { code: "vectorDamaged" });
	assert.throws(() => cleanSvg(`<svg ${"a='b' ".repeat(60 * 1024)}`), { code: "vectorDamaged" });
	assert.ok(Date.now() - startedAtMs < 3000);
});

const zigzag = (pointCount) => Array.from({ length: pointCount }, (_, index) => `${index % 100} ${(index * 7) % 100}`).join(" ");
const stripes = (count) => `<path d="M0 0L5 5"/>`.repeat(count);

test("a cost hidden in what repeats a part of the drawing is counted, so the drawing is refused", () => {
	const marker = `<marker id="m">${stripes(200)}</marker>`;
	const blur = '<filter id="f"><feGaussianBlur stdDeviation="9"/></filter>';
	const cases = {
		"a marker at every point": `<marker id="m">${stripes(2000)}</marker><polyline marker-mid="url(#m)" points="${zigzag(60_000)}"/>`,
		"a marker in a style": `${marker}<path style="marker:url(#m)" d="M${zigzag(3000)}"/>`,
		"a marker set around the lines": `${marker}<g marker-mid="url(#m)">${stripes(3000)}</g>`,
		"a marker set where the line is used": `${marker}<defs><path id="line" d="M${zigzag(3000)}"/></defs><use href="#line" marker-mid="url(#m)"/>`,
		"a pattern set around the shapes": `<pattern id="p">${stripes(300)}</pattern><g fill="url(#p)">${stripes(1000)}</g>`,
		"a pattern a marker takes from its line": `<pattern id="p">${stripes(300)}</pattern><marker id="m"><rect fill="context-fill"/></marker><path fill="url(#p)" marker-mid="url(#m)" d="M${zigzag(500)}"/>`,
		"filter functions in a style sheet": `<style>rect{filter:blur(40px) blur(41px) blur(42px) blur(43px) blur(44px)}</style>${shape.repeat(5000)}`,
		"filter functions in styles": '<rect style="filter:blur(40px) blur(41px)"/>'.repeat(2000),
		"filter functions in attributes": '<rect filter="blur(40px) blur(41px)"/>'.repeat(2000),
		"a filter on every shape": `${blur}${'<rect filter="url(#f)"/>'.repeat(3000)}`,
		"a long line used many times": `<path id="a" d="M${zigzag(10_000)}"/>${'<use href="#a"/>'.repeat(300)}`,
		"a long text used many times": `<text id="a">${"x".repeat(40_000)}</text>${'<use href="#a"/>'.repeat(300)}`,
		"dashes too fine to see": '<path stroke-dasharray="0.0001" d="M0 0L100 100"/>'.repeat(2000),
		"fine dashes set around the lines": `<g style="stroke-dasharray:0.0001 0.0001">${'<path d="M0 0L100 100"/>'.repeat(2000)}</g>`,
		"fine dashes in a style sheet": `<style>path{stroke-dasharray:0.0001}</style>${'<path d="M0 0L100 100"/>'.repeat(2000)}`,
		"a long style sheet for many shapes": `<style>${"* * * *{fill:red}".repeat(3000)}</style>${shape.repeat(5000)}`,
	};
	for (const [name, content] of Object.entries(cases)) assert.throws(() => cleanSvg(wrap(content)), { code: "vectorTooComplex" }, name);
});

test("CSS that would hide a cost, or keep the picture moving, is removed", () => {
	const cases = [
		['<g filter="blur(3px)"><rect filter="inherit"/></g>', "filter"],
		['<rect style="mask:inherit"/>', "style"],
		['<rect style="--blur:blur(9px)"/>', "style"],
		['<rect style="animation:spin 1s infinite"/>', "style"],
		['<path style="d:path(\'M0 0\')"/>', "style"],
		["<style>@keyframes spin{to{opacity:0}} rect{animation:spin 1s}</style>", "style"],
		["<style>:root{--a:#fff;--b:var(--a) var(--a)}</style>", "style"],
		["<style>rect ~ rect ~ rect{fill:red}</style>", "style"],
		["<style>g:has(rect){fill:red}</style>", "style"],
		["<style>*{filter/**/:inherit}</style>", "style"],
	];
	for (const [content, removedName] of cases) assert.ok(cleanSvg(wrap(content + shape)).note?.includes(removedName), content);
});

test("an ordinary drawing passes as it is", () => {
	const arrow = '<marker id="arrow" viewBox="0 0 10 10" refX="5" refY="5" orient="auto"><path d="M0 0L10 5L0 10z" fill="context-stroke"/></marker>';
	const shadow = '<filter id="shadow"><feGaussianBlur in="SourceAlpha" stdDeviation="2"/><feOffset dy="2"/><feMerge><feMergeNode/><feMergeNode in="SourceGraphic"/></feMerge></filter>';
	const cases = {
		arrows: `<defs>${arrow}</defs>${'<path d="M10 10C20 20 30 30 40 40" stroke="#000" fill="none" marker-end="url(#arrow)"/>'.repeat(100)}`,
		"a line with dots": `<marker id="dot"><circle r="2"/></marker><polyline points="${zigzag(1000)}" marker-start="url(#dot)" marker-mid="url(#dot)" marker-end="url(#dot)"/>`,
		shadows: `<defs>${shadow}</defs>${'<g filter="url(#shadow)"><rect width="9" height="9"/><text>Fox (red)</text></g>'.repeat(100)}`,
		"a shadow from CSS": '<g style="filter:drop-shadow(0 2px 4px rgba(0,0,0,.4))"><rect width="9" height="9"/></g>'.repeat(50),
		"dashed lines": '<path d="M0 10C200 40 300 60 800 10" stroke="#000" stroke-dasharray="6 4"/>'.repeat(300),
		"a style sheet": `<style>:root{--ink:#123}.a{fill:var(--ink);transform:rotate(3deg)}@media (prefers-color-scheme:dark){.a:not(.b){fill:hsl(9 9% 9%)}}</style>${'<path class="a" d="M0 0L9 9L0 9z"/>'.repeat(1000)}`,
		"a sky defined inside what it fills": `<g fill="url(#sky)"><defs><pattern id="sky" width="4" height="4"><circle r="1"/></pattern></defs>${stripes(200)}</g>`,
		"thousands of shapes": shape.repeat(8000),
	};
	for (const [name, content] of Object.entries(cases)) {
		const { svg, note } = cleanSvg(wrap(content));
		assert.equal(note, undefined, name);
		assert.ok(svg.includes(content.slice(0, 200)), name);
	}
});

test("a long chain of uses is too complex, and never overflows the stack", () => {
	const links = Array.from({ length: 14_000 }, (_, index) => `<use id="u${index}" href="#u${index + 1}"/>`).join("");
	assert.throws(() => cleanSvg(wrap(`${links}<rect id="u14000"/>`)), { code: "vectorTooComplex" });
	assert.ok(cleanSvg(wrap(`<use id="a" href="#b"/><use id="b" href="#c"/><rect id="c"/>`)).svg.includes("#c"));
});

test("a drawing inside a drawing stays, cleaned like the rest", () => {
	const { svg, note } = cleanSvg('<svg><svg x="1" onload="alert(1)"><circle r="3"/><script>1</script></svg><rect width="3"/></svg>');
	assert.equal(svg, '<svg xmlns="http://www.w3.org/2000/svg"><svg x="1"><circle r="3"/></svg><rect width="3"/></svg>\n');
	assert.match(note, /onload, script/);
});

test("the names of attributes are compared without letter case", () => {
	const { svg, note } = cleanSvg(wrap(`<use HREF="https://evil.example/x.svg#a"/><use XLINK:Href="//evil.example/x"/><g STYLE="fill:url(//evil.example)" OnLoad="alert(1)" SRC="//evil.example"/>${shape}`));
	assert.doesNotMatch(svg, /evil|alert/);
	for (const name of ["HREF", "XLINK:Href", "STYLE", "OnLoad", "SRC"]) assert.ok(note.includes(name), note);
	assert.ok(cleanSvg(wrap('<use HREF="#b" href="#a"/><rect id="a"/>')).svg.includes('<use href="#a"/>'));
});

test("a style sheet may point at a gradient and at nothing else", () => {
	const defs = '<linearGradient id="sky"/><filter id="blur"><feGaussianBlur stdDeviation="3"/></filter>';
	assert.ok(cleanSvg(wrap(`${defs}<style>rect{fill:url(#sky)}</style>${shape}`)).svg.includes("url(#sky)"));
	assert.ok(cleanSvg(wrap(`${defs}<style>rect{filter:url(#blur)}</style>${shape}`)).note.includes("style"));
});

test("opened as a page of its own, a cleaned hostile drawing runs nothing, asks for nothing and is still drawn", needsChromium, async (t) => {
	const asked = [];
	const server = http.createServer((request, response) => {
		asked.push(request.url);
		response.writeHead(200, { "content-type": "image/svg+xml" });
		response.end(request.url === "/drawing.svg" ? server.drawing : "<svg/>");
	});
	await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
	t.after(() => server.close());
	const origin = `http://127.0.0.1:${server.address().port}`;
	const hostile = `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="20" height="20" onload="document.title='run'">
		<script>document.title = "run"</script><script href="${origin}/a.js"/>
		<style>@import "${origin}/b.css"; rect { fill: url(${origin}/c.svg#x) }</style>
		<image href="${origin}/d.png" width="9" height="9"/><use xlink:href="${origin}/e.svg#x"/>
		<rect style="mask:url('${origin}/f.svg#x')" filter="url(${origin}/g.svg#x)" width="20" height="20" fill="#00aa00"/>
		<foreignObject width="9" height="9"><img xmlns="http://www.w3.org/1999/xhtml" src="${origin}/h.png" onerror="document.title='run'"/></foreignObject>
		<rect width="1" height="1"><animate attributeName="x" onbegin="document.title='run'" dur="1s"/><set attributeName="fill" to="url(${origin}/i.svg#x)"/></rect></svg>`;
	browser ??= await chromium.launch();
	const page = await browser.newPage();
	try {
		const open = async (drawing) => {
			server.drawing = drawing;
			asked.length = 0;
			await page.goto(`${origin}/drawing.svg`);
			await page.waitForTimeout(300);
			return { asked: asked.filter((url) => url !== "/drawing.svg" && url !== "/favicon.ico"), title: await page.evaluate(() => document.title) };
		};
		const raw = await open(hostile);
		assert.ok(raw.asked.length > 0 && raw.title === "run", "the drawing is hostile before it is cleaned");
		assert.deepEqual(await open(cleanSvg(hostile).svg), { asked: [], title: "" });
		assert.equal(await page.evaluate(() => document.querySelectorAll("rect").length), 2);
	} finally {
		await page.close();
	}
});
