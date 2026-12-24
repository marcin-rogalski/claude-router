import assert from "node:assert/strict";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { after } from "node:test";
import { test } from "orca/testing";
import { closeBrowser, eventually, runWithPanel } from "./models-panel-harness.mjs";
import { getProviderRoutes } from "./model-pins.mjs";

after(closeBrowser);

const painterId = "Tiny-Painter-1.0-4bit";
const sketcherId = "Big-Sketcher-2-8bit";
const pixel = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
const foxFile = "2026-01-02-120000-rudy-lis.png";
const oneModel = { imageModelIds: [painterId], imageDefaults: { providerId: "omlx", model: painterId, size: "1024x1024", steps: 12 } };

function saveImage(imagesDir, name) {
	mkdirSync(imagesDir, { recursive: true });
	writeFileSync(join(imagesDir, name), pixel);
	return join(imagesDir, name);
}

function createGenerator() {
	const requests = [];
	return {
		requests,
		async generateImage(request, { imagesDir }) {
			requests.push(request);
			const path = saveImage(imagesDir, `2026-01-03-12000${requests.length}-pies.png`);
			return { path, seed: request.seed ?? 40 + requests.length, model: painterId, provider: "oMLX", seconds: 33 };
		},
	};
}

const generateUntilAborted = (_request, { signal }) => new Promise((_resolve, reject) => signal.addEventListener("abort", () => reject(signal.reason)));

const promptOf = (page) => page.getByLabel("Opis obrazu");
const seedOf = (page) => page.getByLabel("Ziarno");
const buttonOf = (page, name) => page.getByRole("button", { name, exact: true });
const thumbnailOf = (page, name) => page.getByRole("button", { name: `Pokaż obraz: ${name}` });
const listPosts = (panel) => panel.requests.filter(({ name }) => name === "images.startJob").map(({ input }) => input);

async function pressEnterTwice(page, name) {
	await buttonOf(page, name).focus();
	await page.keyboard.press("Enter");
	await page.keyboard.press("Enter");
}

async function openImagesTab(page) {
	await page.getByRole("tab", { name: "Obrazy" }).click();
	await page.locator(".router-images").waitFor();
}

async function generate(page, prompt = "Pies na unicyklu") {
	await promptOf(page).fill(prompt);
	await buttonOf(page, "Generuj obraz").click();
}

const runOnImagesTab = (overrides, options, body) =>
	runWithPanel({ ...oneModel, ...overrides }, options, async (panel) => {
		await openImagesTab(panel.page);
		await body(panel);
	});

test("an image shows its seed and time, joins the recent images, and is asked for with the form's values", async () => {
	const { requests, generateImage } = createGenerator();
	await runOnImagesTab({ generateImage, imageFiles: { [foxFile]: { bytes: pixel, savedAt: new Date(2026, 0, 2) } } }, {}, async ({ page }) => {
		assert.deepEqual(await page.getByRole("tab").allTextContents(), ["Modele", "Obrazy", "Providerzy"]);
		await thumbnailOf(page, "rudy lis").waitFor();
		assert.equal(await page.locator(".router-image-model").innerText(), "Tiny Painter 1.0", "the friendly name, without the quantisation");
		await seedOf(page).fill("7");
		await page.getByLabel("Rozmiar").selectOption("1536x1024");
		await generate(page);
		await page.getByText("Ziarno 7, 33 s").waitFor();
		assert.deepEqual(requests, [{ prompt: "Pies na unicyklu", size: "1536x1024", seed: 7 }]);
		await page.getByRole("img", { name: "pies" }).waitFor();
		await eventually(async () => assert.deepEqual(await page.locator(".router-thumbnail").evaluateAll((all) => all.map((one) => one.title)), ["pies", "rudy lis"]));
		assert.equal(await thumbnailOf(page, "pies").getAttribute("aria-pressed"), "true");
	});
});

test("an empty seed is left to the router, and New version repeats the prompt with a new seed", async () => {
	const { requests, generateImage } = createGenerator();
	await runOnImagesTab({ generateImage }, {}, async ({ page }) => {
		await seedOf(page).fill("7");
		await generate(page);
		await page.getByText("Ziarno 7, 33 s").waitFor();
		await promptOf(page).fill("Zupełnie inny opis");
		await buttonOf(page, "Nowa wersja").click();
		await page.getByText("Ziarno 42, 33 s").waitFor();
		assert.equal(requests[1].prompt, "Pies na unicyklu", "the prompt of the shown image, not the one being typed");
		assert.equal(requests[1].seed, undefined);
	});
});

