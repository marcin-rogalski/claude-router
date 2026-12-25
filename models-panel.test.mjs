import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { after } from "node:test";
import { test } from "orca/testing";
import { closeBrowser, eventually, pressTwice, runWithPanel } from "./models-panel-harness.mjs";
import { getProviderRoutes } from "./model-pins.mjs";

after(closeBrowser);

const qwenId = "Qwen4-35B-A3B-oQ6e-mtp";
const nemoId = "NemoChonk-Nano-95B-A7B-Preview-oQ4e-mtp";
const museId = "Muse-Glimmer-1.5-30B-INT4-Q4_K";
const lookalikeId = "claude-lookalike-7B";
const qwen = "Qwen4 35B";
const nemo = "NemoChonk Nano 95B";
const muse = "Muse Glimmer 1.5 30B";
const lookalike = "claude lookalike 7B";
const gemma = "gemma4 31b";
const coder = "qwen3 coder 30b";
const ghost = "ghost model";

const rowOf = (page, title) => page.getByRole("listitem").filter({ has: page.getByText(title, { exact: true }) });
const infoOf = (row) => row.locator(".ds-list-row__info");
const actionsOf = (row) => row.getByRole("group");
const getOpacity = (locator) => locator.evaluate((element) => getComputedStyle(element).opacity);
const getColour = (locator) => locator.evaluate((element) => getComputedStyle(element).color);
const countRequests = (panel, name) => panel.namesOf().filter((candidate) => candidate === name).length;

async function pressRowAction(page, title, label) {
	const row = rowOf(page, title);
	await row.hover();
	await row.getByRole("button", { name: label }).click();
}

async function listTitlesBySection(page) {
	return page.evaluate(() => {
		const sections = {};
		let section = "";
		for (const node of document.querySelectorAll(".ds-section__title, .ds-list-row__title")) {
			if (node.classList.contains("ds-section__title")) section = node.textContent;
			else (sections[section] ??= []).push(node.textContent);
		}
		return sections;
	});
}

async function listAvailableTitles(page) {
	const { Przypięte, ...providerSections } = await listTitlesBySection(page);
	return Object.values(providerSections).flat();
}

test("the models tab lists pinned models, then one section per provider", async () => {
	await runWithPanel({}, {}, async ({ page }) => {
		await rowOf(page, muse).waitFor();
		assert.deepEqual(await page.getByRole("heading", { level: 2 }).allTextContents(), ["Przypięte3 modele", "Modele obrazów", "oMLX2 modele", "Ollama1 model", "LM Studionie odpowiada"]);
		assert.equal(await page.getByText("widoczne w /model").count(), 0);
		assert.deepEqual(await listTitlesBySection(page), {
			Przypięte: [qwen, nemo, gemma],
			oMLX: [lookalike, muse],
			Ollama: [coder],
		});
		assert.equal(await page.getByText(/odświeżono/i).count(), 0, "the header shows no last-refreshed time");
	});
});

test("in every row the info stays whole inside the row padding, and a long name truncates, even for the haiku and in-memory badges together", async () => {
	const longName = "Qwen4 35B for long refactors across the whole monorepo";
	await runWithPanel({ modelNames: { omlx: { [qwenId]: longName } } }, {}, async ({ page }) => {
		await rowOf(page, muse).waitFor();
		const rows = await page.evaluate(() =>
			[...document.querySelectorAll(".ds-list-row")].map((row) => {
				const info = row.querySelector(".ds-list-row__info");
				const title = row.querySelector(".ds-list-row__title");
				const paddingRight = parseFloat(getComputedStyle(row).paddingRight);
				return {
					title: title.textContent,
					infoOverflowPx: info ? info.getBoundingClientRect().right - (row.getBoundingClientRect().right - paddingRight) : 0,
					rowOverflowPx: row.getBoundingClientRect().right - row.closest(".ds-section").getBoundingClientRect().right,
					isTitleTruncated: title.scrollWidth > title.clientWidth,
					infoText: info?.innerText.replace(/\n/g, " "),
				};
			}),
		);
		const widest = rows.find((row) => row.title === longName);
		assert.equal(widest.infoText, "haiku w pamięci");
		assert.ok(widest.isTitleTruncated, "the long name gives way");
		for (const row of rows) {
			assert.ok(row.infoOverflowPx <= 0.5, `${row.title}: info passes the row padding by ${row.infoOverflowPx}px`);
			assert.ok(row.rowOverflowPx <= 0, `${row.title}: the row passes its section by ${row.rowOverflowPx}px`);
		}
	});
});

test("each model is a two-line tile: its name over its size, with badges for haiku and for being in memory", async () => {
	await runWithPanel({}, {}, async ({ page }) => {
		await rowOf(page, muse).waitFor();
		const subtitleOf = (title) => rowOf(page, title).locator(".ds-list-row__text .ds-meta").innerText();
		assert.equal(await subtitleOf(qwen), "oMLX · 51 GB");
		assert.equal(await subtitleOf(nemo), "oMLX · 61 GB");
		assert.equal(await subtitleOf(muse), "17 GB");
		assert.equal(await subtitleOf(gemma), "Ollama", "a pinned row names its provider, and Ollama gives no size");
		assert.equal(await subtitleOf(coder), "rozmiar nieznany");
		assert.equal(await rowOf(page, muse).evaluate((row) => row.classList.contains("ds-list-row--two-line")), true);

		assert.deepEqual(await infoOf(rowOf(page, qwen)).locator(".ds-badge").allTextContents(), ["haiku", "w pamięci"]);
		assert.equal(await infoOf(rowOf(page, qwen)).locator(".ds-meta").count(), 0, "being in memory is a badge, not plain text");
		assert.equal(await rowOf(page, nemo).locator(".ds-badge").count(), 0, "a model that is not loaded has no badge");
		assert.equal(await rowOf(page, muse).locator(".ds-badge").count(), 0);
	});
});

test("a model row is as tall as a provider row", async () => {
	await runWithPanel({}, {}, async ({ page }) => {
		const heightOf = async (title) => (await rowOf(page, title).boundingBox()).height;
		await rowOf(page, muse).waitFor();
		const modelHeight = await heightOf(muse);
		await page.getByRole("tab", { name: "Providerzy" }).click();
		await rowOf(page, "oMLX").waitFor();
		assert.equal(modelHeight, await heightOf("oMLX"));
	});
});

test("a pinned row starts with a pin icon that says so, and an unpinned row leaves that slot empty", async () => {
	await runWithPanel({}, {}, async ({ page }) => {
		await rowOf(page, muse).waitFor();
		for (const title of [qwen, nemo, gemma]) {
			const pin = rowOf(page, title).getByRole("img", { name: "Przypięty" });
			assert.equal(await pin.count(), 1, `${title} has a pin`);
			assert.equal(await pin.locator("svg path").count(), 4, "a pin inside a circle");
		}
		await rowOf(page, qwen).getByRole("img", { name: "Przypięty" }).hover();
		await eventually(async () => assert.equal(await getOpacity(rowOf(page, qwen).getByRole("img", { name: "Przypięty" }).locator(".ds-tooltip")), "1"));
		for (const title of [muse, lookalike, coder]) assert.equal(await rowOf(page, title).getByRole("img").count(), 0, `${title} is not pinned`);
	});
});

test("a pinned row whose provider is down shows the problem instead of the pin", async () => {
	await runWithPanel({ isOllamaUp: false }, {}, async ({ page }) => {
		await rowOf(page, gemma).waitFor();
		assert.equal(await rowOf(page, gemma).getByRole("img", { name: "Przypięty" }).count(), 0);
		assert.equal(await rowOf(page, gemma).getByRole("img").count(), 1);
		assert.match(await rowOf(page, gemma).getByRole("img").getAttribute("aria-label"), /Ollama/);
		assert.equal(await rowOf(page, qwen).getByRole("img", { name: "Przypięty" }).count(), 1);
	});
});

const noImageModelsText = "Żaden provider nie ma modelu obrazów.";

test("messages on the models tab are hints, and the one below the lists keeps clear space above it", async () => {
	const omlxModelIds = [qwenId, nemoId, museId];
	const allPinned = omlxModelIds.map((model) => ({ providerId: "omlx", model }));
	await runWithPanel({ providers: [], omlxModelIds, pinned: allPinned, haikuModel: undefined }, {}, async ({ page }) => {
		const hint = page.getByRole("note").filter({ hasNotText: noImageModelsText });
		await hint.waitFor();
		assert.equal(await hint.innerText(), "Wszystkie modele są przypięte albo providerzy nie mają innych.");
		assert.equal(await hint.evaluate((element) => element.classList.contains("ds-hint")), true);
		assert.equal(await page.locator(".ds-section .ds-hint").filter({ hasNotText: noImageModelsText }).count(), 0, "the hint sits outside the section");
		const sectionBox = await page.locator(".ds-section").last().boundingBox();
		const hintBox = await hint.boundingBox();
		assert.ok(hintBox.y - (sectionBox.y + sectionBox.height) >= 16, "at least 16 px between the section and the hint");
	});
	await runWithPanel({ providers: [], pinned: [], haikuModel: undefined }, {}, async ({ page }) => {
		const hint = page.locator(".ds-section .ds-hint");
		await hint.first().waitFor();
		assert.equal(await hint.first().innerText(), "Nic nie jest przypięte. Przypnij model z listy poniżej, a pojawi się w /model.");
	});
	await runWithPanel({ isOllamaUp: true }, {}, async ({ page }) => {
		await page.getByRole("button", { name: /^LM Studio/ }).click();
		assert.equal(await page.locator(".ds-section .ds-hint").filter({ hasNotText: noImageModelsText }).innerText(), "Przypięte modele zostają.");
		assert.equal(await page.locator(".router-note").count(), 0, "no plain note is left on the models tab");
	});
});

