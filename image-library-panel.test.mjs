import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, rmSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { after } from "node:test";
import { test } from "orca/testing";
import { closeBrowser, eventually, pressTwice, runWithPanel } from "./models-panel-harness.mjs";
import { getProviderRoutes } from "./model-pins.mjs";

after(closeBrowser);

const painterId = "Tiny-Painter-1.0-4bit";
const sketcherId = "Big-Sketcher-2-8bit";
const painter = { providerId: "omlx", model: painterId };
const sketcher = { providerId: "omlx", model: sketcherId };
const pixel = readFileSync(new URL("./assets/icon.png", import.meta.url));
const pinnedPainter = { imageModelIds: [painterId, sketcherId], imageSettings: { pinnedModels: [{ ...painter, steps: 12 }], defaultModel: painter } };
const foxDetails = { ...painter, prompt: "Rudy lis czyta mapę", size: "3840x2160", drawnSize: "2048x1152", seed: 7, steps: 12, seconds: 101 };

const createFile = (day, details) => ({ bytes: pixel, savedAt: new Date(2026, 0, day, 12, 30), details });
const threeImages = {
	"2026-01-03-123000-lis.png": createFile(3, foxDetails),
	"2026-01-02-123000-kot.png": createFile(2, { ...foxDetails, model: sketcherId, prompt: "Czarny kot", size: "1024x1024", drawnSize: undefined }),
	"2026-01-01-123000-stary.png": createFile(1),
};

const buttonOf = (page, name) => page.getByRole("button", { name, exact: true });
const thumbnailOf = (page, name) => page.getByRole("button", { name: `Pokaż obraz: ${name}` });
const listNames = (page) => page.locator(".router-thumbnail").evaluateAll((all) => all.map((one) => one.getAttribute("aria-label").split(": ")[1]));
const getFocusedLabel = (page) => page.evaluate(() => document.activeElement.getAttribute("aria-label") ?? document.activeElement.textContent);
const expectNames = (page, names) => eventually(async () => assert.deepEqual(await listNames(page), names));

const runOnImagesTab = (overrides, options, body) =>
	runWithPanel({ ...pinnedPainter, imageFiles: threeImages, ...overrides }, options, async (panel) => {
		await panel.page.getByRole("tab", { name: "Obrazy" }).click();
		await panel.page.locator(".router-images").waitFor();
		await body(panel);
	});

test("the library shows every image of the folder, also one without details, but no link", async () => {
	await runOnImagesTab({}, {}, async ({ page, imagesDir }) => {
		await expectNames(page, ["lis", "kot", "stary"]);
		await eventually(async () => assert.equal(await page.locator(".router-thumbnail img").count(), 3));
		symlinkSync(join(imagesDir, "2026-01-01-123000-stary.png"), join(imagesDir, "2026-01-05-123000-link.png"));
		rmSync(join(imagesDir, "2026-01-02-123000-kot.png"));
		await buttonOf(page, "Odśwież").click();
		await expectNames(page, ["lis", "stary"]);
		assert.equal(await page.getByRole("alert").count(), 0);
	});
});

test("a search finds words of the description without diacritics, keeps the cursor, and says when nothing fits", async () => {
	await runOnImagesTab({}, {}, async ({ page }) => {
		await expectNames(page, ["lis", "kot", "stary"]);
		const search = page.getByRole("searchbox", { name: "Szukaj w opisach" });
		await search.fill("MAPE lis");
		await expectNames(page, ["lis"]);
		assert.equal(await search.evaluate((input) => input === document.activeElement), true);
		await search.fill("pies");
		await page.getByText("Żaden obraz nie pasuje do „pies”.").waitFor();
		await search.fill("");
		await expectNames(page, ["lis", "kot", "stary"]);
	});
});