test("a running image counts seconds and says it survives closing the panel, and after a minute that it waits longer", async () => {
	await runOnImagesTab({ generateImage: generateUntilAborted }, { clock: true }, async ({ page, imageJob }) => {
		await generate(page);
		await page.getByText("Generuję obraz, 0 s").waitFor();
		await page.getByText("Możesz zamknąć panel. Obraz i tak się zapisze.").waitFor();
		assert.equal(await buttonOf(page, "Generuj obraz").isVisible(), false);
		const runningJob = imageJob.getState();
		for (const [seconds, text] of [[5, "Generuję obraz, 5 s"], [65, "Czekam na obraz, 65 s"]]) {
			imageJob.getState = () => ({ ...runningJob, elapsedMs: seconds * 1000 });
			await page.clock.runFor(1000);
			await page.getByText(text).waitFor();
		}
		await page.getByText("Trwa dłużej niż zwykle.").waitFor();
	});
});

test("Cancel stops the job in the router and says that oMLX may still keep the GPU busy", async () => {
	await runOnImagesTab({ generateImage: generateUntilAborted }, {}, async ({ page, imageJob, imagesDir }) => {
		await generate(page);
		await buttonOf(page, "Anuluj").click();
		await page.getByText("oMLX kończy jednak obraz, który już zaczął, więc GPU może być zajęte jeszcze do około 30 s.").waitFor();
		assert.equal(imageJob.getState().phase, "cancelled");
		assert.equal(await promptOf(page).inputValue(), "Pies na unicyklu");
		await buttonOf(page, "Generuj obraz").waitFor();
		assert.equal(await page.locator(".router-thumbnail").count(), 0, `nothing in ${basename(imagesDir)}`);
	});
});

test("a double click starts one image, and a double Enter does too", async () => {
	for (const press of [(page) => buttonOf(page, "Generuj obraz").dblclick(), (page) => pressEnterTwice(page, "Generuj obraz")]) {
		await runOnImagesTab({ generateImage: generateUntilAborted }, {}, async ({ page, imageJob, namesOf }) => {
			await promptOf(page).fill("Pies");
			await press(page);
			await page.getByText(/Generuję obraz, \d+ s/).waitFor();
			await page.waitForTimeout(300);
			assert.equal(imageJob.getState().phase, "running");
			assert.equal(namesOf().includes("images.cancelJob"), false);
			await buttonOf(page, "Anuluj").click();
			await page.getByText("Anulowano").waitFor();
		});
	}
});

test("a double click on Cancel does not start the next image", async () => {
	await runOnImagesTab({ generateImage: generateUntilAborted }, {}, async (panel) => {
		const { page } = panel;
		await generate(page);
		await buttonOf(page, "Anuluj").click({ clickCount: 2, delay: 60 });
		await page.getByText("Anulowano").waitFor();
		await page.waitForTimeout(300);
		assert.equal(listPosts(panel).length, 1);
	});
});

test("a failed image shows the provider's own message and keeps the prompt", async () => {
	const generateImage = async () => {
		throw new Error("oMLX refused the request: size area must not exceed 4194304 pixels");
	};
	await runOnImagesTab({ generateImage }, {}, async ({ page }) => {
		await generate(page);
		await page.getByText("Nie udało się wygenerować obrazu: oMLX refused the request: size area must not exceed 4194304 pixels").waitFor();
		assert.equal(await promptOf(page).inputValue(), "Pies na unicyklu");
		await eventually(async () => assert.equal(await buttonOf(page, "Generuj obraz").isEnabled(), true));
	});
});