test("icon buttons cover a row's badges on hover and on keyboard focus, and not before", async () => {
	await runWithPanel({}, {}, async ({ page }) => {
		const nemoRow = rowOf(page, nemo);
		await nemoRow.waitFor();
		await page.mouse.move(0, 0);
		const qwenRow = rowOf(page, qwen);
		assert.equal(await getOpacity(actionsOf(qwenRow)), "0");
		assert.equal(await getOpacity(infoOf(qwenRow)), "1");

		await qwenRow.hover();
		await eventually(async () => assert.equal(await getOpacity(actionsOf(qwenRow)), "1"));
		assert.equal(await getOpacity(infoOf(qwenRow)), "0");
		assert.equal(await getOpacity(qwenRow.locator(".ds-list-row__text")), "1", "the name and size stay");

		await nemoRow.hover();
		await eventually(async () => assert.equal(await getOpacity(actionsOf(nemoRow)), "1"));
		assert.deepEqual(await actionsOf(nemoRow).getByRole("button").evaluateAll((buttons) => buttons.map((button) => button.ariaLabel)), ["Kieruj tu haiku", "Odepnij", "Zmień nazwę"]);

		await page.mouse.move(0, 0);
		assert.equal(await getOpacity(actionsOf(qwenRow)), "0");
		for (let presses = 0; presses < 8; presses += 1) {
			await page.keyboard.press("Tab");
			if ((await page.evaluate(() => document.activeElement?.ariaLabel)) === "Przywróć haiku do Anthropic") break;
		}
		await eventually(async () => assert.equal(await getOpacity(actionsOf(qwenRow)), "1"));
		assert.equal(await getOpacity(infoOf(qwenRow)), "0");
	});
});

test("the route icon says where haiku goes, and on the haiku model it restores Anthropic", async () => {
	await runWithPanel({}, {}, async ({ page }) => {
		const tooltipOf = (title, label) => rowOf(page, title).getByRole("button", { name: label }).locator(".ds-tooltip");
		await rowOf(page, nemo).hover();
		await rowOf(page, nemo).getByRole("button", { name: "Kieruj tu haiku" }).hover();
		await eventually(async () => assert.equal(await getOpacity(tooltipOf(nemo, "Kieruj tu haiku")), "1"));
		assert.equal(await tooltipOf(nemo, "Kieruj tu haiku").textContent(), "Kieruj tu haiku");

		await rowOf(page, qwen).hover();
		await rowOf(page, qwen).getByRole("button", { name: "Przywróć haiku do Anthropic" }).hover();
		await eventually(async () => assert.equal(await getOpacity(tooltipOf(qwen, "Przywróć haiku do Anthropic")), "1"));
	});
});

test("routing haiku to another model moves the badge, and restoring Anthropic clears it", async () => {
	await runWithPanel({}, {}, async ({ page, requests }) => {
		await pressRowAction(page, nemo, "Kieruj tu haiku");
		await eventually(() => assert.deepEqual(requests.at(-1), { name: "haiku.set", input: { providerId: "omlx", model: nemoId } }));
		await eventually(async () => assert.match(await infoOf(rowOf(page, nemo)).innerText(), /haiku/));
		assert.doesNotMatch(await infoOf(rowOf(page, qwen)).innerText(), /haiku/);

		await pressRowAction(page, nemo, "Przywróć haiku do Anthropic");
		await eventually(() => assert.deepEqual(requests.at(-1), { name: "haiku.set", input: {} }));
		await eventually(async () => assert.equal(await page.locator(".ds-badge", { hasText: "haiku" }).count(), 0));
	});
});

test("a haiku route to a model that is not listed is named, with a way back to Anthropic", async () => {
	await runWithPanel({ haikuModel: "ghost-model" }, {}, async ({ page, requests }) => {
		const note = page.getByText(/Haiku idzie do ghost model \(ghost-model\), którego teraz nie widać na liście/);
		await note.waitFor();
		await page.getByRole("button", { name: "Przywróć haiku" }).click();
		await eventually(() => assert.deepEqual(requests.at(-1), { name: "haiku.set", input: {} }));
		await eventually(async () => assert.equal(await note.count(), 0));
	});
});

test("pinning moves a model to the pinned list, and unpinning returns it", async () => {
	await runWithPanel({}, {}, async ({ page, requests }) => {
		await pressRowAction(page, muse, "Przypnij");
		await eventually(() => assert.deepEqual(requests.at(-1), { name: "models.pin", input: { providerId: "omlx", model: museId } }));
		await eventually(async () => assert.deepEqual((await listTitlesBySection(page)).Przypięte, [qwen, nemo, gemma, muse]));

		await pressRowAction(page, gemma, "Odepnij");
		await eventually(() => assert.deepEqual(requests.at(-1), { name: "models.unpin", input: { model: "gemma4:31b" } }));
		await eventually(async () => assert.ok((await listAvailableTitles(page)).includes(gemma)));
	});
});

test("a double click on Unpin or Pin changes one chat model", async () => {
	await runWithPanel({}, {}, async (panel) => {
		const { page } = panel;
		const buttonIn = (title, name) => rowOf(page, title).getByRole("button", { name });
		await pressTwice(page, buttonIn(qwen, "Odepnij"));
		assert.deepEqual((await listTitlesBySection(page)).Przypięte, [nemo, gemma]);
		assert.equal(countRequests(panel, "models.unpin"), 1);
		await pressTwice(page, buttonIn(muse, "Przypnij"));
		assert.equal(countRequests(panel, "models.pin"), 1);
	});
});

test("a double click on Remove takes one provider away, with or without the question", async () => {
	const providers = ["Ollama", "LM Studio", "Zapas", "Drugi zapas"].map((name, index) => ({ kind: "compatible", name, baseUrl: `http://127.0.0.1:${11434 + index}` }));
	await runWithPanel({ providers, pinned: [{ providerId: "compatible", model: "gemma4:31b" }], haikuModel: undefined }, {}, async (panel) => {
		const { page } = panel;
		await page.getByRole("tab", { name: "Providerzy" }).click();
		await pressTwice(page, rowOf(page, "LM Studio").getByRole("button", { name: "Usuń LM Studio" }));
		assert.equal(countRequests(panel, "providers.remove"), 1);
		await pressRowAction(page, "Ollama", "Usuń Ollama");
		await pressTwice(page, page.getByRole("dialog").getByRole("button", { name: "Usuń i odepnij" }));
		assert.equal(countRequests(panel, "providers.remove"), 2);
		assert.equal(await page.getByRole("dialog").count(), 0);
	});
});

test("a failed pin shows the reason and what to do under its own row", async () => {
	await runWithPanel({}, {}, async ({ page }) => {
		await pressRowAction(page, lookalike, "Przypnij");
		const alert = rowOf(page, lookalike).locator("xpath=..").getByRole("alert");
		await alert.waitFor();
		assert.match(await alert.innerText(), /Nie udało się przypiąć claude-lookalike-7B: .*zaczyna się od „claude”.*Sprawdź prawa do zapisu w ~\/\.claude\/settings\.json i spróbuj ponownie\./);
		assert.ok((await listAvailableTitles(page)).includes(lookalike));
	});
});

test("a provider that does not answer says so in its group, with its reason, and its pinned model stays", async () => {
	await runWithPanel({ isOllamaUp: false }, {}, async ({ page }) => {
		const group = page.getByRole("button", { name: /^Ollama\s*nie odpowiada$/ });
		await group.waitFor();
		const icon = page.locator(".ds-section__header").getByRole("img", { name: /^Ollama nie odpowiada/ });
		assert.match(await icon.getAttribute("aria-label"), /Ollama nie odpowiada pod .*ECONNREFUSED.*Uruchom Ollama.*sprawdź jego adres.*Przypięte modele zostają/);
		assert.equal(await icon.locator(".ds-tooltip").textContent(), await icon.getAttribute("aria-label"), "the tooltip carries the same text");
		assert.equal(await page.getByRole("alert").count(), 0, "no red error text inline");
		assert.equal(await page.getByText(/ECONNREFUSED/).filter({ visible: true }).count(), 0, "the error shows only in the tooltip when hovered");
		const pinnedIcon = rowOf(page, gemma).getByRole("img");
		assert.match(await pinnedIcon.getAttribute("aria-label"), /Ollama nie odpowiada pod .*ECONNREFUSED.*Uruchom Ollama.*Przypięte modele zostają/);
		assert.equal(await pinnedIcon.locator(".ds-tooltip").textContent(), await pinnedIcon.getAttribute("aria-label"));
		assert.equal(await rowOf(page, gemma).locator(".ds-list-row__info").count(), 0, "no chip text beside the icon");
		assert.equal(await page.locator(".ds-status").count(), 0, "every error shows as an icon");
		assert.equal(await rowOf(page, gemma).getByRole("button", { name: "Odepnij" }).count(), 1);
	});
});

