import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after } from "node:test";
import { test } from "orca/testing";
import { closeBrowser, eventually, runWithPanel } from "./models-panel-harness.mjs";

after(closeBrowser);

const icon = readFileSync(new URL("./assets/icon.png", import.meta.url));
const iconSize = `${icon.readUInt32BE(16)} × ${icon.readUInt32BE(20)}`;
const painter = { providerId: "omlx", model: "Tiny-Painter" };
const retoucher = { providerId: "omlx", model: "Photo-Retoucher" };
const remoteRetoucher = { providerId: "ollama", model: "Far-Retoucher" };
const isMac = process.platform === "darwin";

const scenario = {
	imageModelIds: [painter.model, retoucher.model],
	imageModelTasks: { [retoucher.model]: ["generation", "edit"] },
	imageSettings: { pinnedModels: [painter, retoucher], defaultModel: painter },
	imageFiles: {
		"2026-01-02-120000-lis.png": { bytes: icon, savedAt: new Date(2026, 0, 2) },
		"2026-01-01-120000-kot.png": { bytes: icon, savedAt: new Date(2026, 0, 1) },
	},
};

function createPhotosDir() {
	const dir = mkdtempSync(join(tmpdir(), "photos-"));
	const save = (name, bytes = icon) => {
		writeFileSync(join(dir, name), bytes);
		return join(dir, name);
	};
	return { dir, save };
}

function createEditor() {
	const requests = [];
	return {
		requests,
		async generateImage({ prompt, size, model, photoPaths }, { photos, imagesDir }) {
			requests.push({ prompt, size, model, photoPaths, bytes: photos?.map(({ base64 }) => Buffer.from(base64, "base64")) });
			mkdirSync(imagesDir, { recursive: true });
			const path = join(imagesDir, `2026-01-03-12000${requests.length}-zima.png`);
			writeFileSync(path, icon);
			return { path, seed: 5, model, provider: "oMLX", size: "640x640", seconds: 21 };
		},
	};
}

const buttonOf = (page, name) => page.getByRole("button", { name, exact: true });
const promptOf = (page) => page.getByLabel("Co zmienić");
const listOptions = (page, label) => page.getByLabel(label, { exact: true }).locator("option").allTextContents();
const listPhotoNames = (page) => page.locator(".router-photo img").evaluateAll((all) => all.map((picture) => picture.alt));

const runOnImages = (overrides, body, options = {}) =>
	runWithPanel({ ...scenario, ...overrides }, { height: 1400, ...options }, async (panel) => {
		await panel.page.getByRole("tab", { name: "Obrazy" }).click();
		await panel.page.locator(".router-images").waitFor();
		await eventually(async () => assert.notDeepEqual(await panel.page.getByLabel("Model", { exact: true }).locator("option").count(), 0));
		await body(panel);
	});

test("a photo from the disk is edited by a model that can, at the photo's size, and can be left out again", { skip: !isMac }, async () => {
	const { save } = createPhotosDir();
	const [dogPath, owlPath] = [save("pies.png"), save("sowa.png")];
	const { requests, generateImage } = createEditor();
	await runOnImages({ generateImage, chosenPhotoPaths: [dogPath, owlPath] }, async ({ page }) => {
		assert.deepEqual(await listOptions(page, "Model"), ["Tiny Painter", "Photo Retoucher"]);
		await buttonOf(page, "Dodaj zdjęcia").click();
		await eventually(async () => assert.deepEqual(await listPhotoNames(page), ["pies", "sowa"]));
		assert.deepEqual(await listOptions(page, "Model"), ["Photo Retoucher"]);
		assert.equal((await listOptions(page, "Rozmiar"))[0], `Jak zdjęcie, ${iconSize}`);
		await page.waitForTimeout(600);
		await buttonOf(page, "Usuń zdjęcie: sowa").click();
		assert.deepEqual(await listPhotoNames(page), ["pies"]);
		await promptOf(page).fill("Zima");
		await buttonOf(page, "Generuj obraz").click();
		await eventually(() => assert.equal(requests.length, 1));
		assert.deepEqual(requests, [{ prompt: "Zima", size: undefined, model: retoucher.model, photoPaths: [dogPath], bytes: [icon] }]);
		await page.waitForTimeout(600);
		await buttonOf(page, "Usuń zdjęcie: pies").click();
		assert.equal(await page.evaluate(() => document.activeElement.textContent), "Dodaj zdjęcia");
		assert.deepEqual(await listOptions(page, "Model"), ["Tiny Painter", "Photo Retoucher"]);
		assert.equal(await page.getByLabel("Model", { exact: true }).locator("option:checked").textContent(), "Tiny Painter");
		await page.getByLabel("Opis obrazu").waitFor();
	});
});