test("a failure the router names is told in the panel's language, with the provider's own detail", async () => {
	const failures = [
		[{ code: "outOfMemory", params: { provider: "oMLX", seconds: 300, detail: "Waited 300 s" } }, "Nie udało się wygenerować obrazu: oMLX nie dostał pamięci na model obrazów przez 300 s: Waited 300 s"],
		[{ code: "invalidImageSize", params: { text: "big" } }, "Nie udało się wygenerować obrazu: „big” nie jest rozmiarem obrazu"],
		[{ code: "somethingNew", params: {} }, "Nie udało się wygenerować obrazu: written for agents"],
	];
	for (const [failure, text] of failures) {
		const generateImage = async () => {
			throw Object.assign(new Error("written for agents"), failure);
		};
		await runOnImagesTab({ generateImage }, {}, async ({ page }) => {
			await generate(page);
			await page.getByText(text).waitFor();
		});
	}
});

test("a panel opened again has the size and seed the image was asked for", async () => {
	await runOnImagesTab({ generateImage: generateUntilAborted }, {}, async ({ page }) => {
		await page.getByLabel("Rozmiar").selectOption("1536x1024");
		await seedOf(page).fill("7");
		await generate(page);
		await buttonOf(page, "Anuluj").waitFor();
		await page.reload();
		await openImagesTab(page);
		await buttonOf(page, "Anuluj").waitFor();
		assert.deepEqual([await promptOf(page).inputValue(), await page.getByLabel("Rozmiar").inputValue(), await seedOf(page).inputValue()], ["Pies na unicyklu", "1536x1024", "7"]);
	});
});

test("a panel opened again after an image of the default size still follows a new default", async () => {
	const { generateImage } = createGenerator();
	await runOnImagesTab({ generateImage }, {}, async ({ page }) => {
		await generate(page);
		await page.getByText("Ziarno 41, 33 s").waitFor();
		await page.reload();
		await openImagesTab(page);
		await page.getByText("Ziarno 41, 33 s").waitFor();
		await page.getByRole("tab", { name: "Providerzy" }).click();
		await page.getByLabel("Domyślny rozmiar").selectOption("1344x768");
		await openImagesTab(page);
		await eventually(async () => assert.equal(await page.getByLabel("Rozmiar").inputValue(), "1344x768"));
	});
});

test("a panel opened again shows the image that was running, and then its result", async () => {
	let finish;
	const generateImage = (_request, { imagesDir }) => new Promise((resolve) => (finish = () => resolve({ path: saveImage(imagesDir, "2026-01-03-120000-pies.png"), seed: 5, model: painterId, provider: "oMLX", seconds: 31 })));
	await runOnImagesTab({ generateImage }, {}, async ({ page }) => {
		await generate(page);
		await page.getByText(/Generuję obraz, \d+ s/).waitFor();
		await page.reload();
		await openImagesTab(page);
		await page.getByText(/Generuję obraz, \d+ s/).waitFor();
		assert.equal(await promptOf(page).inputValue(), "Pies na unicyklu");
		finish();
		await page.getByText("Ziarno 5, 31 s").waitFor();
		await page.reload();
		await openImagesTab(page);
		await page.getByText("Ziarno 5, 31 s").waitFor();
	});
});

test("an image that another panel started is shown instead of only refusing the second one", async () => {
	await runOnImagesTab({ generateImage: generateUntilAborted }, {}, async ({ page, imageJob }) => {
		await buttonOf(page, "Generuj obraz").waitFor();
		imageJob.start({ prompt: "Obraz z innego okna" });
		await generate(page);
		await page.getByText(/Generuję obraz, \d+ s/).waitFor();
		assert.equal(imageJob.getState().prompt, "Obraz z innego okna");
	});
});

test("a router that restarted during an image leads to a plain message that the image is lost", async () => {
	await runOnImagesTab({ generateImage: generateUntilAborted }, {}, async ({ page, imageJob }) => {
		await generate(page);
		await page.getByText(/Generuję obraz, \d+ s/).waitFor();
		imageJob.getState = () => ({ phase: "idle" });
		await page.getByText("więc obraz przepadł").waitFor();
		assert.equal(await buttonOf(page, "Generuj obraz").isVisible(), true);
	});
});

test("while a new router waits for its restart, the prompt goes nowhere", async () => {
	await runOnImagesTab({ isRestartPending: true, generateImage: generateUntilAborted }, {}, async ({ page, fetched, imageJob }) => {
		await generate(page);
		await page.getByText("Nie udało się wygenerować obrazu: czeka nowa wersja routera. Najpierw uruchom router ponownie").waitFor();
		assert.deepEqual(fetched.filter(({ url }) => url.includes(":8098")), []);
		assert.equal(imageJob.getState().phase, "idle");
	});
});

