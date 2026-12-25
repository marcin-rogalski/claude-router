import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after } from "node:test";
import { test } from "orca/testing";
import { closeBrowser, eventually, pressTwice, runWithPanel } from "./models-panel-harness.mjs";

after(closeBrowser);

const readingRequests = new Set(["language.set", "models.list", "providers.check", "images.getJob", "images.list", "images.listThumbnails", "images.listPhotos", "images.findPreview", "images.showInFinder", "images.copyPath", "studio.getJob", "studio.list", "studio.listVoices", "studio.findPreview", "studio.readSoundPart", "studio.showInFinder", "studio.copyPath", "studio.copyTranscript"]);
const panelsAtOnce = 6;
const pixel = readFileSync(new URL("./assets/icon.png", import.meta.url));

const imageModels = ["Alpha-1", "Beta-1", "Gamma-1"].map((model) => ({ providerId: "omlx", model }));
const details = { ...imageModels[0], prompt: "Rudy lis", size: "1024x1024", seed: 7, steps: 12, seconds: 30 };
const imageFiles = Object.fromEntries(["lis", "kot", "pies", "sowa"].map((name, index) => [`2026-01-0${index + 1}-120000-${name}.png`, { bytes: pixel, savedAt: new Date(2026, 0, index + 1), details }]));
const fullScenario = { imageModelIds: [...imageModels.map(({ model }) => model), "Delta-1"], imageSettings: { pinnedModels: imageModels, defaultModel: imageModels[0] }, imageFiles };

async function generateImage({ model }, { imagesDir }) {
	mkdirSync(imagesDir, { recursive: true });
	const path = join(imagesDir, "2026-01-09-120000-nowy.png");
	writeFileSync(path, pixel);
	return { path, seed: 1, model, provider: "oMLX", seconds: 3 };
}

const waitForCancel = (signal) => new Promise((_resolve, reject) => signal.addEventListener("abort", () => reject(signal.reason)));

const generateForever = (_request, { signal }) => waitForCancel(signal);
const makeMediaForever = (_kindId, _input, { signal }) => waitForCancel(signal);

const press = (page, name) => page.getByRole("button", { name }).first().press("Enter");
const openTab = (page, name) => page.getByRole("tab", { name }).click();

async function openImages(page) {
	await openTab(page, "Studio");
	await eventually(async () => assert.equal(await page.locator(".router-thumbnail img").count(), 4));
}

async function openProviders(page) {
	await openTab(page, "Providerzy");
	await page.getByRole("button", { name: "Usuń Ollama" }).waitFor({ state: "attached" });
}

async function openSizes(page) {
	await openImages(page);
	await press(page, "Rozmiary obrazów");
}

async function fillSize(page) {
	await page.getByRole("textbox", { name: "Nazwa" }).fill("Baner");
	await page.getByLabel("Szerokość (px)").fill("1500");
}

async function generate(page) {
	await openImages(page);
	await page.getByLabel("Opis obrazu").fill("Sowa");
	await press(page, "Generuj obraz");
}

async function selectTwo(page) {
	await openImages(page);
	await press(page, "Zaznacz");
	await press(page, "Zaznacz obraz: lis");
	await press(page, "Zaznacz obraz: kot");
}