test("more images than one batch load on demand, and focus moves to the first new one", async () => {
	const imageFiles = Object.fromEntries(Array.from({ length: 30 }, (_, index) => [`2026-01-01-1200${String(index).padStart(2, "0")}-obraz-${index}.png`, { bytes: pixel, savedAt: new Date(2026, 0, 1, 12, 59 - index) }]));
	await runOnImagesTab({ imageFiles }, {}, async ({ page }) => {
		await eventually(async () => assert.equal(await page.locator(".router-thumbnail").count(), 24));
		await buttonOf(page, "Pokaż więcej (zostało 6)").click();
		await eventually(async () => assert.equal(await page.locator(".router-thumbnail").count(), 30));
		await eventually(async () => assert.equal(await getFocusedLabel(page), "Pokaż obraz: obraz 24"));
		assert.equal(await page.getByRole("button", { name: /Pokaż więcej/ }).isVisible(), false);
	});
});

test("the preview tells everything known about an image, and Escape goes back to its thumbnail", async () => {
	await runOnImagesTab({}, {}, async ({ page, commands, imagesDir }) => {
		await thumbnailOf(page, "lis").click();
		const dialog = page.getByRole("dialog", { name: "lis" });
		await dialog.getByRole("img", { name: "lis" }).waitFor();
		const facts = await dialog.locator("dl").evaluate((list) => Object.fromEntries([...list.querySelectorAll("dt")].map((term) => [term.textContent, term.nextElementSibling.textContent])));
		assert.equal(facts["Opis obrazu"], "Rudy lis czyta mapę");
		assert.deepEqual([facts.Model, facts.Ziarno, facts.Kroki, facts.Czas], ["Tiny Painter 1.0", "7", "12", "101 s"]);
		assert.equal(facts.Rozmiar, "512 × 512", "the pixels of the file win over what was written about it");
		assert.match(facts.Data, /3 sty 2026/);
		await dialog.getByRole("button", { name: "Pokaż w Finderze" }).click();
		await dialog.getByRole("button", { name: "Kopiuj ścieżkę" }).click();
		await dialog.getByText("Ścieżka skopiowana.").waitFor();
		const path = join(imagesDir, "2026-01-03-123000-lis.png");
		assert.deepEqual([commands[0].file, commands[0].args, commands[1].file, commands[1].input], ["/usr/bin/open", ["-R", path], "/usr/bin/pbcopy", path]);
		await page.keyboard.press("Escape");
		await dialog.waitFor({ state: "detached" });
		assert.equal(await getFocusedLabel(page), "Pokaż obraz: lis");
	});
});

test("Use again fills the form with the image's own values and puts the cursor in the description", async () => {
	await runOnImagesTab({}, {}, async ({ page }) => {
		await thumbnailOf(page, "lis").click();
		await buttonOf(page, "Użyj ponownie").click();
		const readForm = () => Promise.all(["Opis obrazu", "Rozmiar", "Ziarno"].map((label) => page.locator(".router-card").first().getByLabel(label, { exact: true }).inputValue()));
		await eventually(async () => assert.deepEqual(await readForm(), ["Rudy lis czyta mapę", "3840x2160", "7"]));
		assert.equal(await page.evaluate(() => document.activeElement.tagName), "TEXTAREA");
		assert.equal(await page.getByText(/nie jest przypięty/).count(), 0);
	});
});

test("Use again with a model that is not pinned keeps the chosen one and says so, and an image without details cannot be used", async () => {
	await runOnImagesTab({}, {}, async ({ page }) => {
		await thumbnailOf(page, "kot").click();
		await buttonOf(page, "Użyj ponownie").click();
		await page.getByText("Ten obraz zrobił Big Sketcher 2, który nie jest przypięty.").waitFor();
		assert.equal(await page.getByLabel("Model", { exact: true }).locator("option:checked").textContent(), "Tiny Painter 1.0");
		await thumbnailOf(page, "stary").click();
		await page.getByText("Ten obraz nie ma zapisanego opisu").waitFor();
		assert.equal(await buttonOf(page, "Użyj ponownie").isDisabled(), true);
	});
});