test("oMLX helper, speech and embedding models appear nowhere, also when the oMLX admin API fails", async () => {
	await runWithPanel({}, {}, async ({ page }) => {
		await rowOf(page, muse).waitFor();
		for (const name of ["Qwen3-DFlash-draft", "whisper-large-v3", "Qwen3-TTS-12Hz-1.7B-Base-8bit", "Bez czatu"]) {
			assert.equal(await page.getByText(name).count(), 0, name);
		}
	});
	await runWithPanel({ isOmlxAdminUp: false }, {}, async ({ page }) => {
		await page.getByRole("button", { name: /^oMLX\s*brak listy modeli czatu$/ }).waitFor();
		assert.match(await page.locator(".ds-section__header").getByRole("img", { name: /modeli pomocniczych/ }).getAttribute("aria-label"), /oMLX: nie da się odfiltrować/);
		assert.equal(await page.getByRole("alert").count(), 0);
		assert.equal(await page.getByText("Qwen3-DFlash-draft").count(), 0);
		assert.equal(await page.getByText("whisper-large-v3").count(), 0);
	});
});

test("a pinned model its provider no longer offers shows the same red icon, with the reason in its tooltip", async () => {
	await runWithPanel({ pinned: [{ providerId: "omlx", model: "ghost-model" }] }, {}, async ({ page }) => {
		const row = rowOf(page, ghost);
		await row.waitFor();
		const icon = row.getByRole("img");
		assert.equal(await icon.getAttribute("aria-label"), "oMLX nie podaje już tego modelu. Odepnij go albo uruchom go u providera.");
		assert.equal(await icon.locator(".ds-tooltip").textContent(), await icon.getAttribute("aria-label"));
		assert.equal(await page.locator(".ds-status").count(), 0);
		await row.hover();
		await icon.hover();
		await icon.locator(".ds-tooltip").waitFor({ state: "visible" });
		const box = await icon.locator(".ds-tooltip").boundingBox();
		assert.ok(box.x >= 0 && box.x + box.width <= 340, "the tooltip stays inside the panel");
	});
});

test("the providers tab shows each provider's address, default badge and status", async () => {
	await runWithPanel({}, {}, async ({ page }) => {
		await page.getByRole("tab", { name: "Providerzy" }).click();
		assert.ok(await page.getByRole("heading", { name: "Providerzy" }).isVisible());
		assert.equal(await page.getByText("127.0.0.1:8099", { exact: true }).count(), 1);
		assert.equal(await infoOf(rowOf(page, "oMLX")).innerText(), "domyślny\n4 modele");
		assert.equal(await infoOf(rowOf(page, "Ollama")).innerText(), "2 modele");
		assert.equal(await rowOf(page, "LM Studio").locator(".ds-list-row__info").count(), 0, "a failing provider shows no text on the right");
	});
});

test("every provider row has a status icon at its left, green when it works and red with the full error in its tooltip when it fails", async () => {
	await runWithPanel({}, {}, async ({ page }) => {
		await page.getByRole("tab", { name: "Providerzy" }).click();
		await rowOf(page, "LM Studio").waitFor();
		const works = rowOf(page, "oMLX").getByRole("img");
		const fails = rowOf(page, "LM Studio").getByRole("img");
		assert.equal(await works.getAttribute("aria-label"), "oMLX działa, 4 modele");
		assert.equal(await works.locator(".ds-tooltip").textContent(), "oMLX działa, 4 modele");
		assert.equal(await fails.getAttribute("aria-label"), "LM Studio nie odpowiada pod http://127.0.0.1:1234 (ECONNREFUSED). Uruchom LM Studio albo popraw jego adres: usuń go i dodaj jeszcze raz.");
		assert.equal(await fails.locator(".ds-tooltip").textContent(), await fails.getAttribute("aria-label"));
		assert.equal(await rowOf(page, "Ollama").getByRole("img").count(), 1);
		const [iconBox, titleBox] = await Promise.all([fails.boundingBox(), rowOf(page, "LM Studio").locator(".ds-list-row__title").boundingBox()]);
		assert.ok(iconBox.x + iconBox.width <= titleBox.x, "the icon sits before the name");
		const colours = await page.evaluate(() => [...document.querySelectorAll(".ds-status-icon")].map((icon) => getComputedStyle(icon).color));
		assert.equal(new Set(colours).size, 2, "green for working providers, red for the failing one");

		assert.equal(await page.getByRole("alert").count(), 0, "no red error text inline");
		assert.equal(await page.getByText(/ECONNREFUSED/).filter({ visible: true }).count(), 0);
		await fails.hover();
		await fails.locator(".ds-tooltip").waitFor({ state: "visible" });
		assert.match(await fails.locator(".ds-tooltip").innerText(), /ECONNREFUSED.*Uruchom LM Studio/);
		const tooltipBox = await fails.locator(".ds-tooltip").boundingBox();
		assert.ok(tooltipBox.x >= 0 && tooltipBox.x + tooltipBox.width <= 340, "the tooltip stays inside the panel");
	});
});

test("a failing provider in the models tab shows the same red icon in its section header, with the tooltip, and no red text", async () => {
	await runWithPanel({}, {}, async ({ page }) => {
		const header = page.locator(".ds-section__header").filter({ hasText: "LM Studio" });
		await header.waitFor();
		const icon = header.getByRole("img");
		assert.match(await icon.getAttribute("aria-label"), /ECONNREFUSED.*Uruchom LM Studio.*Przypięte modele zostają/);
		assert.equal(await icon.locator(".ds-tooltip").textContent(), await icon.getAttribute("aria-label"));
		assert.equal(await page.getByRole("alert").count(), 0);
		const toggle = header.getByRole("button", { name: /^LM Studio/ });
		assert.equal(await toggle.getAttribute("aria-expanded"), "true", "the icon does not toggle the section");
		await icon.hover();
		assert.equal(await toggle.getAttribute("aria-expanded"), "true");
		await icon.locator(".ds-tooltip").waitFor({ state: "visible" });
		const tooltipBox = await icon.locator(".ds-tooltip").boundingBox();
		assert.ok(tooltipBox.x >= 0 && tooltipBox.x + tooltipBox.width <= 340, "the tooltip stays inside the panel");
		assert.equal(await page.evaluate(() => document.querySelector("main").scrollWidth <= document.querySelector("main").clientWidth), true, "the tooltip adds no sideways scroll");
	});
});

test("the gap between the tabs and the first element below them is the same on both tabs, from one token", async () => {
	const measureGap = (page) =>
		page.evaluate(() => {
			const tabsBottom = document.querySelector(".router-tabs .ds-tabs").getBoundingClientRect().bottom;
			return document.querySelector("main").firstElementChild.getBoundingClientRect().top - tabsBottom;
		});
	// A haiku route to a model nobody lists puts a note first on the models tab, the case that used to add a margin.
	await runWithPanel({ haikuModel: "ghost-model" }, {}, async ({ page }) => {
		await page.getByText(/którego teraz nie widać/).waitFor();
		const tokenPx = await page.evaluate(() => {
			const probe = document.createElement("i");
			probe.style.cssText = "display:block;height:var(--router-tabs-gap)";
			document.body.append(probe);
			return probe.getBoundingClientRect().height;
		});
		const modelsGap = await measureGap(page);
		await page.getByRole("tab", { name: "Providerzy" }).click();
		await rowOf(page, "oMLX").waitFor();
		const providersGap = await measureGap(page);
		assert.equal(modelsGap, tokenPx, "models tab, note first");
		assert.equal(providersGap, tokenPx, "providers tab, section first");
	});
});

test("a hint below the providers section says where an unpinned model goes, with clear space above it", async () => {
	await runWithPanel({}, {}, async ({ page }) => {
		await page.getByRole("tab", { name: "Providerzy" }).click();
		const hint = page.getByRole("note");
		await hint.waitFor();
		assert.equal(await hint.innerText(), "Model bez przypięcia idzie do providera domyślnego.");
		assert.equal(await page.locator(".ds-section .ds-hint").count(), 0, "the hint sits outside the section");
		const sectionBox = await page.locator(".ds-section").boundingBox();
		const hintBox = await hint.boundingBox();
		assert.ok(hintBox.y - (sectionBox.y + sectionBox.height) >= 16, "at least 16 px between the section and the hint");
	});
});