/** `labels` names the buttons that count, for a scene that shares the others with another one. */
const scenes = {
	"the models": { open: () => {} },
	"a haiku route to a model that is not listed": { overrides: { haikuModel: "gone" }, labels: ["Przywróć haiku"], open: (page) => page.getByRole("button", { name: "Przywróć haiku" }).waitFor() },
	"the restart notice": { overrides: { isRestartPending: true }, labels: ["Uruchom ponownie"], open: (page) => page.getByRole("button", { name: "Uruchom ponownie" }).waitFor() },
	"the name of a chat model": {
		async open(page) {
			await press(page, "Zmień nazwę");
			await page.getByRole("textbox", { name: "Nazwa" }).fill("Mój model");
		},
	},
	"the name and steps of an image model": {
		// One Save sends both.
		maxChangesByLabel: { Zapisz: 2 },
		async open(page) {
			await press(page, "Nazwa i kroki");
			await page.getByRole("textbox", { name: "Nazwa" }).fill("Malarz");
			await page.getByRole("textbox", { name: "Kroki" }).fill("9");
		},
	},
	"no provider": { overrides: { hasOmlx: false, providers: [], pinned: [], haikuModel: undefined, imageModelIds: [], imageSettings: undefined }, open: () => {} },
	"the providers": { open: openProviders },
	"a new provider": {
		async open(page) {
			await openProviders(page);
			await press(page, "Dodaj providera");
			await page.getByRole("textbox", { name: "Nazwa" }).fill("Studio");
			await page.getByRole("textbox", { name: "Adres" }).fill("http://192.0.2.10:11434");
		},
	},
	"the form of a provider": {
		async open(page) {
			await openProviders(page);
			await press(page, "Edytuj Ollama");
			await page.getByRole("textbox", { name: "Nazwa" }).fill("Studio");
		},
	},
	"the question before a provider goes": {
		async open(page) {
			await openProviders(page);
			await press(page, "Usuń Ollama");
		},
	},
	"the images": {
		async open(page) {
			await openImages(page);
			await page.getByLabel("Opis obrazu").fill("Sowa");
		},
	},
	"an image being made": {
		overrides: { generateImage: generateForever },
		labels: ["Anuluj"],
		async open(page) {
			await generate(page);
			await page.getByText(/Generuję obraz, \d+ s/).waitFor();
			await page.waitForTimeout(600);
		},
	},
	"a finished image": {
		labels: ["Pokaż w Finderze", "Kopiuj ścieżkę", "Nowa wersja", "Generuj obraz"],
		async open(page) {
			await generate(page);
			await page.getByRole("button", { name: "Nowa wersja" }).waitFor();
			await page.waitForTimeout(600);
		},
	},
	"photos to edit": {
		overrides: { imageModelTasks: { "Alpha-1": ["generation", "edit"] } },
		labels: ["Usuń zdjęcie: lis", "Usuń zdjęcie: kot", "Dodaj zdjęcia", "Generuj obraz", "Edytuj obraz: pies"],
		async open(page) {
			await openImages(page);
			for (const name of ["lis", "kot"]) {
				await press(page, `Edytuj obraz: ${name}`);
				await page.getByRole("button", { name: `Usuń zdjęcie: ${name}` }).waitFor();
			}
			await page.getByLabel("Co zmienić").fill("Zima");
			await page.waitForTimeout(600);
		},
	},
	"the preview of an image": {
		async open(page) {
			await openImages(page);
			await press(page, "Pokaż obraz: kot");
			await page.getByRole("dialog").getByRole("img", { name: "kot" }).waitFor();
		},
	},
	"the question before an image goes": {
		async open(page) {
			await openImages(page);
			await press(page, "Pokaż obraz: kot");
			await page.getByRole("dialog").getByRole("img", { name: "kot" }).waitFor();
			await press(page, "Przenieś do Kosza");
		},
	},
	"selected images": { open: selectTwo },
	"the question before selected images go": {
		async open(page) {
			await selectTwo(page);
			await press(page, "Przenieś do Kosza");
		},
	},
	"a speech to generate": {
		overrides: { makeMedia: makeMediaForever },
		labels: ["Generuj mowę"],
		async open(page) {
			await openTab(page, "Studio");
			await openTab(page, "Dźwięk");
			await page.getByLabel("Tekst do przeczytania").fill("Dzień dobry");
		},
	},
	"a recording to choose": {
		labels: ["Wybierz nagranie"],
		async open(page) {
			await openTab(page, "Studio");
			await openTab(page, "Dźwięk");
			await page.getByRole("radio", { name: "Transkrypcja" }).click();
		},
	},
	"the sizes": { open: openSizes },
	"a new size": {
		async open(page) {
			await openSizes(page);
			await press(page, "Dodaj rozmiar");
			await fillSize(page);
			await page.getByLabel("Wysokość (px)").fill("500");
		},
	},
	"the form of a size": {
		async open(page) {
			await openSizes(page);
			await press(page, "Zmień Kwadrat");
			await fillSize(page);
		},
	},
};

/** The buttons in front: of the dialog on top when one is open, else of the whole panel. */
async function findButtons(page) {
	const dialogs = page.locator("dialog[open]");
	const dialogCount = await dialogs.count();
	return (dialogCount === 0 ? page : dialogs.last()).locator("button:visible:enabled");
}

const listLabels = (buttons) => buttons.evaluateAll((all) => all.map((button) => button.getAttribute("aria-label") ?? button.firstChild.textContent.trim()));

function runScene({ overrides, open }, body) {
	return runWithPanel({ ...fullScenario, generateImage, ...overrides }, { height: 1600 }, async (panel) => {
		await eventually(() => assert.ok(panel.responses.some(({ name }) => name === "models.list")));
		await panel.page.waitForTimeout(50);
		await open(panel.page);
		await body(panel, await findButtons(panel.page));
	});
}

async function runAtOnce(tasks) {
	const waiting = [...tasks];
	const runNext = async () => {
		for (let task = waiting.shift(); task; task = waiting.shift()) await task();
	};
	await Promise.all(Array.from({ length: panelsAtOnce }, runNext));
}

for (const [sceneName, scene] of Object.entries(scenes)) {
	test(`a double click on any button changes at most one thing: ${sceneName}`, async () => {
		let labels;
		await runScene(scene, async (_panel, buttons) => (labels = await listLabels(buttons)));
		const countedLabels = scene.labels ?? labels;
		assert.deepEqual(countedLabels.filter((label) => !labels.includes(label)), []);
		assert.ok(countedLabels.length > 0);
		const problems = [];
		await runAtOnce(
			[...labels.entries()]
				.filter(([, label]) => countedLabels.includes(label))
				.map(([index, label]) => () =>
					runScene(scene, async ({ page, responses }, buttons) => {
						assert.deepEqual(await listLabels(buttons), labels);
						const previousCount = responses.length;
						await pressTwice(page, buttons.nth(index));
						const changes = responses.slice(previousCount).filter(({ name }) => !readingRequests.has(name));
						if (changes.length > (scene.maxChangesByLabel?.[label] ?? 1)) problems.push(`${label} (${index}): ${changes.map(({ name }) => name).join(", ")}`);
					}),
				),
		);
		assert.deepEqual(problems, []);
	});
}