test("deleting one image asks first, moves it to the Trash and puts focus on the next one", async () => {
	await runOnImagesTab({}, {}, async ({ page, commands, imagesDir, trashDir }) => {
		await thumbnailOf(page, "kot").click();
		await buttonOf(page, "Przenieś do Kosza").click();
		const confirmation = page.getByRole("dialog", { name: "Przenieść 1 obraz do Kosza?" });
		await confirmation.getByRole("button", { name: "Anuluj" }).click();
		assert.deepEqual(commands, []);
		assert.equal(await getFocusedLabel(page), "Przenieś do Kosza");
		await buttonOf(page, "Przenieś do Kosza").click();
		await confirmation.getByRole("button", { name: "Przenieś do Kosza" }).click();
		await expectNames(page, ["lis", "stary"]);
		await eventually(async () => assert.equal(await page.getByRole("dialog").count(), 0));
		await eventually(async () => assert.equal(await getFocusedLabel(page), "Pokaż obraz: stary"));
		assert.deepEqual(readdirSync(trashDir), ["2026-01-02-123000-kot.png"]);
		assert.equal(existsSync(join(imagesDir, "2026-01-02-123000-kot.png")), false);
	});
});

test("several images are chosen and deleted from the keyboard, and Escape ends choosing", async () => {
	await runOnImagesTab({}, {}, async ({ page, trashDir }) => {
		await expectNames(page, ["lis", "kot", "stary"]);
		await buttonOf(page, "Zaznacz").press("Enter");
		assert.equal(await buttonOf(page, "Przenieś do Kosza").isDisabled(), true);
		await page.getByRole("button", { name: "Zaznacz obraz: lis" }).press("Space");
		await page.getByRole("button", { name: "Zaznacz obraz: kot" }).press("Space");
		assert.equal(await page.getByRole("button", { name: "Zaznacz obraz: kot" }).getAttribute("aria-pressed"), "true");
		await page.getByText("Zaznaczone: 2").waitFor();
		await page.keyboard.press("Escape");
		assert.equal(await getFocusedLabel(page), "Zaznacz");
		assert.equal(await page.locator('.router-thumbnail[aria-pressed="true"]').count(), 0);
		await page.keyboard.press("Enter");
		await page.getByRole("button", { name: "Zaznacz obraz: lis" }).press("Space");
		await page.getByRole("button", { name: "Zaznacz obraz: kot" }).press("Space");
		await buttonOf(page, "Przenieś do Kosza").press("Enter");
		await page.getByRole("dialog", { name: "Przenieść 2 obrazy do Kosza?" }).getByRole("button", { name: "Przenieś do Kosza" }).press("Enter");
		await expectNames(page, ["stary"]);
		assert.equal(readdirSync(trashDir).length, 2);
		await buttonOf(page, "Zaznacz").waitFor();
	});
});

test("a selection whose paths fill more than one request goes to the Trash whole", async () => {
	const imageFiles = Object.fromEntries(Array.from({ length: 240 }, (_, index) => [`2026-01-01-120000-${String(index).padStart(3, "0")}-${"x".repeat(200)}.png`, { bytes: pixel, savedAt: new Date(2026, 0, 1, 12, 0, 240 - index) }]));
	await runOnImagesTab({ imageFiles }, {}, async ({ page, trashDir }) => {
		for (let count = 24; count < 240; count += 24) {
			await eventually(async () => assert.equal(await page.locator(".router-thumbnail").count(), count));
			await page.getByRole("button", { name: /^Pokaż więcej/ }).click();
		}
		await eventually(async () => assert.equal(await page.locator(".router-thumbnail").count(), 240));
		await buttonOf(page, "Zaznacz").click();
		await page.evaluate(() => {
			for (let index = 0; index < 240; index += 1) document.querySelectorAll(".router-thumbnail")[index].click();
		});
		await page.getByText("Zaznaczone: 240").waitFor();
		await buttonOf(page, "Przenieś do Kosza").click();
		await page.getByRole("dialog", { name: /Kosza\?/ }).getByRole("button", { name: "Przenieś do Kosza" }).click();
		await eventually(async () => assert.deepEqual([await page.getByRole("alert").allTextContents(), readdirSync(trashDir).length], [[], 240]));
	});
});

test("an image the Trash refuses stays in the library with a message", async () => {
	await runOnImagesTab({ lockedImageNames: ["2026-01-03-123000-lis.png"] }, {}, async ({ page }) => {
		await thumbnailOf(page, "lis").click();
		await buttonOf(page, "Przenieś do Kosza").click();
		await page.getByRole("dialog", { name: /Kosza\?/ }).getByRole("button", { name: "Przenieś do Kosza" }).click();
		await page.getByRole("alert").filter({ hasText: "Nie udało się przenieść do Kosza 1 obrazu." }).waitFor();
		await expectNames(page, ["lis", "kot", "stary"]);
	});
});