test("restarting the router from the notice clears what the old router said", async () => {
	await runOnImagesTab({ isRestartPending: true }, {}, async ({ page }) => {
		await page.getByText("Nie wiem, co robi router").waitFor();
		await buttonOf(page, "Uruchom ponownie").click();
		await page.getByText("Nie wiem, co robi router").waitFor({ state: "detached", timeout: 5000 });
	});
	await runOnImagesTab({ isRestartPending: true }, {}, async ({ page }) => {
		await generate(page);
		await page.getByText("Nie udało się wygenerować obrazu").waitFor();
		await buttonOf(page, "Uruchom ponownie").click();
		await page.getByText("Nie udało się wygenerować obrazu").waitFor({ state: "detached", timeout: 5000 });
	});
});

test("a router that does not answer is named, and Try again asks it once more", async () => {
	await runOnImagesTab({ isRouterUp: false }, {}, async ({ page, scenario }) => {
		await page.getByText("Nie wiem, co robi router: router nie odpowiada (ECONNREFUSED)").waitFor();
		scenario.isRouterUp = true;
		await buttonOf(page, "Spróbuj ponownie").click();
		await page.getByText("Nie wiem, co robi router").waitFor({ state: "detached" });
	});
});

test("when only the list of chat models fails, images still work and each tab says what is wrong", async () => {
	const { generateImage } = createGenerator();
	await runOnImagesTab({ generateImage, isOmlxAdminUp: false }, {}, async ({ page }) => {
		await generate(page);
		await page.getByText("Ziarno 41, 33 s").waitFor();
		await page.getByRole("tab", { name: "Providerzy" }).click();
		await page.getByRole("img", { name: /nie da się odfiltrować modeli pomocniczych.*Modele obrazów działają/ }).waitFor();
		await page.getByLabel("Domyślny model obrazów").waitFor();
		assert.equal(await page.getByText("0 modeli").count(), 0);
		await page.getByRole("tab", { name: "Modele" }).click();
		await page.getByRole("button", { name: /^oMLX\s*brak listy modeli czatu$/ }).waitFor();
		assert.equal(await page.getByText("nie podaje już tego modelu").count(), 0, "a pinned model is not reported as gone");
	});
});

const blockers = [
	{
		name: "no provider with images",
		scenario: { imageModelIds: [], imageDefaults: undefined, providers: [], pinned: [] },
		text: "Żaden provider nie generuje obrazów.",
		button: "Dodaj providera",
		isFormVisible: false,
	},
	{ name: "a provider that is down", scenario: { imageDefaults: undefined, isOmlxUp: false, providers: [], pinned: [] }, text: "Nie odpowiada: oMLX.", button: "Otwórz Providerów", isFormVisible: true },
	{ name: "two models and no default", scenario: { imageModelIds: [painterId, sketcherId], imageDefaults: undefined }, text: "Jest kilka modeli obrazów i żaden nie jest domyślny.", button: "Otwórz Providerów", isFormVisible: true },
	{ name: "a default model that is gone", scenario: { imageModelIds: [sketcherId] }, text: "Domyślny model obrazów Tiny Painter 1.0 jest niedostępny.", button: "Otwórz Providerów", isFormVisible: true },
];

for (const { name, scenario, text, button, isFormVisible } of blockers) {
	test(`${name}: the tab says so, offers the way out and does not generate`, async () => {
		await runOnImagesTab(scenario, {}, async ({ page }) => {
			await page.getByText(text).waitFor();
			assert.equal(await promptOf(page).isVisible(), isFormVisible);
			if (isFormVisible) assert.equal(await buttonOf(page, "Generuj obraz").isDisabled(), true);
			await buttonOf(page, button).click();
			if (isFormVisible) assert.equal(await page.getByRole("tab", { name: "Providerzy" }).getAttribute("aria-selected"), "true");
			else await page.getByRole("dialog").waitFor();
		});
	});
}