test("an edit at the photo's size, and its New version, are asked for without a size, in messages Orca accepts", { skip: !isMac }, async () => {
	const { save } = createPhotosDir();
	const dogPath = save("pies.png");
	const { requests, generateImage } = createEditor();
	await runOnImages({ generateImage, chosenPhotoPaths: [dogPath] }, async ({ page, requests: messages }) => {
		await buttonOf(page, "Dodaj zdjęcia").click();
		await eventually(async () => assert.deepEqual(await listPhotoNames(page), ["pies"]));
		assert.equal(await page.getByLabel("Rozmiar", { exact: true }).inputValue(), "");
		await promptOf(page).fill("Zima");
		await buttonOf(page, "Generuj obraz").click();
		await buttonOf(page, "Nowa wersja").click();
		await eventually(() => assert.equal(requests.length, 2));
		const edit = { prompt: "Zima", ...retoucher, photoPaths: [dogPath] };
		assert.deepEqual(messages.filter(({ name }) => name === "images.startJob").map(({ input }) => input), [edit, edit]);
		assert.deepEqual(requests.map(({ size, photoPaths }) => ({ size, photoPaths })), [{ size: undefined, photoPaths: [dogPath] }, { size: undefined, photoPaths: [dogPath] }]);
	});
});

test("Edit on a thumbnail and in the details adds an image of the library", { skip: !isMac }, async () => {
	await runOnImages({}, async ({ page }) => {
		await buttonOf(page, "Edytuj obraz: lis").click();
		await eventually(async () => assert.deepEqual(await listPhotoNames(page), ["lis"]));
		assert.equal(await promptOf(page).evaluate((input) => input === document.activeElement), true);
		await buttonOf(page, "Pokaż obraz: kot").click();
		await page.getByRole("dialog").getByRole("button", { name: "Edytuj", exact: true }).click();
		await eventually(async () => assert.deepEqual(await listPhotoNames(page), ["lis", "kot"]));
		assert.equal(await page.getByRole("dialog").count(), 0);
		assert.equal(await promptOf(page).evaluate((input) => input === document.activeElement), true);
	});
});

test("the details say what an image was made from, and Use again brings the photos back", { skip: !isMac }, async () => {
	const { save } = createPhotosDir();
	const dogPath = save("pies.png");
	const details = { ...retoucher, prompt: "Zima", size: "640x640", seed: 5, photoPaths: [dogPath, "/gone/sowa.png"] };
	const imageFiles = { ...scenario.imageFiles, "2026-01-03-120000-zima.png": { bytes: icon, savedAt: new Date(2026, 0, 3), details } };
	await runOnImages({ imageFiles }, async ({ page }) => {
		await buttonOf(page, "Pokaż obraz: zima").click();
		const source = page.getByRole("dialog").locator("dt", { hasText: "Powstał z" }).locator("+ dd");
		assert.equal(await source.textContent(), "pies, sowa");
		assert.equal(await source.getAttribute("title"), details.photoPaths.join("\n"));
		await page.getByRole("dialog").getByRole("button", { name: "Użyj ponownie" }).click();
		await eventually(async () => assert.deepEqual(await listPhotoNames(page), ["pies"]));
		await page.getByText(/Pominięte.*sowa/).waitFor();
		assert.equal(await page.getByLabel("Rozmiar", { exact: true }).inputValue(), "640x640");
		assert.equal(await page.getByLabel("Model", { exact: true }).locator("option:checked").textContent(), "Photo Retoucher");
	});
});