const openSizes = async (page) => {
	await buttonOf(page, "Rozmiary obrazów").click();
	return page.getByRole("dialog", { name: "Rozmiary obrazów" });
};
const getSettings = (paths) => getProviderRoutes(paths).imageSettings;
const listSizeTitles = (dialog) => dialog.locator(".ds-list-row__title").allTextContents();

test("a size is added, changed and removed, and the form follows", async () => {
	await runOnImagesTab({}, {}, async ({ page, paths }) => {
		const dialog = await openSizes(page);
		assert.deepEqual(await listSizeTitles(dialog), ["Full HD", "2K", "4K", "Kwadrat", "Pion"]);
		await dialog.getByText("3840 × 2160, powiększany z 2048 × 1152").waitFor();
		await buttonOf(page, "Dodaj rozmiar").click();
		const form = page.getByRole("dialog", { name: "Dodaj rozmiar" });
		await form.getByLabel("Nazwa").fill("Baner");
		await form.getByLabel("Szerokość (px)").fill("1500");
		await form.getByLabel("Wysokość (px)").fill("dużo");
		await page.keyboard.press("Enter");
		await form.getByText("Szerokość i wysokość to liczby całkowite od 1 do 8192.").waitFor();
		assert.equal(await form.getByLabel("Wysokość (px)").evaluate((input) => input === document.activeElement), true);
		await form.getByLabel("Wysokość (px)").fill("500");
		await page.keyboard.press("Enter");
		await form.waitFor({ state: "detached" });
		assert.deepEqual(getSettings(paths).sizes.at(-1), { size: "1500x500", name: "Baner" });

		await pressRowAction(dialog, "Baner", "Zmień Baner");
		const editForm = page.getByRole("dialog", { name: "Zmień rozmiar" });
		await editForm.getByLabel("Szerokość (px)").fill("1920");
		await editForm.getByLabel("Wysokość (px)").fill("1080");
		await buttonOf(editForm, "Zapisz").click();
		await editForm.getByText("rozmiar 1920x1080 już jest na liście").waitFor();
		await editForm.getByLabel("Wysokość (px)").fill("640");
		await buttonOf(editForm, "Zapisz").click();
		await editForm.waitFor({ state: "detached" });
		await eventually(async () => assert.equal(await getFocusedLabel(page), "Zmień Baner"));

		await pressRowAction(dialog, "Baner", "Usuń Baner");
		await eventually(async () => assert.deepEqual(await listSizeTitles(dialog), ["Full HD", "2K", "4K", "Kwadrat", "Pion"]));
		await eventually(async () => assert.equal(await getFocusedLabel(page), "Usuń Pion"));
		await buttonOf(dialog, "Zamknij").click();
		assert.equal(await getFocusedLabel(page), "Rozmiary obrazów");
	});
});

test("removing the default size makes the first one left the default, and the last one stays", async () => {
	const imageSettings = { ...pinnedPainter.imageSettings, sizes: [{ size: "1920x1080" }, { size: "1024x1024" }], defaultSize: "1920x1080" };
	await runOnImagesTab({ imageSettings }, {}, async ({ page, paths }) => {
		const sizeSelect = page.getByLabel("Rozmiar", { exact: true });
		await sizeSelect.selectOption("1024x1024");
		await sizeSelect.selectOption("1920x1080");
		const dialog = await openSizes(page);
		await pressRowAction(dialog, "Full HD", "Usuń Full HD");
		await eventually(() => assert.equal(getSettings(paths).defaultSize, "1024x1024"));
		await eventually(async () => assert.equal(await sizeSelect.inputValue(), "1024x1024"));
		assert.deepEqual(await sizeSelect.locator("option").allTextContents(), ["Kwadrat, 1024 × 1024"], "the removed size is no longer offered, although it was chosen");
		await dialog.getByRole("button", { name: /^Usuń Kwadrat/ }).press("Enter");
		await page.waitForTimeout(100);
		assert.equal(getSettings(paths).sizes.length, 1);
	});
});