test("the cards keep their distance when there is no message between them", async () => {
	await runOnImagesTab({}, {}, async ({ page }) => {
		await page.getByText("Nie ma jeszcze obrazów.").waitFor();
		const gapPx = await page.evaluate(() => document.querySelector(".router-image-recent").getBoundingClientRect().top - document.querySelector(".router-card").getBoundingClientRect().bottom);
		assert.equal(gapPx, 12);
	});
});

test("an image deleted from the folder says so, and Finder and Copy path go away", async () => {
	const { generateImage } = createGenerator();
	await runOnImagesTab({ generateImage }, {}, async ({ page, imagesDir }) => {
		await generate(page);
		await page.getByRole("img", { name: "pies" }).waitFor();
		rmSync(join(imagesDir, "2026-01-03-120001-pies.png"));
		await buttonOf(page, "Odśwież").click();
		await page.getByText("Tego pliku nie ma już w folderze.").waitFor();
		assert.equal(await buttonOf(page, "Pokaż w Finderze").count(), 0);
		assert.equal(await buttonOf(page, "Kopiuj ścieżkę").count(), 0);
		assert.equal(await buttonOf(page, "Nowa wersja").count(), 1);
		await page.getByText("Nie ma jeszcze obrazów.").waitFor();
	});
});

test("Copy path on an image deleted a moment ago fails with the reason and copies nothing", async () => {
	await runOnImagesTab({ imageFiles: { [foxFile]: { bytes: pixel, savedAt: new Date(2026, 0, 2) } } }, {}, async ({ page, imagesDir, commands }) => {
		await thumbnailOf(page, "rudy lis").click();
		await page.getByRole("img", { name: "rudy lis" }).waitFor();
		rmSync(join(imagesDir, foxFile));
		await buttonOf(page, "Kopiuj ścieżkę").click();
		await page.getByText("Tego pliku nie ma już w folderze.").first().waitFor();
		assert.deepEqual(commands, []);
	});
});

test("an older image opens from the recent ones, and Finder and Copy path get its path", async () => {
	await runOnImagesTab({ imageFiles: { [foxFile]: { bytes: pixel, savedAt: new Date(2026, 0, 2) } } }, {}, async ({ page, imagesDir, commands }) => {
		await thumbnailOf(page, "rudy lis").click();
		await page.getByRole("img", { name: "rudy lis" }).waitFor();
		assert.equal(await buttonOf(page, "Nowa wersja").count(), 0, "nobody knows the prompt of an older image");
		await buttonOf(page, "Pokaż w Finderze").click();
		await buttonOf(page, "Kopiuj ścieżkę").click();
		await page.getByText("Ścieżka skopiowana.").waitFor();
		const path = join(imagesDir, foxFile);
		assert.deepEqual(commands[0].args, ["-R", path]);
		assert.equal(commands[0].file, "/usr/bin/open");
		assert.equal(commands[1].file, "/usr/bin/pbcopy");
		assert.equal(commands[1].input, path);
	});
});

test("the worker refuses every path outside the images folder", async () => {
	await runOnImagesTab({}, {}, async ({ page, imagesDir, commands, paths }) => {
		const attempts = [paths.claudeSettingsPath, join(dirname(imagesDir), "private.png"), `${imagesDir}/../private.png`, join(imagesDir, "notes.txt"), 7];
		for (const path of attempts) {
			for (const name of ["images.findPreview", "images.showInFinder", "images.copyPath"]) {
				const refusal = await page.evaluate(([request, input]) => window.orca.plugin.request(request, input).then(() => "accepted", (error) => error.message), [name, { path }]);
				assert.match(refusal, /obrazu nie ma w/, `${name} ${path}`);
			}
		}
		assert.deepEqual(commands, []);
	});
});

test("a very long prompt scrolls inside its field, and over the limit it is refused before it is sent", async () => {
	const { generateImage } = createGenerator();
	await runOnImagesTab({ generateImage }, {}, async (panel) => {
		const { page } = panel;
		await generate(page, "ż".repeat(10_001));
		await page.getByText(/Opis ma 10\s001 znaków, a limit to 10\s000/).waitFor();
		assert.equal(await promptOf(page).getAttribute("aria-invalid"), "true");
		assert.deepEqual(listPosts(panel), []);
		await generate(page, "ż".repeat(10_000));
		await page.getByText("Ziarno 41, 33 s").waitFor();
		assert.equal(listPosts(panel).length, 1);
		const { height, overflowPx } = await page.evaluate(() => {
			const main = document.querySelector("main");
			return { height: document.querySelector("textarea").getBoundingClientRect().height, overflowPx: main.scrollWidth - main.clientWidth };
		});
		assert.ok(height <= 0.4 * 560, `the field is ${height} px high`);
		assert.equal(overflowPx, 0);
	});
});