test("without a pinned model that edits, one sentence leads to the image models, which are marked", { skip: !isMac }, async () => {
	await runOnImages({ imageSettings: { pinnedModels: [painter], defaultModel: painter } }, async ({ page }) => {
		await buttonOf(page, "Edytuj obraz: lis").click();
		await page.getByText(/Żaden przypięty model obrazów nie edytuje zdjęć/).waitFor();
		assert.equal(await buttonOf(page, "Generuj obraz").isDisabled(), true);
		await page.waitForTimeout(600);
		await page.locator(".router-image-blocker button").click();
		assert.equal(await page.evaluate(() => document.activeElement.dataset.focusRow), "section:image-models");
		const rows = await page.locator(".ds-list-row", { hasText: "edytuje zdjęcia" }).allTextContents();
		assert.equal(rows.length, 1);
		assert.match(rows[0], /Photo Retoucher/);
	});
});

test("the panel says when the photos leave this computer, and only then", { skip: !isMac }, async () => {
	const providers = [{ kind: "ollama", name: "Studio", baseUrl: "http://192.0.2.10:11434" }];
	const remoteImageModels = [{ id: remoteRetoucher.model, model_type: "image", tasks: ["edit"] }];
	const imageSettings = { pinnedModels: [retoucher, remoteRetoucher], defaultModel: retoucher };
	await runOnImages({ providers, pinned: [], remoteImageModels, imageSettings }, async ({ page }) => {
		const note = page.getByText(/Zdjęcia opuszczą ten komputer: Studio pod adresem 192\.0\.2\.10:11434.*nie jest szyfrowane/);
		assert.deepEqual(await listOptions(page, "Model"), ["Photo Retoucher"], "a model that only edits makes no new image");
		await buttonOf(page, "Edytuj obraz: lis").click();
		await eventually(async () => assert.equal((await listOptions(page, "Model")).length, 2));
		assert.equal(await note.isVisible(), false);
		await page.getByLabel("Model", { exact: true }).selectOption({ label: "Far Retoucher" });
		assert.equal(await note.isVisible(), true);
	});
});

test("the worker refuses a file the owner never chose, one that is no image, and a link to one", { skip: !isMac }, async () => {
	const { dir, save } = createPhotosDir();
	const secretPath = save("secret.png", "password");
	const unchosenPath = save("unchosen.png");
	symlinkSync(secretPath, join(dir, "link.png"));
	await runOnImages({ chosenPhotoPaths: [join(dir, "link.png")] }, async ({ page, requests, imagesDir }) => {
		await buttonOf(page, "Dodaj zdjęcia").click();
		await page.getByText(/Nie udało się dodać zdjęć/).waitFor();
		symlinkSync(unchosenPath, join(imagesDir, "planted.png"));
		for (const path of [unchosenPath, secretPath, join(dir, "link.png"), join(imagesDir, "planted.png"), join(imagesDir, "..", "x.png"), 7]) {
			const outcome = await page.evaluate((photoPath) => window.__orcaRequest("images.startJob", { prompt: "x", photoPaths: [photoPath] }).then(() => "started", (error) => error.message), path);
			assert.notEqual(outcome, "started", String(path));
			assert.deepEqual(await page.evaluate((photoPath) => window.__orcaRequest("images.listPhotos", { paths: [photoPath] }), path), []);
		}
		assert.equal(requests.filter(({ name }) => name === "images.startJob").length, 6);
	});
});

test("a window left open keeps the form usable and answers when the owner is done", { skip: !isMac }, async () => {
	const { save } = createPhotosDir();
	let choose;
	const chosenPhotoPaths = new Promise((resolve) => (choose = resolve));
	await runOnImages({ chosenPhotoPaths }, async ({ page }) => {
		await buttonOf(page, "Dodaj zdjęcia").click();
		await page.getByText("Wybierz zdjęcia w oknie macOS.").waitFor();
		assert.equal(await buttonOf(page, "Dodaj zdjęcia").isDisabled(), true);
		await page.getByLabel("Opis obrazu").fill("Zima");
		choose([save("pies.png")]);
		await eventually(async () => assert.deepEqual(await listPhotoNames(page), ["pies"]));
		assert.equal(await promptOf(page).inputValue(), "Zima");
	});
});