/** The actions of a row show, and can be clicked, only while the pointer is over the row. */
async function pressRowAction(container, title, label) {
	const row = container.locator(".ds-list-row").filter({ has: container.page().getByText(title, { exact: true }) });
	await row.hover();
	await row.getByRole("button", { name: label, exact: true }).click();
}

test("a double click on Remove takes one size away, also with the keyboard, and a later click works again", async () => {
	await runOnImagesTab({}, {}, async ({ page, paths }) => {
		const dialog = await openSizes(page);
		const listSizes = () => getSettings(paths).sizes.map(({ size }) => size);
		await pressTwice(page, buttonOf(dialog, "Usuń 2K"));
		assert.deepEqual(listSizes(), ["1920x1080", "3840x2160", "1024x1024", "1080x1920"]);
		await buttonOf(dialog, "Usuń 4K").focus();
		await page.keyboard.press("Enter");
		await eventually(async () => assert.equal(await getFocusedLabel(page), "Usuń Kwadrat"));
		await page.keyboard.press("Enter");
		await page.waitForTimeout(600);
		assert.deepEqual(listSizes(), ["1920x1080", "1024x1024", "1080x1920"]);
		await page.keyboard.press("Enter");
		await eventually(() => assert.deepEqual(listSizes(), ["1920x1080", "1080x1920"]));
	});
});

const sectionOf = (page) => page.locator(".ds-section", { has: page.getByRole("button", { name: /^Modele obrazów/ }) });

test("image models of all providers have their own section, where one is pinned, made the default and unpinned", async () => {
	await runWithPanel({ imageModelIds: [painterId, sketcherId] }, {}, async ({ page, paths }) => {
		const section = sectionOf(page);
		const before = readFileSync(paths.claudeSettingsPath, "utf8");
		const listTitles = () => section.locator(".ds-list-row__title").allTextContents();
		await section.getByText("Przypnij model, a pojawi się w zakładce Obrazy.").waitFor();
		assert.deepEqual(await listTitles(), ["Big Sketcher 2", "Tiny Painter 1.0"]);
		await pressRowAction(section, "Tiny Painter 1.0", "Przypnij");
		await eventually(() => assert.deepEqual(getSettings(paths).defaultModel, painter));
		await eventually(async () => assert.deepEqual(await listTitles(), ["Tiny Painter 1.0", "Big Sketcher 2"]));
		await pressRowAction(section, "Big Sketcher 2", "Przypnij");
		await eventually(() => assert.equal(getSettings(paths).pinnedModels.length, 2));
		await pressRowAction(section, "Big Sketcher 2", "Ustaw jako domyślny");
		await eventually(() => assert.deepEqual(getSettings(paths).defaultModel, sketcher));
		await pressRowAction(section, "Big Sketcher 2", "Odepnij");
		await eventually(() => assert.deepEqual(getSettings(paths).defaultModel, painter));
		assert.equal(readFileSync(paths.claudeSettingsPath, "utf8"), before, "image models never enter the Claude Code model picker");
	});
});

test("a double click on Unpin or Pin changes one image model", async () => {
	const models = ["Alpha-1", "Beta-1", "Gamma-1", "Delta-1"].map((model) => ({ providerId: "omlx", model }));
	const imageSettings = { pinnedModels: models.slice(0, 3), defaultModel: models[0] };
	await runWithPanel({ imageModelIds: models.map(({ model }) => model), imageSettings }, {}, async ({ page, paths }) => {
		const listPinned = () => getSettings(paths).pinnedModels.map(({ model }) => model);
		const buttonIn = (title, name) => buttonOf(sectionOf(page).locator(".ds-list-row", { hasText: title }), name);
		await pressTwice(page, buttonIn("Alpha", "Odepnij"));
		assert.deepEqual(listPinned(), ["Beta-1", "Gamma-1"]);
		await pressTwice(page, buttonIn("Alpha", "Przypnij"));
		assert.deepEqual(listPinned(), ["Beta-1", "Gamma-1", "Alpha-1"]);
	});
});