test("a missing prompt or a bad seed is explained at the form and moves focus to the field", async () => {
	await runOnImagesTab({}, {}, async (panel) => {
		const { page } = panel;
		await buttonOf(page, "Generuj obraz").click();
		await page.getByText("Najpierw opisz obraz.").waitFor();
		assert.equal(await promptOf(page).evaluate((field) => field === document.activeElement), true);
		for (const seed of ["-1", "1.5", "abc", "2147483648"]) {
			await seedOf(page).fill(seed);
			await generate(page);
			await page.getByText("Ziarno to liczba całkowita").waitFor();
			assert.equal(await seedOf(page).evaluate((field) => field === document.activeElement), true, seed);
		}
		assert.deepEqual(listPosts(panel), []);
	});
});

test("a refresh leaves the prompt being typed and the cursor alone", async () => {
	await runOnImagesTab({}, {}, async (panel) => {
		const { page } = panel;
		await promptOf(page).fill("Pies na");
		await promptOf(page).press("ArrowLeft");
		const countLists = () => panel.namesOf().filter((name) => name === "images.listRecent").length;
		const before = countLists();
		await page.evaluate(() => {
			window.__setVisibility("hidden");
			window.__setVisibility("visible");
		});
		await eventually(() => assert.ok(countLists() > before));
		await page.waitForTimeout(100);
		assert.deepEqual(await promptOf(page).evaluate((field) => [field.value, field.selectionStart, field === document.activeElement]), ["Pies na", 6, true]);
	});
});

test("a refresh that fails, and the one that works again, leave the prompt being typed alone", async () => {
	await runOnImagesTab({}, {}, async ({ page, paths }) => {
		await promptOf(page).fill("Pies na");
		await promptOf(page).press("ArrowLeft");
		const refresh = () =>
			page.evaluate(() => {
				window.__setVisibility("hidden");
				window.__setVisibility("visible");
			});
		const getTyping = () => promptOf(page).evaluate((field) => [field.value, field.selectionStart, field === document.activeElement]);
		const failure = page.locator("main").getByRole("alert").filter({ hasText: "Nie udało się odświeżyć listy" });
		writeFileSync(paths.claudeSettingsPath, "{");
		await refresh();
		await failure.waitFor();
		assert.deepEqual(await getTyping(), ["Pies na", 6, true]);
		writeFileSync(paths.claudeSettingsPath, "{}\n");
		await refresh();
		await failure.waitFor({ state: "detached" });
		assert.deepEqual(await getTyping(), ["Pies na", 6, true]);
	});
});

test("the whole way from the prompt to the path works from the keyboard", async () => {
	const { generateImage } = createGenerator();
	let release;
	const waiting = new Promise((resolve) => (release = resolve));
	const generateLater = async (request, context) => {
		await waiting;
		return generateImage(request, context);
	};
	await runOnImagesTab({ generateImage: generateLater }, {}, async ({ page, commands }) => {
		const getFocusedText = () => page.evaluate(() => document.activeElement.textContent);
		await promptOf(page).focus();
		await page.keyboard.type("Pies");
		for (let press = 0; press < 3; press += 1) await page.keyboard.press("Tab");
		assert.equal(await getFocusedText(), "Generuj obraz");
		await page.keyboard.press("Enter");
		await eventually(async () => assert.equal(await getFocusedText(), "Anuluj"));
		release();
		await page.getByText("Ziarno 41, 33 s").waitFor();
		assert.equal(await getFocusedText(), "Generuj obraz", "focus moves on when Cancel goes away");
		await page.keyboard.press("Tab");
		await page.keyboard.press("Tab");
		assert.equal(await getFocusedText(), "Kopiuj ścieżkę");
		await page.keyboard.press("Enter");
		await eventually(() => assert.equal(commands.length, 1));
	});
});