test("the photos fit a panel of 240 px", { skip: !isMac }, async () => {
	await runOnImages(
		{},
		async ({ page }) => {
			await buttonOf(page, "Edytuj obraz: lis").click();
			await eventually(async () => assert.deepEqual(await listPhotoNames(page), ["lis"]));
			assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 240);
		},
		{ width: 240 },
	);
});

test("photos deleted before the start are named, and nothing is made", { skip: !isMac }, async () => {
	const { save } = createPhotosDir();
	const dogPath = save("pies.png");
	const { requests, generateImage } = createEditor();
	await runOnImages({ generateImage, chosenPhotoPaths: [dogPath] }, async ({ page }) => {
		await buttonOf(page, "Dodaj zdjęcia").click();
		await eventually(async () => assert.deepEqual(await listPhotoNames(page), ["pies"]));
		rmSync(dogPath);
		await promptOf(page).fill("Zima");
		await buttonOf(page, "Generuj obraz").click();
		await page.getByText(/Nie udało się.*pies\.png/).waitFor();
		assert.deepEqual(requests, []);
	});
});

test("a chosen model whose provider stops answering stays chosen, and no photo goes to another provider", { skip: !isMac }, async () => {
	const providers = [{ kind: "ollama", name: "Studio", baseUrl: "http://192.0.2.10:11434" }];
	const remoteImageModels = [{ id: remoteRetoucher.model, model_type: "image", tasks: ["edit"] }];
	const imageSettings = { pinnedModels: [retoucher, remoteRetoucher], defaultModel: retoucher };
	const getChosenModel = (page) => page.getByLabel("Model", { exact: true }).locator("option:checked").textContent();
	await runOnImages({ providers, pinned: [], remoteImageModels, imageSettings }, async ({ page, scenario: running }) => {
		await buttonOf(page, "Edytuj obraz: lis").click();
		await eventually(async () => assert.equal((await listOptions(page, "Model")).length, 2));
		await promptOf(page).fill("Zima");
		running.isOmlxUp = false;
		await page.evaluate(() => {
			window.__setVisibility("hidden");
			window.__setVisibility("visible");
		});
		await page.getByText(/Photo Retoucher jest niedostępny/).waitFor();
		assert.equal(await getChosenModel(page), "Photo Retoucher");
		await page.waitForTimeout(600);
		assert.equal(await buttonOf(page, "Generuj obraz").isDisabled(), true);
		await page.getByLabel("Model", { exact: true }).selectOption({ label: "Far Retoucher" });
		assert.equal(await buttonOf(page, "Generuj obraz").isEnabled(), true);
		await page.getByRole("status").filter({ hasText: "Zdjęcia opuszczą ten komputer" }).waitFor();
	});
});

test("while the window is open no image starts and the button keeps the focus, also after it is cancelled", { skip: !isMac }, async () => {
	let finishChoice;
	const chosenPhotoPaths = new Promise((resolve) => (finishChoice = resolve));
	await runOnImages({ chosenPhotoPaths }, async ({ page, requests }) => {
		await page.getByLabel("Opis obrazu").fill("Zima");
		const addButton = buttonOf(page, "Dodaj zdjęcia");
		const hasFocus = () => addButton.evaluate((button) => button === document.activeElement);
		await addButton.focus();
		await page.keyboard.press("Enter");
		await page.waitForTimeout(700);
		assert.equal(await buttonOf(page, "Generuj obraz").isDisabled(), true);
		assert.deepEqual([await addButton.isDisabled(), await hasFocus()], [true, true]);
		await page.keyboard.press("Enter");
		finishChoice([]);
		await eventually(async () => assert.equal(await buttonOf(page, "Generuj obraz").isEnabled(), true));
		await page.waitForTimeout(600);
		assert.deepEqual([await addButton.isEnabled(), await hasFocus()], [true, true]);
		assert.equal(requests.filter(({ name }) => name === "images.choosePhotos").length, 1);
	});
});