test("collapsing a section hides its content, and the choice survives a redraw and a reload", async () => {
	await runWithPanel({}, {}, async ({ page }) => {
		const ollama = page.getByRole("button", { name: /^Ollama/ });
		await rowOf(page, coder).waitFor();
		await ollama.click();
		await rowOf(page, coder).waitFor({ state: "hidden" });
		assert.equal(await ollama.getAttribute("aria-expanded"), "false");
		assert.equal(await page.getByRole("button", { name: /^oMLX/ }).getAttribute("aria-expanded"), "true");

		await pressRowAction(page, muse, "Przypnij");
		await eventually(async () => assert.ok((await listTitlesBySection(page)).Przypięte.includes(muse)));
		assert.equal(await ollama.getAttribute("aria-expanded"), "false", "a redraw keeps the section collapsed");

		await page.reload();
		await rowOf(page, lookalike).waitFor();
		assert.equal(await page.getByRole("button", { name: /^Ollama/ }).getAttribute("aria-expanded"), "false", "a reload keeps it collapsed");
		await page.getByRole("button", { name: /^Ollama/ }).click();
		await rowOf(page, coder).waitFor();
		await page.reload();
		await rowOf(page, lookalike).waitFor();
		assert.equal(await page.getByRole("button", { name: /^Ollama/ }).getAttribute("aria-expanded"), "true", "expanding it again is remembered too");
	});
});

test("the providers section collapses without moving the add button into the toggle", async () => {
	await runWithPanel({}, {}, async ({ page }) => {
		await page.getByRole("tab", { name: "Providerzy" }).click();
		await page.getByRole("button", { name: "Dodaj providera" }).click();
		assert.equal(await page.getByRole("button", { name: /^Providerzy/ }).getAttribute("aria-expanded"), "true", "an action never toggles the section");
		await page.getByRole("dialog").getByRole("button", { name: /Anuluj|Zamknij/ }).first().click();
		await page.getByRole("button", { name: /^Providerzy/ }).click();
		await rowOf(page, "oMLX").waitFor({ state: "hidden" });
		assert.equal(await page.getByRole("note").isVisible(), true, "the hint stays below a collapsed section");
	});
});

const defaultDeleteReason = "Domyślnego providera nie da się usunąć. Najpierw ustaw jako domyślny innego.";
const labelsOf = (row) => actionsOf(row).getByRole("button").evaluateAll((buttons) => buttons.map((button) => button.ariaLabel));

test("on hover or focus a provider row swaps its meta for edit, star and delete, the default one too", async () => {
	await runWithPanel({}, {}, async ({ page }) => {
		await page.getByRole("tab", { name: "Providerzy" }).click();
		for (const [name, labels] of [
			["oMLX", ["Edytuj oMLX", "Ustaw oMLX jako domyślny", "Usuń oMLX"]],
			["Ollama", ["Edytuj Ollama", "Ustaw Ollama jako domyślny", "Usuń Ollama"]],
		]) {
			const row = rowOf(page, name);
			await page.mouse.move(0, 0);
			assert.equal(await getOpacity(actionsOf(row)), "0", `${name}: actions are hidden at rest`);
			assert.equal(await getOpacity(infoOf(row)), "1");
			await row.hover();
			await eventually(async () => assert.equal(await getOpacity(actionsOf(row)), "1", `${name}: actions appear on hover`));
			assert.equal(await getOpacity(infoOf(row)), "0", `${name}: the meta fades out`);
			assert.deepEqual(await labelsOf(row), labels);
		}
		await page.mouse.move(0, 0);
		const row = rowOf(page, "oMLX");
		for (let presses = 0; presses < 12; presses += 1) {
			await page.keyboard.press("Tab");
			if ((await page.evaluate(() => document.activeElement?.ariaLabel)) === "Edytuj oMLX") break;
		}
		await eventually(async () => assert.equal(await getOpacity(actionsOf(row)), "1"));
		assert.equal(await getOpacity(infoOf(row)), "0", "keyboard focus does the same");
	});
});

test("on the default provider delete and star are dimmed, ignore clicks and say why in a tooltip", async () => {
	await runWithPanel({}, {}, async ({ page, namesOf }) => {
		await page.getByRole("tab", { name: "Providerzy" }).click();
		const row = rowOf(page, "oMLX");
		await row.hover();
		const remove = row.getByRole("button", { name: "Usuń oMLX" });
		const star = row.getByRole("button", { name: "Ustaw oMLX jako domyślny" });
		assert.equal(await remove.getAttribute("aria-disabled"), "true");
		assert.equal(await remove.isDisabled(), true);
		assert.equal(await star.getAttribute("aria-disabled"), "true");
		const ollama = rowOf(page, "Ollama");
		await ollama.hover();
		const removeOllama = ollama.getByRole("button", { name: "Usuń Ollama" });
		assert.notEqual(await getColour(remove), await getColour(removeOllama), "the unavailable button is dimmed");
		assert.equal(await getOpacity(remove), "1", "the tooltip is not dimmed with the button");
		await row.hover();

		await remove.hover();
		await eventually(async () => assert.equal(await getOpacity(remove.locator(".ds-tooltip")), "1"));
		assert.equal(await remove.locator(".ds-tooltip").innerText(), defaultDeleteReason);
		await remove.click({ force: true });
		await star.click({ force: true });
		assert.equal(await page.getByRole("dialog").count(), 0);
		assert.equal(namesOf().includes("providers.remove"), false);
		assert.equal(namesOf().includes("providers.setDefault"), false);

		assert.equal(await removeOllama.getAttribute("aria-disabled"), null);
	});
});

const providerWithKey = { kind: "lmstudio", name: "Studio", baseUrl: "http://192.0.2.10:11434", apiKey: "stored-secret" };
const keyScenario = { providers: [providerWithKey], pinned: [], haikuModel: undefined };
const getStoredProvider = (paths, providerId) => getProviderRoutes(paths).providers.find((provider) => provider.id === providerId);

test("editing a provider opens the modal filled in, and saving keeps the stored key when the key field is empty", async () => {
	await runWithPanel(keyScenario, {}, async ({ page, requests, responses, fetched, paths }) => {
		await page.getByRole("tab", { name: "Providerzy" }).click();
		await pressRowAction(page, "Studio", "Edytuj Studio");
		const dialog = page.getByRole("dialog", { name: "Edytuj providera" });
		await dialog.waitFor();
		assert.equal(await dialog.getByRole("radiogroup", { name: "Rodzaj" }).count(), 0, "the kind cannot change");
		assert.equal(await dialog.getByLabel("Nazwa").inputValue(), "Studio");
		assert.equal(await dialog.getByLabel("Adres").inputValue(), "http://192.0.2.10:11434");
		assert.equal(await dialog.getByLabel("Klucz API").inputValue(), "");
		assert.equal(await dialog.getByLabel("Klucz API").getAttribute("placeholder"), "zapisany");
		assert.match(await dialog.innerText(), /Puste pole zachowuje zapisany klucz/);

		await dialog.getByLabel("Nazwa").fill("Studio M3");
		await dialog.getByRole("button", { name: "Sprawdź" }).click();
		await dialog.getByText("działa, 4 modele", { exact: true }).waitFor();
		assert.equal(requests.find((request) => request.name === "providers.check").input.providerId, "lmstudio");
		assert.equal(fetched.filter((call) => call.url.startsWith("http://192.0.2.10:11434")).at(-1).authorization, "Bearer stored-secret", "the check used the stored key");

		await dialog.getByRole("button", { name: "Zapisz" }).click();
		await dialog.waitFor({ state: "detached" });
		assert.deepEqual(requests.find((request) => request.name === "providers.update").input, {
			providerId: "lmstudio",
			name: "Studio M3",
			baseUrl: "http://192.0.2.10:11434",
			apiKey: "",
			canAgentsSendPhotos: false,
		});
		await rowOf(page, "Studio M3").waitFor();
		assert.deepEqual(getStoredProvider(paths, "lmstudio"), { id: "lmstudio", name: "Studio M3", kind: "lmstudio", baseUrl: "http://192.0.2.10:11434", apiKey: "stored-secret" });
		assert.equal(JSON.stringify(responses).includes("stored-secret"), false, "no answer to the panel carries the key");
		assert.equal((await page.content()).includes("stored-secret"), false);
	});
});

test("a new key in the edit modal replaces the stored one, and the old key is not shown anywhere", async () => {
	await runWithPanel(keyScenario, {}, async ({ page, requests, responses, paths }) => {
		await page.getByRole("tab", { name: "Providerzy" }).click();
		await pressRowAction(page, "Studio", "Edytuj Studio");
		const dialog = page.getByRole("dialog", { name: "Edytuj providera" });
		await dialog.getByLabel("Adres").fill("http://127.0.0.1:11434");
		await dialog.getByLabel("Klucz API").fill("replacement-secret");
		await dialog.getByRole("button", { name: "Zapisz" }).click();
		await dialog.waitFor({ state: "detached" });
		assert.equal(requests.find((request) => request.name === "providers.update").input.apiKey, "replacement-secret");
		assert.deepEqual(getStoredProvider(paths, "lmstudio"), { id: "lmstudio", name: "Studio", kind: "lmstudio", baseUrl: "http://127.0.0.1:11434", apiKey: "replacement-secret" });
		assert.equal(JSON.stringify(responses).includes("replacement-secret"), false);
		assert.equal(JSON.stringify(responses).includes("stored-secret"), false);
		await eventually(async () => assert.equal(await page.getByText("127.0.0.1:11434", { exact: true }).count(), 1));
	});
});