test("each provider shows what it can do, and the one with images saves its defaults", async () => {
	await runWithPanel({ ...oneModel, imageModelIds: [painterId, sketcherId] }, {}, async ({ page, paths }) => {
		await page.getByRole("tab", { name: "Providerzy" }).click();
		await page.getByLabel("Kroki").waitFor();
		const getDefaults = () => getProviderRoutes(paths).imageDefaults;
		assert.deepEqual(await page.locator(".router-provider-details__badges").evaluateAll((all) => all.map((one) => [...one.children].map((badge) => badge.textContent))), [["Czat", "Obrazy"], ["Czat"]]);
		assert.equal(await page.getByText("Ten provider nie generuje obrazów.").count(), 1);
		assert.deepEqual(await page.getByLabel("Domyślny model obrazów").locator("option").allTextContents(), ["Big Sketcher 2", "Tiny Painter 1.0"]);

		await page.getByLabel("Kroki").fill("20");
		await page.getByLabel("Kroki").press("Enter");
		await eventually(() => assert.deepEqual(getDefaults(), { providerId: "omlx", model: painterId, size: "1024x1024", steps: 20 }));
		await page.getByLabel("Domyślny rozmiar").selectOption("1536x1024");
		await eventually(() => assert.equal(getDefaults().size, "1536x1024"));

		await page.getByLabel("Kroki").fill("dużo");
		await page.getByLabel("Kroki").press("Enter");
		await page.getByText(/dużo/).waitFor();
		assert.equal(getDefaults().steps, 20, "a bad value is refused and the saved one stays");

		await page.getByLabel("Domyślny model obrazów").selectOption(sketcherId);
		await eventually(() => assert.deepEqual(getDefaults(), { providerId: "omlx", model: sketcherId }));
	});
});

test("choosing a default among two models unblocks the images tab", async () => {
	await runWithPanel({ imageModelIds: [painterId, sketcherId] }, {}, async ({ page }) => {
		await page.getByRole("tab", { name: "Providerzy" }).click();
		await page.getByLabel("Domyślny model obrazów").selectOption(sketcherId);
		await page.getByLabel("Kroki").waitFor();
		await openImagesTab(page);
		await page.getByText("Big Sketcher 2").waitFor();
		assert.equal(await buttonOf(page, "Generuj obraz").isEnabled(), true);
	});
});

test("the form says that a description in English usually works better", async () => {
	await runOnImagesTab({}, {}, async ({ page }) => {
		const [hintId] = (await promptOf(page).getAttribute("aria-describedby")).split(" ");
		assert.equal(await page.locator(`#${hintId}`).innerText(), "Opis po angielsku zwykle daje trafniejszy obraz.");
		await buttonOf(page, "Generuj obraz").click();
		assert.equal(await promptOf(page).getAttribute("aria-describedby"), `${hintId} images-form-error`, "an error joins the hint");
		await promptOf(page).fill("Pies");
		assert.equal(await promptOf(page).getAttribute("aria-describedby"), hintId);
	});
});

test("an automatic size is offered only when no default size would replace it", async () => {
	const listSizes = (page) => page.getByLabel("Rozmiar").locator("option").allTextContents();
	await runOnImagesTab({}, {}, async ({ page }) => {
		await eventually(async () => assert.equal(await page.getByLabel("Rozmiar").inputValue(), "1024x1024"));
		assert.equal((await listSizes(page)).includes("Automatyczny"), false);
	});
	await runOnImagesTab({ imageDefaults: { providerId: "omlx", model: painterId } }, {}, async ({ page }) => {
		assert.equal((await listSizes(page))[0], "Automatyczny");
	});
});

for (const width of [240, 340]) {
	test(`nothing sticks out of a ${width} px panel`, async () => {
		const { generateImage } = createGenerator();
		await runOnImagesTab({ generateImage }, { width }, async ({ page }) => {
			await generate(page);
			await page.getByText("Ziarno 41, 33 s").waitFor();
			for (const tab of ["Obrazy", "Providerzy"]) {
				await page.getByRole("tab", { name: tab }).click();
				const overflowPx = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth + document.querySelector("main").scrollWidth - document.querySelector("main").clientWidth);
				assert.equal(overflowPx, 0, tab);
			}
		});
	});
}
