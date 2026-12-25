import assert from "node:assert/strict";
import http from "node:http";
import { createRequire } from "node:module";
import { after, test } from "node:test";
import { cleanSvg } from "./svg-cleaner.mjs";

// Orca's test loader allows only "orca" and relative imports, so the browser driver, which is a dev tool and never ships, loads through require.
const { chromium } = createRequire(import.meta.url)("playwright-core");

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

test("a style sheet may point at a gradient and at nothing else", () => {
	const defs = '<linearGradient id="sky"/><filter id="blur"><feGaussianBlur stdDeviation="3"/></filter>';
	assert.ok(cleanSvg(wrap(`${defs}<style>rect{fill:url(#sky)}</style>${shape}`)).svg.includes("url(#sky)"));
	assert.ok(cleanSvg(wrap(`${defs}<style>rect{filter:url(#blur)}</style>${shape}`)).note.includes("style"));
});

test("opened as a page of its own, a cleaned hostile drawing runs nothing, asks for nothing and is still drawn", async () => {
	const asked = [];
	const server = http.createServer((request, response) => {
		asked.push(request.url);
		response.writeHead(200, { "content-type": "image/svg+xml" });
		response.end(request.url === "/drawing.svg" ? server.drawing : "<svg/>");
	});
	await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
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
		server.close();
	}
});