test("the edit modal refuses what the add modal refuses and stays open with the reason", async () => {
	await runWithPanel({}, {}, async ({ page, namesOf, paths }) => {
		await page.getByRole("tab", { name: "Providerzy" }).click();
		await pressRowAction(page, "Ollama", "Edytuj Ollama");
		const dialog = page.getByRole("dialog", { name: "Edytuj providera" });
		await dialog.getByLabel("Nazwa").fill("oMLX");
		await dialog.getByRole("button", { name: "Zapisz" }).click();
		await dialog.getByText(/już jest/).waitFor();
		assert.equal(await dialog.isVisible(), true);
		assert.equal(getStoredProvider(paths, "ollama").name, "Ollama", "nothing was written");

		await dialog.getByLabel("Nazwa").fill("Ollama");
		await dialog.getByLabel("Adres").fill("localhost");
		await dialog.getByRole("button", { name: "Zapisz" }).click();
		await dialog.getByText(/adres|http/i).first().waitFor();
		assert.equal(getStoredProvider(paths, "ollama").baseUrl, "http://127.0.0.1:11434");

		const updatesBefore = namesOf().filter((name) => name === "providers.update").length;
		await dialog.getByLabel("Adres").fill("");
		await dialog.getByRole("button", { name: "Zapisz" }).click();
		await dialog.getByText("Podaj adres serwera", { exact: false }).waitFor();
		assert.equal(namesOf().filter((name) => name === "providers.update").length, updatesBefore, "an empty address never reaches the worker");
	});
});

test("the default provider can be edited, and its modal has no key field when oMLX holds the key", async () => {
	await runWithPanel({}, {}, async ({ page, paths }) => {
		await page.getByRole("tab", { name: "Providerzy" }).click();
		await pressRowAction(page, "oMLX", "Edytuj oMLX");
		const dialog = page.getByRole("dialog", { name: "Edytuj providera" });
		assert.equal(await dialog.getByLabel("Klucz API").isVisible(), false);
		await dialog.getByLabel("Nazwa").fill("oMLX lokalny");
		await dialog.getByRole("button", { name: "Zapisz" }).click();
		await dialog.waitFor({ state: "detached" });
		await rowOf(page, "oMLX lokalny").waitFor();
		assert.equal(getStoredProvider(paths, "omlx").name, "oMLX lokalny");
		assert.equal(getProviderRoutes(paths).defaultProviderId, "omlx");
	});
});

test("with no provider both tabs say so and offer to add one", async () => {
	const noProvider = { hasOmlx: false, providers: [], pinned: [], haikuModel: undefined };
	await runWithPanel(noProvider, {}, async ({ page }) => {
		const text = "Nie ma jeszcze providera, więc modele lokalne nie mają dokąd iść. Dodaj oMLX, LM Studio albo Ollamę.";
		await page.getByText(text, { exact: true }).waitFor();
		await page.getByRole("tab", { name: "Providerzy" }).click();
		await page.getByText(text, { exact: true }).waitFor();
		await page.getByRole("button", { name: "Dodaj providera" }).first().click();
		await page.getByRole("dialog", { name: "Dodaj providera" }).waitFor();
	});
});

test("changing the address of a provider with a saved key opens a hint to type the key again, and saving without it is refused", async () => {
	await runWithPanel(keyScenario, {}, async ({ page, paths }) => {
		await page.getByRole("tab", { name: "Providerzy" }).click();
		await pressRowAction(page, "Studio", "Edytuj Studio");
		const dialog = page.getByRole("dialog", { name: "Edytuj providera" });
		await dialog.getByLabel("Adres").fill("http://198.51.100.7:11434");
		assert.match(await dialog.innerText(), /Adres się zmienił, więc wpisz klucz jeszcze raz/);
		assert.equal(await dialog.getByLabel("Klucz API").getAttribute("placeholder"), "wpisz klucz");
		await dialog.getByRole("button", { name: "Zapisz" }).click();
		await dialog.getByText(/wpisz klucz API jeszcze raz/).waitFor();
		assert.equal(getStoredProvider(paths, "lmstudio").baseUrl, "http://192.0.2.10:11434", "nothing was written");

		await dialog.getByLabel("Adres").fill("http://192.0.2.10:11434");
		assert.match(await dialog.innerText(), /Puste pole zachowuje zapisany klucz/);
		assert.equal(await dialog.getByLabel("Klucz API").getAttribute("placeholder"), "zapisany");
	});
});

test("an http address away from this computer brings a warning, and the provider can still be saved", async () => {
	await runWithPanel({}, { width: 240 }, async ({ page, paths }) => {
		await page.getByRole("tab", { name: "Providerzy" }).click();
		await pressRowAction(page, "Ollama", "Edytuj Ollama");
		const dialog = page.getByRole("dialog", { name: "Edytuj providera" });
		const warning = dialog.getByRole("note").filter({ hasText: "bez szyfrowania" });
		for (const [address, isWarned] of [
			["http://192.0.2.10:11434", true],
			["https://192.0.2.10:11434", false],
			["http://localhost:11434", false],
			["http://[::1]:11434", false],
			["http://", false],
			["http://studio.local:11434", true],
		]) {
			await dialog.getByLabel("Adres").fill(address);
			assert.equal(await warning.count(), isWarned ? 1 : 0, address);
		}
		assert.equal(await dialog.evaluate((element) => element.scrollWidth <= element.clientWidth), true, "the warning fits a narrow panel");
		await dialog.getByRole("button", { name: "Zapisz" }).click();
		await dialog.waitFor({ state: "detached" });
		assert.equal(getStoredProvider(paths, "ollama").baseUrl, "http://studio.local:11434");
		await pressRowAction(page, "Ollama", "Edytuj Ollama");
		await warning.waitFor();
	});
});

test("editing oMLX shows the key field once the address moves, and the key is then required away from this Mac", async () => {
	await runWithPanel({}, {}, async ({ page, requests, paths }) => {
		await page.getByRole("tab", { name: "Providerzy" }).click();
		await pressRowAction(page, "oMLX", "Edytuj oMLX");
		const dialog = page.getByRole("dialog", { name: "Edytuj providera" });
		const keyInput = dialog.getByLabel("Klucz API");
		assert.equal(await keyInput.isVisible(), false);

		await dialog.getByLabel("Adres").fill("http://192.0.2.10:8099");
		assert.equal(await keyInput.isVisible(), true);
		assert.match(await dialog.innerText(), /Klucz z ustawień oMLX zostaje na tym komputerze/);
		await dialog.getByRole("button", { name: "Zapisz" }).click();
		await dialog.getByText(/wpisz klucz API jeszcze raz/).waitFor();
		assert.equal(getStoredProvider(paths, "omlx").baseUrl, "http://127.0.0.1:8099", "nothing was written");

		await keyInput.fill("studio-secret");
		await dialog.getByRole("button", { name: "Zapisz" }).click();
		await dialog.waitFor({ state: "detached" });
		assert.equal(requests.filter((request) => request.name === "providers.update").at(-1).input.apiKey, "studio-secret");
		assert.equal(getStoredProvider(paths, "omlx").apiKey, "studio-secret");
	});
});

test("adding oMLX away from this Mac asks for its key and the worker refuses an empty one", async () => {
	await runWithPanel({}, {}, async ({ page, requests, paths }) => {
		await page.getByRole("tab", { name: "Providerzy" }).click();
		await page.getByRole("button", { name: "Dodaj providera" }).click();
		const dialog = page.getByRole("dialog", { name: "Dodaj providera" });
		await dialog.getByRole("radio", { name: "oMLX" }).click();
		const keyInput = dialog.getByLabel("Klucz API");
		assert.equal(await keyInput.isVisible(), false);

		await dialog.getByLabel("Adres").fill("http://192.0.2.10:8099");
		assert.equal(await keyInput.isVisible(), true);
		await dialog.getByRole("button", { name: "Dodaj" }).click();
		await dialog.getByText(/własnego klucza API/).waitFor();
		assert.equal(getProviderRoutes(paths).providers.length, 3, "nothing was added");

		await keyInput.fill("studio-secret");
		await dialog.getByRole("button", { name: "Dodaj" }).click();
		await dialog.waitFor({ state: "detached" });
		assert.equal(requests.find((request) => request.name === "providers.add" && request.input.apiKey).input.kind, "omlx");
		assert.equal(getProviderRoutes(paths).providers.at(-1).apiKey, "studio-secret");
	});
});