test("the name and the steps of a pinned image model are changed in one dialog, and a bad number is refused", async () => {
	await runWithPanel(pinnedPainter, {}, async ({ page, paths }) => {
		const section = sectionOf(page);
		await section.getByText("oMLX · 12 kroków").waitFor();
		await pressRowAction(section, "Tiny Painter 1.0", "Nazwa i kroki");
		const dialog = page.getByRole("dialog", { name: "Nazwa i kroki" });
		await dialog.getByLabel("Kroki").fill("dużo");
		await buttonOf(dialog, "Zapisz").click();
		await dialog.getByText("„dużo” nie jest liczbą kroków").waitFor();
		await dialog.getByLabel("Kroki").fill("151");
		await buttonOf(dialog, "Zapisz").click();
		await dialog.getByText("„151” nie jest liczbą kroków: podaj liczbę całkowitą od 1 do 150").waitFor();
		await dialog.getByLabel("Kroki").fill("20");
		await dialog.getByLabel("Nazwa").fill("Malarz");
		await page.keyboard.press("Enter");
		await dialog.waitFor({ state: "detached" });
		await section.getByText("oMLX · 20 kroków").waitFor();
		await section.getByText("Malarz").waitFor();
		assert.deepEqual(getSettings(paths).pinnedModels, [{ ...painter, steps: 20 }]);
		await pressRowAction(section, "Big Sketcher 2", "Zmień nazwę");
		assert.equal(await page.getByRole("dialog").getByLabel("Kroki").count(), 0, "steps belong to pinned models");
	});
});

test("a pinned image model whose provider is down stays in the section with the reason", async () => {
	await runWithPanel({ ...pinnedPainter, isOmlxUp: false }, {}, async ({ page }) => {
		const section = sectionOf(page);
		await section.getByRole("img", { name: /Uruchom oMLX/ }).waitFor();
		assert.deepEqual(await section.locator(".ds-list-row__title").allTextContents(), ["Tiny Painter 1.0"]);
	});
});

test("no dialog or section sticks out of a 240 px panel", async () => {
	await runOnImagesTab({}, { width: 240 }, async ({ page }) => {
		const assertNothingSticksOut = async (what) => {
			const overflowPx = await page.evaluate(() => Math.max(...[document.documentElement, document.querySelector("main"), ...document.querySelectorAll("dialog[open]")].map((one) => one.scrollWidth - one.clientWidth)));
			assert.equal(overflowPx, 0, what);
		};
		await expectNames(page, ["lis", "kot", "stary"]);
		await assertNothingSticksOut("the library");
		await buttonOf(page, "Zaznacz").click();
		await assertNothingSticksOut("choosing");
		await page.keyboard.press("Escape");
		await thumbnailOf(page, "lis").click();
		await page.getByRole("dialog").getByRole("img", { name: "lis" }).waitFor();
		await assertNothingSticksOut("the preview");
		await buttonOf(page, "Przenieś do Kosza").click();
		await assertNothingSticksOut("the confirmation");
		await page.keyboard.press("Escape");
		await page.keyboard.press("Escape");
		await openSizes(page);
		await assertNothingSticksOut("the sizes");
		await buttonOf(page, "Dodaj rozmiar").click();
		await assertNothingSticksOut("a new size");
	});
});

test("a model that only edits can be pinned first and still does not become the default", async () => {
	await runWithPanel({ imageModelIds: [painterId, sketcherId], imageModelTasks: { [painterId]: ["edit"] } }, {}, async ({ page, paths }) => {
		const section = sectionOf(page);
		await pressRowAction(section, "Tiny Painter 1.0", "Przypnij");
		await eventually(() => assert.deepEqual(getSettings(paths).pinnedModels, [{ ...painter, isEditOnly: true }]));
		assert.equal(getSettings(paths).defaultModel, undefined);
		await pressRowAction(section, "Big Sketcher 2", "Przypnij");
		await eventually(() => assert.deepEqual(getSettings(paths).defaultModel, sketcher));
		assert.deepEqual(getSettings(paths).pinnedModels[1], sketcher);
		const star = buttonOf(section.locator(".ds-list-row", { hasText: "Tiny Painter 1.0" }), "Ustaw jako domyślny");
		assert.match(await star.getAttribute("aria-description"), /tylko edytuje zdjęcia/);
	});
});