test("another provider becomes the default through its star", async () => {
	await runWithPanel({}, {}, async ({ page, requests }) => {
		await page.getByRole("tab", { name: "Providerzy" }).click();
		await pressRowAction(page, "LM Studio", "Ustaw LM Studio jako domyślny");
		await eventually(() => assert.deepEqual(requests.at(-1), { name: "providers.setDefault", input: { providerId: "lmstudio" } }));
		await eventually(async () => assert.match(await infoOf(rowOf(page, "LM Studio")).innerText(), /domyślny/));
		assert.equal(await rowOf(page, "oMLX").getByRole("button", { name: "Usuń oMLX" }).count(), 1);
	});
});

test("removing a provider without pinned models needs no confirmation", async () => {
	await runWithPanel({}, {}, async ({ page, requests }) => {
		await page.getByRole("tab", { name: "Providerzy" }).click();
		await pressRowAction(page, "LM Studio", "Usuń LM Studio");
		await eventually(() => assert.ok(requests.some((request) => request.name === "providers.remove" && request.input.providerId === "lmstudio")));
		await eventually(async () => assert.equal(await rowOf(page, "LM Studio").count(), 0));
		assert.equal(await page.getByRole("dialog").count(), 0);
	});
});

test("removing a provider with pinned models asks first, and cancelling removes nothing", async () => {
	await runWithPanel({}, {}, async ({ page, requests, namesOf }) => {
		await page.getByRole("tab", { name: "Providerzy" }).click();
		await pressRowAction(page, "Ollama", "Usuń Ollama");
		const dialog = page.getByRole("dialog", { name: "Usunąć Ollama?" });
		await dialog.waitFor();
		assert.match(await dialog.innerText(), /Odepnie też z \/model: gemma4 31b\./);
		await dialog.getByRole("button", { name: "Anuluj" }).click();
		await dialog.waitFor({ state: "detached" });
		assert.equal(namesOf().includes("providers.remove"), false);
		assert.equal(await rowOf(page, "Ollama").count(), 1);

		await pressRowAction(page, "Ollama", "Usuń Ollama");
		await page.getByRole("dialog", { name: "Usunąć Ollama?" }).getByRole("button", { name: "Usuń i odepnij" }).click();
		await eventually(() => assert.deepEqual(requests.find((request) => request.name === "providers.remove").input, { providerId: "ollama" }));
		await eventually(async () => assert.equal(await rowOf(page, "Ollama").count(), 0));
		await page.getByRole("tab", { name: "Modele" }).click();
		await rowOf(page, muse).waitFor();
		assert.equal(await rowOf(page, gemma).count(), 0, "its pinned model went with it");
	});
});

test("removing a provider names its pinned image models too, also when no chat model is pinned", async () => {
	const imageModel = { providerId: "ollama", model: "Tiny-Painter-1.0-4bit" };
	const imageSettings = { pinnedModels: [imageModel], defaultModel: imageModel };
	for (const [pinned, question] of [
		[[], "Odepnie też z obrazów: Malarz."],
		[[{ providerId: "ollama", model: "gemma4:31b" }], "Odepnie też z /model: gemma4 31b. Odepnie też z obrazów: Malarz."],
	]) {
		await runWithPanel({ pinned, imageSettings, modelNames: { ollama: { [imageModel.model]: "Malarz" } } }, {}, async ({ page, paths, namesOf }) => {
			await page.getByRole("tab", { name: "Providerzy" }).click();
			await pressRowAction(page, "Ollama", "Usuń Ollama");
			const dialog = page.getByRole("dialog", { name: "Usunąć Ollama?" });
			await dialog.getByText(question, { exact: true }).waitFor();
			assert.equal(namesOf().includes("providers.remove"), false);
			await dialog.getByRole("button", { name: "Usuń i odepnij" }).click();
			await eventually(() => assert.deepEqual(getProviderRoutes(paths).imageSettings.pinnedModels, []));
		});
	}
});

test("a provider is added through the modal: kind, name and address filled in, checked, then added", async () => {
	await runWithPanel({}, {}, async ({ page, requests }) => {
		await page.getByRole("tab", { name: "Providerzy" }).click();
		await page.getByRole("button", { name: "Dodaj providera" }).click();
		const dialog = page.getByRole("dialog", { name: "Dodaj providera" });
		await dialog.waitFor();
		assert.deepEqual(await dialog.getByRole("radio").allTextContents(), ["oMLX", "LM Studio", "Ollama", "Inny"]);

		await dialog.getByRole("radio", { name: "Ollama" }).click();
		assert.equal(await dialog.getByLabel("Nazwa").inputValue(), "Ollama 2");
		assert.equal(await dialog.getByLabel("Adres").inputValue(), "http://127.0.0.1:11434");
		await dialog.getByLabel("Adres").fill("http://192.0.2.10:11434");
		await dialog.getByRole("button", { name: "Sprawdź" }).click();
		await dialog.getByText("działa, 4 modele").waitFor();

		await dialog.getByRole("button", { name: "Dodaj" }).click();
		await dialog.waitFor({ state: "detached" });
		const added = requests.find((request) => request.name === "providers.add");
		assert.deepEqual(added.input, { kind: "ollama", name: "Ollama 2", baseUrl: "http://192.0.2.10:11434", apiKey: "", canAgentsSendPhotos: false });
		await rowOf(page, "Ollama 2").waitFor();
		assert.equal(await page.getByText("192.0.2.10:11434", { exact: true }).count(), 1);
	});
});

test("the modal asks for an API key only for kinds that take one", async () => {
	await runWithPanel({}, {}, async ({ page }) => {
		await page.getByRole("tab", { name: "Providerzy" }).click();
		await page.getByRole("button", { name: "Dodaj providera" }).click();
		const dialog = page.getByRole("dialog", { name: "Dodaj providera" });
		await dialog.getByRole("radio", { name: "oMLX" }).click();
		assert.equal(await dialog.getByLabel("Klucz API").isVisible(), false);
		await dialog.getByRole("radio", { name: "LM Studio" }).click();
		assert.equal(await dialog.getByLabel("Klucz API").isVisible(), true);
		assert.equal(await dialog.getByLabel("Klucz API").getAttribute("type"), "password");
	});
});

test("the modal says what is wrong with an address, in the modal, and stays open", async () => {
	await runWithPanel({}, {}, async ({ page, namesOf }) => {
		await page.getByRole("tab", { name: "Providerzy" }).click();
		await page.getByRole("button", { name: "Dodaj providera" }).click();
		const dialog = page.getByRole("dialog", { name: "Dodaj providera" });
		await dialog.getByRole("radio", { name: "Inny" }).click();
		await dialog.getByRole("button", { name: "Dodaj" }).click();
		await dialog.getByText(/Podaj adres serwera/).waitFor();
		assert.equal(namesOf().includes("providers.add"), false);

		await dialog.getByLabel("Adres").fill("nie adres");
		await dialog.getByRole("button", { name: "Dodaj" }).click();
		await dialog.getByText(/nie jest adresem.*Sprawdź nazwę i adres, potem spróbuj jeszcze raz\./).waitFor();
		assert.ok(await dialog.isVisible());

		await dialog.getByLabel("Adres").fill("http://127.0.0.1:1234");
		await dialog.getByRole("button", { name: "Sprawdź" }).click();
		await dialog.getByText(/ECONNREFUSED.*Sprawdź adres i czy serwer działa\./).waitFor();
	});
});

test("a pending restart floats a notice, and restarting removes it", async () => {
	await runWithPanel({ isRestartPending: true }, {}, async ({ page, requests }) => {
		const notice = page.getByRole("status");
		await notice.waitFor();
		assert.match(await notice.innerText(), /Nowa wersja routera czeka na restart/);
		await notice.getByRole("button", { name: "Uruchom ponownie" }).click();
		await eventually(() => assert.equal(requests.at(-1).name, "router.restart"));
		await notice.waitFor({ state: "detached" });
	});
});

test("showing the restart notice moves nothing on the page", async () => {
	await runWithPanel({ isRestartPending: true }, {}, async ({ page }) => {
		await page.getByRole("status").waitFor();
		const measure = () =>
			page.evaluate(() => ({
				head: document.querySelector("h2").getBoundingClientRect().top,
				lastRow: [...document.querySelectorAll(".ds-list-row")].at(-1).getBoundingClientRect().top,
				scrollHeight: document.querySelector("main").scrollHeight,
			}));
		const withNotice = await measure();
		await page.getByRole("button", { name: "Uruchom ponownie" }).click();
		await page.getByRole("status").waitFor({ state: "detached" });
		assert.deepEqual(await measure(), withNotice);
	});
});

test("a failed restart says why in the notice and offers to try again", async () => {
	await runWithPanel({ isRestartPending: true, restartFailure: "launchctl: Operation not permitted" }, {}, async ({ page }) => {
		await page.getByRole("button", { name: "Uruchom ponownie" }).click();
		const alert = page.getByRole("alert").filter({ hasText: "Nie udało się uruchomić routera" });
		await alert.waitFor();
		assert.match(await alert.innerText(), /Nie udało się uruchomić routera ponownie: launchctl: Operation not permitted\. Sprawdź ~\/Library\/Logs\/claude-router\.log/);
		assert.equal(await alert.getByRole("button", { name: "Spróbuj ponownie" }).count(), 1);
	});
});

test("the panel refreshes every 60 s while visible, and at once when it becomes visible again", async () => {
	await runWithPanel({}, { clock: true }, async (panel) => {
		const { page } = panel;
		await eventually(() => assert.equal(countRequests(panel, "models.list"), 1));
		await page.clock.runFor(30_000);
		assert.equal(countRequests(panel, "models.list"), 1);
		await page.clock.runFor(31_000);
		await eventually(() => assert.equal(countRequests(panel, "models.list"), 2));

		await page.evaluate(() => window.__setVisibility("hidden"));
		await page.clock.runFor(180_000);
		assert.equal(countRequests(panel, "models.list"), 2, "no refresh while hidden");
		await page.evaluate(() => window.__setVisibility("visible"));
		await eventually(() => assert.equal(countRequests(panel, "models.list"), 3));
	});
});

test("the refresh button reloads the list, and a failed refresh keeps the rows and says what to do", async () => {
	await runWithPanel({}, {}, async (panel) => {
		const { page } = panel;
		await rowOf(page, muse).waitFor();
		await page.getByRole("button", { name: "Odśwież" }).click();
		await eventually(() => assert.equal(countRequests(panel, "models.list"), 2));

		writeFileSync(panel.paths.providerRoutesPath, "{not json");
		await page.getByRole("button", { name: "Odśwież" }).click();
		const alert = page.getByRole("alert").filter({ hasText: "Nie udało się odświeżyć listy" });
		await alert.waitFor();
		assert.match(await alert.innerText(), /Nie udało się odświeżyć listy: .*Naciśnij Odśwież/);
		assert.equal(await rowOf(page, muse).count(), 1);
	});
});

test("the panel follows Orca's light theme", async () => {
	await runWithPanel({}, { theme: "light" }, async ({ page }) => {
		await rowOf(page, muse).waitFor();
		assert.equal(await page.evaluate(() => getComputedStyle(document.body).backgroundColor), "rgb(255, 255, 255)");
	});
});

async function measureLastItemAgainstNotice(page) {
	return page.evaluate(() => {
		const content = document.querySelector("main");
		content.scrollTop = content.scrollHeight;
		const lastItem = content.lastElementChild.lastElementChild ?? content.lastElementChild;
		const notice = document.querySelector(".ds-notice");
		return { lastItemBottom: lastItem.getBoundingClientRect().bottom, noticeTop: notice.getBoundingClientRect().top };
	});
}

test("the last item scrolls clear of the floating notice on every tab, also when the notice is tall", async () => {
	const longFailure = "launchctl: Operation not permitted, and a long explanation that makes the notice wrap over several lines in a narrow panel";
	await runWithPanel({ isRestartPending: true, restartFailure: longFailure }, {}, async ({ page }) => {
		await page.getByRole("status").waitFor();
		for (const tab of ["Modele", "Studio", "Providerzy"]) {
			await page.getByRole("tab", { name: tab }).click();
			const { lastItemBottom, noticeTop } = await measureLastItemAgainstNotice(page);
			assert.ok(lastItemBottom <= noticeTop, `${tab}: the last item ends at ${lastItemBottom}, the notice starts at ${noticeTop}`);
		}
		await page.getByRole("button", { name: "Uruchom ponownie" }).click();
		await page.getByRole("alert").filter({ hasText: "Nie udało się uruchomić routera" }).waitFor();
		for (const tab of ["Modele", "Studio", "Providerzy"]) {
			await page.getByRole("tab", { name: tab }).click();
			const { lastItemBottom, noticeTop } = await measureLastItemAgainstNotice(page);
			assert.ok(lastItemBottom <= noticeTop, `${tab} with the failure notice: the last item ends at ${lastItemBottom}, the notice starts at ${noticeTop}`);
		}
	});
});

test("a row shows the default name, and its ID is in the tooltip of its text, not of its buttons", async () => {
	await runWithPanel({}, {}, async ({ page }) => {
		await rowOf(page, muse).waitFor();
		assert.equal(await rowOf(page, qwen).locator(".ds-list-row__text").getAttribute("title"), qwenId);
		assert.equal(await rowOf(page, lookalike).locator(".ds-list-row__text").getAttribute("title"), lookalikeId);
		assert.equal(await rowOf(page, qwen).getAttribute("title"), null, "a title on the row would also show over the action buttons");
		assert.equal(await rowOf(page, qwen).getByRole("button").first().getAttribute("title"), null);
	});
});

test("a model with a custom name shows it everywhere it is listed, and its ID stays in the tooltip", async () => {
	await runWithPanel({ modelNames: { omlx: { [nemoId]: "Nemo" } } }, {}, async ({ page }) => {
		await rowOf(page, "Nemo").waitFor();
		assert.equal(await rowOf(page, "Nemo").locator(".ds-list-row__text").getAttribute("title"), nemoId);
		assert.equal(await rowOf(page, nemo).count(), 0);
		await pressRowAction(page, "Nemo", "Odepnij");
		await eventually(async () => assert.ok((await listAvailableTitles(page)).includes("Nemo")), "the unpinned row keeps the name");
	});
});

test("a name is stored for one provider only", async () => {
	await runWithPanel({ modelNames: { omlx: { "gemma4:31b": "Gemma" } } }, {}, async ({ page }) => {
		await rowOf(page, gemma).waitFor();
		assert.equal(await rowOf(page, "Gemma").count(), 0);
	});
});

test("renaming opens a dialog filled with the name, shows the ID, and saves the name for the provider and model", async () => {
	await runWithPanel({}, {}, async ({ page, requests, responses }) => {
		await pressRowAction(page, qwen, "Zmień nazwę");
		const dialog = page.getByRole("dialog", { name: "Zmień nazwę modelu" });
		await dialog.waitFor();
		assert.equal(await dialog.getByLabel("Nazwa").inputValue(), qwen);
		assert.equal(await page.evaluate(() => document.activeElement?.getAttribute("class")?.includes("ds-input")), true, "the field has the focus");
		assert.match(await dialog.innerText(), new RegExp(`Żądania nadal używają ID modelu ${qwenId}\\.`));
		assert.equal(await dialog.getByRole("button", { name: "Przywróć domyślną" }).isDisabled(), true, "the name is the default already");

		await dialog.getByLabel("Nazwa").fill("  Qwen duży ");
		assert.equal(await dialog.getByRole("button", { name: "Przywróć domyślną" }).isEnabled(), true);
		await dialog.getByRole("button", { name: "Zapisz" }).click();
		await dialog.waitFor({ state: "detached" });
		assert.deepEqual(requests.find((request) => request.name === "models.rename").input, { providerId: "omlx", model: qwenId, name: "  Qwen duży " });
		assert.deepEqual(responses.find((response) => response.name === "models.rename").output.modelNames, { omlx: { [qwenId]: "Qwen duży" } });
		await rowOf(page, "Qwen duży").waitFor();
		await eventually(async () => assert.equal(await page.evaluate(() => document.activeElement?.getAttribute("aria-label")), "Zmień nazwę", "the focus goes back to the rename button"));
		assert.equal(requests.some((request) => request.name === "haiku.set" || request.name === "models.pin" || request.name === "models.unpin"), false, "a rename touches no route and no picker entry");
	});
});

test("a renamed model keeps its name after the panel loads again", async () => {
	await runWithPanel({}, {}, async ({ page }) => {
		await pressRowAction(page, muse, "Zmień nazwę");
		await page.getByLabel("Nazwa").fill("Glimmer");
		await page.getByRole("button", { name: "Zapisz" }).click();
		await rowOf(page, "Glimmer").waitFor();
		await page.reload();
		await rowOf(page, "Glimmer").waitFor();
		assert.equal(await rowOf(page, muse).count(), 0);
	});
});

test("Reset to default fills the field with the default name, and saving it removes the chosen name", async () => {
	await runWithPanel({ modelNames: { omlx: { [museId]: "Glimmer" } } }, {}, async ({ page, responses }) => {
		await pressRowAction(page, "Glimmer", "Zmień nazwę");
		const dialog = page.getByRole("dialog", { name: "Zmień nazwę modelu" });
		assert.equal(await dialog.getByLabel("Nazwa").inputValue(), "Glimmer");
		await dialog.getByRole("button", { name: "Przywróć domyślną" }).click();
		assert.equal(await dialog.getByLabel("Nazwa").inputValue(), muse);
		assert.equal(await dialog.getByRole("button", { name: "Przywróć domyślną" }).isDisabled(), true);
		await dialog.getByRole("button", { name: "Zapisz" }).click();
		await rowOf(page, muse).waitFor();
		assert.deepEqual(responses.find((response) => response.name === "models.rename").output.modelNames, {});
	});
});

test("an empty name gives the default name back, and Cancel changes nothing", async () => {
	await runWithPanel({ modelNames: { omlx: { [museId]: "Glimmer" } } }, {}, async ({ page, namesOf }) => {
		await pressRowAction(page, "Glimmer", "Zmień nazwę");
		await page.getByLabel("Nazwa").fill("Inna");
		await page.getByRole("button", { name: "Anuluj" }).click();
		await page.getByRole("dialog").waitFor({ state: "detached" });
		assert.equal(namesOf().includes("models.rename"), false);
		await rowOf(page, "Glimmer").waitFor();

		await pressRowAction(page, "Glimmer", "Zmień nazwę");
		await page.getByLabel("Nazwa").fill("   ");
		await page.getByRole("button", { name: "Zapisz" }).click();
		await rowOf(page, muse).waitFor();
	});
});

test("a pinned model its provider no longer offers can still be renamed", async () => {
	await runWithPanel({ pinned: [{ providerId: "omlx", model: "ghost-model" }] }, {}, async ({ page }) => {
		await pressRowAction(page, ghost, "Zmień nazwę");
		await page.getByRole("dialog", { name: "Zmień nazwę modelu" }).waitFor();
	});
});

test("the worker refuses a name for a provider that does not exist and stores nothing", async () => {
	await runWithPanel({}, {}, async ({ page }) => {
		await rowOf(page, muse).waitFor();
		const message = await page.evaluate(() => window.orca.plugin.request("models.rename", { providerId: "gone", model: "m", name: "Name" }).then(() => "answered", (error) => error.message));
		assert.match(message, /nie ma providera gone/);
		const state = await page.evaluate(() => window.orca.plugin.request("models.list"));
		assert.deepEqual(state.modelNames, {});
	});
});

test("a haiku route to a model that is not listed names it by its chosen name and its ID", async () => {
	await runWithPanel({ haikuModel: "ghost-model", modelNames: { omlx: { "ghost-model": "Duch" } } }, {}, async ({ page }) => {
		await page.getByText(/Haiku idzie do Duch \(ghost-model\), którego teraz nie widać na liście/).waitFor();
	});
});

test("removing a provider drops the names chosen for its models and keeps the others", async () => {
	const modelNames = { omlx: { [museId]: "Glimmer" }, ollama: { "gemma4:31b": "Gemma" } };
	await runWithPanel({ modelNames }, {}, async ({ page, responses }) => {
		await page.getByRole("tab", { name: "Providerzy" }).click();
		await pressRowAction(page, "Ollama", "Usuń Ollama");
		await page.getByRole("dialog", { name: "Usunąć Ollama?" }).getByText("Odepnie też z /model: Gemma.").waitFor();
		await page.getByRole("button", { name: "Usuń i odepnij" }).click();
		await eventually(() => assert.deepEqual(responses.find((response) => response.name === "providers.remove").output.modelNames, { omlx: { [museId]: "Glimmer" } }));
	});
});

test("a name that cannot be saved says why in the dialog, which stays open and can try again", async () => {
	await runWithPanel({}, {}, async ({ page }) => {
		await pressRowAction(page, muse, "Zmień nazwę");
		const dialog = page.getByRole("dialog", { name: "Zmień nazwę modelu" });
		await dialog.getByLabel("Nazwa").fill("Glimmer");
		await page.evaluate(() => {
			const request = window.orca.plugin.request;
			window.orca.plugin.request = (name, input) => (name === "models.rename" ? Promise.reject(new Error("storage unavailable")) : request(name, input));
		});
		await dialog.getByRole("button", { name: "Zapisz" }).click();
		await dialog.getByRole("alert").getByText("Nie udało się zapisać nazwy: storage unavailable. Spróbuj jeszcze raz.").waitFor();
		assert.equal(await dialog.getByRole("button", { name: "Zapisz" }).isEnabled(), true);
		assert.equal(await dialog.getByLabel("Nazwa").inputValue(), "Glimmer", "the typed name stays");
	});
});

const getPickerLabels = (paths) => JSON.parse(readFileSync(paths.claudeSettingsPath, "utf8")).modelPicker.options.map((option) => [option.model, option.label]);

test("a pin takes its picker label from the model's chosen name, and a rename and a reset change it", async () => {
	await runWithPanel({ modelNames: { omlx: { [museId]: "Glimmer" } } }, {}, async ({ page, paths }) => {
		await pressRowAction(page, "Glimmer", "Przypnij");
		await eventually(() => assert.deepEqual(getPickerLabels(paths).at(-1), [museId, "Glimmer (oMLX)"]));

		await pressRowAction(page, qwen, "Zmień nazwę");
		const dialog = page.getByRole("dialog", { name: "Zmień nazwę modelu" });
		await dialog.getByLabel("Nazwa").fill("Qwen duży");
		await dialog.getByRole("button", { name: "Zapisz" }).click();
		await dialog.waitFor({ state: "detached" });
		await eventually(() => assert.deepEqual(getPickerLabels(paths)[0], [qwenId, "Qwen duży (oMLX)"]));

		await pressRowAction(page, "Qwen duży", "Zmień nazwę");
		await dialog.getByRole("button", { name: "Przywróć domyślną" }).click();
		await dialog.getByRole("button", { name: "Zapisz" }).click();
		await dialog.waitFor({ state: "detached" });
		await eventually(() => assert.deepEqual(getPickerLabels(paths)[0], [qwenId, "Qwen4 35B (oMLX)"]));
	});
});

const getPhotoChoice = (dialog) => dialog.getByRole("radiogroup", { name: "Zdjęcia od agentów" });
const getChosenPhotoChoice = (dialog) => getPhotoChoice(dialog).getByRole("radio", { checked: true }).textContent();

test("the owner allows photos from agents for one provider with the keyboard, and a changed address takes that back", async () => {
	await runWithPanel(keyScenario, { width: 240 }, async ({ page, responses, paths }) => {
		const dialog = page.getByRole("dialog", { name: "Edytuj providera" });
		const openForm = () => pressRowAction(page, "Studio", "Edytuj Studio");
		const save = async () => {
			await dialog.getByRole("button", { name: "Zapisz" }).click();
			await dialog.waitFor({ state: "detached" });
		};
		const getConsent = () => getStoredProvider(paths, "lmstudio").photoConsentBaseUrl;
		await page.getByRole("tab", { name: "Providerzy" }).click();
		await openForm();
		assert.equal(await getChosenPhotoChoice(dialog), "Odmawiaj");
		assert.equal(await dialog.evaluate((element) => element.scrollWidth <= element.clientWidth), true, "the choice fits a narrow panel");
		await dialog.getByLabel("Klucz API").focus();
		await page.keyboard.press("Tab");
		await page.keyboard.press("ArrowRight");
		assert.equal(await getChosenPhotoChoice(dialog), "Pozwalaj");
		await save();
		assert.equal(getConsent(), "http://192.0.2.10:11434");
		assert.equal(responses.at(-1).output.providers.find(({ id }) => id === "lmstudio").canAgentsSendPhotos, true);

		await openForm();
		assert.equal(await getChosenPhotoChoice(dialog), "Pozwalaj");
		await dialog.getByLabel("Nazwa").fill("Studio");
		await save();
		assert.equal(getConsent(), "http://192.0.2.10:11434", "saving the same address keeps the choice");

		await openForm();
		await dialog.getByLabel("Adres").fill("http://192.0.2.10:11435");
		assert.equal(await getChosenPhotoChoice(dialog), "Odmawiaj");
		await dialog.getByLabel("Klucz API").fill("stored-secret");
		await save();
		assert.equal(getConsent(), undefined);
	});
});

test("the choice about photos from agents shows only for an address away from this computer", async () => {
	await runWithPanel({}, {}, async ({ page, requests }) => {
		await page.getByRole("tab", { name: "Providerzy" }).click();
		await page.getByRole("button", { name: "Dodaj providera" }).click();
		const dialog = page.getByRole("dialog", { name: "Dodaj providera" });
		await dialog.getByRole("radio", { name: "Ollama" }).click();
		for (const [address, isShown] of [["http://127.0.0.1:11434", false], ["http://localhost:1", false], ["studio", false], ["https://studio.example", true], ["http://192.0.2.10:11434", true]]) {
			await dialog.getByLabel("Adres").fill(address);
			assert.equal(await getPhotoChoice(dialog).isVisible(), isShown, address);
		}
		await getPhotoChoice(dialog).getByRole("radio", { name: "Pozwalaj" }).click();
		await dialog.getByRole("radio", { name: "LM Studio" }).click();
		assert.equal(await getChosenPhotoChoice(dialog), "Pozwalaj", "another kind keeps the typed address and the choice made for it");
		await dialog.getByRole("button", { name: "Dodaj" }).click();
		await dialog.waitFor({ state: "detached" });
		assert.equal(requests.find((request) => request.name === "providers.add").input.canAgentsSendPhotos, true);
	});
});
