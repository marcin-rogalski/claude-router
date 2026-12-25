import assert from "node:assert/strict";
import { after } from "node:test";
import { test } from "orca/testing";
import { closeBrowser, eventually, runWithPanel } from "./models-panel-harness.mjs";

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
async function pressRowAction(page, title, label) {
	const row = rowOf(page, title);
	await row.hover();
	await row.getByRole("button", { name: label }).click();
}

const polishWords = /\b(Modele|Providerzy|Przypięte|Przypnij|Odepnij|Odśwież|Dodaj|Edytuj|Usuń|Zapisz|Anuluj|Nazwa|Adres|Klucz|Rodzaj|domyślny|działa|nie odpowiada|Sprawdź|Uruchom|Spróbuj)\b/i;
const polishLetters = /[ąćęłńóśźżĄĆĘŁŃÓŚŹŻ]/;

/** Every text a person can read or hear on the page: text nodes, labels, placeholders and tooltips. */
async function listPageTexts(page) {
	return page.evaluate(() => {
		const texts = new Set();
		for (const element of document.body.querySelectorAll("*")) {
			for (const attribute of ["aria-label", "placeholder", "title"]) {
				const value = element.getAttribute(attribute);
				if (value) texts.add(value);
			}
			for (const node of element.childNodes) if (node.nodeType === Node.TEXT_NODE && node.textContent.trim()) texts.add(node.textContent.trim());
		}
		return [...texts];
	});
}

async function assertPageHasNoPolish(page, where) {
	const polish = (await listPageTexts(page)).filter((text) => polishLetters.test(text) || polishWords.test(text));
	assert.deepEqual(polish, [], `Polish text left on ${where}`);
}

test("the models tab reads in English, with English plurals and decimal marks", async () => {
	await runWithPanel({ locale: "en-US" }, {}, async ({ page }) => {
		await rowOf(page, muse).waitFor();
		assert.equal(await page.locator("html").getAttribute("lang"), "en");
		assert.deepEqual(await page.getByRole("heading", { level: 2 }).allTextContents(), ["Pinned3 models", "Image models", "oMLX2 models", "Ollama1 model", "LM Studionot responding"]);
		assert.deepEqual(await page.getByRole("tab").allTextContents(), ["Models", "Images", "Providers"]);
		assert.equal(await page.getByRole("button", { name: "Refresh", exact: true }).count(), 1);
		const subtitleOf = (title) => rowOf(page, title).locator(".ds-list-row__text .ds-meta").innerText();
		assert.equal(await subtitleOf(qwen), "oMLX · 51 GB");
		assert.equal(await subtitleOf(coder), "size unknown");
		assert.deepEqual(await rowOf(page, qwen).locator(".ds-badge").allTextContents(), ["haiku", "in memory"]);
		assert.equal(await rowOf(page, qwen).getByRole("img", { name: "Pinned" }).count(), 1);
		await rowOf(page, nemo).hover();
		assert.deepEqual(await rowOf(page, nemo).getByRole("button").evaluateAll((buttons) => buttons.map((button) => button.ariaLabel)), ["Route haiku here", "Unpin", "Rename"]);
		assert.equal(await rowOf(page, muse).getByRole("button", { name: "Pin" }).count(), 1);
		await assertPageHasNoPolish(page, "the models tab");
	});
});

test("the providers tab, its tooltips and its notes read in English", async () => {
	await runWithPanel({ locale: "en-US", isOllamaUp: false }, {}, async ({ page }) => {
		await page.getByRole("tab", { name: "Providers" }).click();
		await rowOf(page, "oMLX").waitFor();
		assert.equal(await rowOf(page, "oMLX").locator(".ds-list-row__info").innerText(), "default\n4 models");
		assert.equal(await page.getByRole("note").innerText(), "A model that is not pinned goes to the default provider.");
		assert.equal(await page.getByRole("button", { name: "Edit oMLX" }).count(), 1);
		assert.equal(await page.getByRole("button", { name: "Make LM Studio the default" }).count(), 1);
		assert.equal(await page.getByRole("button", { name: "Remove oMLX" }).getAttribute("aria-disabled"), "true");
		assert.match(await rowOf(page, "Ollama").getByRole("img").getAttribute("aria-label"), /^Ollama does not answer at .*ECONNREFUSED.*\. Start Ollama or fix its address: remove it and add it again\.$/);
		assert.equal(await page.getByRole("button", { name: "Add provider" }).count(), 1);
		await assertPageHasNoPolish(page, "the providers tab");
	});
});

test("the images tab, its image settings and its failure read in English", async () => {
	const imageModel = "Tiny-Painter-1.0-4bit";
	const generateImage = async () => {
		throw new Error("out of memory");
	};
	const scenario = { locale: "en-US", imageModelIds: [imageModel], imageSettings: { pinnedModels: [{ providerId: "omlx", model: imageModel, steps: 12 }], defaultModel: { providerId: "omlx", model: imageModel } }, generateImage };
	await runWithPanel(scenario, {}, async ({ page }) => {
		await page.getByRole("tab", { name: "Images" }).click();
		await page.getByText("No images yet.").waitFor();
		await page.getByLabel("Seed").fill("x");
		await assertPageHasNoPolish(page, "the images tab");
		await page.getByLabel("Seed").fill("");
		await page.getByLabel("What the image shows").fill("A red fox");
		await page.getByRole("button", { name: "Generate image" }).click();
		await page.getByText(/out of memory/).waitFor();
		await assertPageHasNoPolish(page, "the images tab after a failure");
		await page.getByRole("button", { name: "Image sizes" }).click();
		await page.getByRole("dialog", { name: "Image sizes" }).waitFor();
		await assertPageHasNoPolish(page, "the image sizes");
		await page.getByRole("button", { name: "Add a size" }).click();
		await assertPageHasNoPolish(page, "the dialog of a new size");
		await page.keyboard.press("Escape");
		await page.keyboard.press("Escape");
		await page.getByRole("tab", { name: "Models" }).click();
		await page.getByText("12 steps").waitFor();
		await assertPageHasNoPolish(page, "the image models");
	});
});

test("the dialogs and the removal confirmation read in English", async () => {
	await runWithPanel({ locale: "en-US" }, {}, async ({ page, requests }) => {
		await page.getByRole("tab", { name: "Providers" }).click();
		await page.getByRole("button", { name: "Add provider" }).click();
		const addDialog = page.getByRole("dialog", { name: "Add provider" });
		await addDialog.waitFor();
		assert.ok(await addDialog.getByText("A server with an Anthropic-compatible API.").isVisible());
		assert.deepEqual(await addDialog.getByRole("radio").allTextContents(), ["oMLX", "LM Studio", "Ollama", "Other"]);
		await addDialog.getByRole("radio", { name: "Other" }).click();
		assert.equal(await addDialog.getByLabel("Name").inputValue(), "Other Anthropic-compatible");
		assert.equal(await addDialog.getByLabel("API key").getAttribute("placeholder"), "none (local)");
		await addDialog.getByLabel("Address").fill("");
		await addDialog.getByRole("button", { name: "Check" }).click();
		await addDialog.getByText("Enter the server address, for example http://127.0.0.1:11434.").waitFor();
		await addDialog.getByLabel("Address").fill("http://192.0.2.10:11434");
		await addDialog.getByRole("button", { name: "Check" }).click();
		await addDialog.getByText("works, 4 models").waitFor();
		await addDialog.getByLabel("Name").fill("oMLX");
		await addDialog.getByRole("button", { name: "Add" }).click();
		await addDialog.getByText(/^Could not add oMLX: a provider named “oMLX” already exists\. Check the name and address, then try again\.$/).waitFor();
		await assertPageHasNoPolish(page, "the add dialog");
		await addDialog.getByRole("button", { name: "Cancel" }).click();

		await pressRowAction(page, "Ollama", "Edit Ollama");
		const editDialog = page.getByRole("dialog", { name: "Edit provider" });
		await editDialog.getByLabel("Name").fill("oMLX");
		await editDialog.getByRole("button", { name: "Save" }).click();
		await editDialog.getByText(/^Could not save oMLX: a provider named “oMLX” already exists\./).waitFor();
		await assertPageHasNoPolish(page, "the edit dialog");
		await editDialog.getByRole("button", { name: "Cancel" }).click();

		await pressRowAction(page, "Ollama", "Remove Ollama");
		const confirm = page.getByRole("dialog", { name: "Remove Ollama?" });
		assert.ok(await confirm.getByText("This also unpins from /model: gemma4 31b.").isVisible());
		await confirm.getByRole("button", { name: "Remove and unpin" }).waitFor();
		await assertPageHasNoPolish(page, "the removal dialog");
		await confirm.getByRole("button", { name: "Cancel" }).click();
		assert.equal(requests.filter((request) => request.name === "providers.remove").length, 0);
	});
});

test("changing the address of a provider with a stored key asks for the key again, in English", async () => {
	const providerWithKey = { kind: "lmstudio", name: "Studio", baseUrl: "http://192.0.2.10:11434", apiKey: "stored-secret" };
	await runWithPanel({ locale: "en-US", providers: [providerWithKey], pinned: [], haikuModel: undefined }, {}, async ({ page }) => {
		await page.getByRole("tab", { name: "Providers" }).click();
		await pressRowAction(page, "Studio", "Edit Studio");
		const dialog = page.getByRole("dialog", { name: "Edit provider" });
		await dialog.getByLabel("Address").fill("http://198.51.100.7:11434");
		await dialog.getByText("The address changed, so type the key again. The stored key does not go to a new address.").waitFor();
		assert.equal(await dialog.getByLabel("API key").getAttribute("placeholder"), "enter a key");
		await dialog.getByRole("button", { name: "Save" }).click();
		await dialog.getByText(/type the API key again/).waitFor();
		await assertPageHasNoPolish(page, "the key dialog");
	});
});

test("worker errors reach the panel in English, under the row they concern", async () => {
	await runWithPanel({ locale: "en-US" }, {}, async ({ page }) => {
		await rowOf(page, muse).waitFor();
		await rowOf(page, lookalike).hover();
		await rowOf(page, lookalike).getByRole("button", { name: "Pin" }).click();
		const alert = rowOf(page, lookalike).locator("xpath=..").getByRole("alert");
		await alert.waitFor();
		assert.equal(
			await alert.innerText(),
			"Could not pin claude-lookalike-7B: model claude-lookalike-7B starts with “claude”, so the router would send it to Anthropic. Check write permission for ~/.claude/settings.json and try again.",
		);
	});
});

test("the restart notice and its failure read in English", async () => {
	await runWithPanel({ locale: "en-US", isRestartPending: true, restartFailure: "launchctl: Operation not permitted" }, {}, async ({ page }) => {
		const notice = page.getByRole("status");
		await notice.waitFor();
		assert.equal(await notice.innerText(), "A new router version is waiting for a restart.\nRestart");
		await notice.getByRole("button", { name: "Restart" }).click();
		const alert = page.getByRole("alert").filter({ hasText: "Could not restart the router" });
		await alert.waitFor();
		assert.match(await alert.innerText(), /^Could not restart the router: launchctl: Operation not permitted\. Check ~\/Library\/Logs\/claude-router\.log and try again\./);
		assert.equal(await alert.getByRole("button", { name: "Try again" }).count(), 1);
	});
});

test("a provider that is down, and a pinned model its provider dropped, read in English", async () => {
	await runWithPanel({ locale: "en-US", isOllamaUp: false, pinned: [{ providerId: "omlx", model: "ghost-model" }] }, {}, async ({ page }) => {
		await page.getByRole("button", { name: /^LM Studio\s*not responding$/ }).waitFor();
		assert.equal(await rowOf(page, ghost).getByRole("img").getAttribute("aria-label"), "oMLX no longer offers this model. Unpin it or start it at the provider.");
		assert.match(await page.locator(".ds-section__header").getByRole("img", { name: /^Ollama does not answer/ }).getAttribute("aria-label"), /Start Ollama or check its address on the Providers tab\. Pinned models stay\.$/);
	});
	await runWithPanel({ locale: "en-US", haikuModel: "ghost-model" }, {}, async ({ page }) => {
		await page.getByText(/^Haiku goes to ghost model \(ghost-model\), which is not in the list right now\./).waitFor();
		assert.equal(await page.getByRole("button", { name: "Restore haiku", exact: true }).count(), 1);
	});
});

test("a panel without a provider says so in English", async () => {
	await runWithPanel({ locale: "en-US", providers: [], pinned: [], haikuModel: undefined, hasOmlx: false }, {}, async ({ page }) => {
		await page.getByText("There is no provider yet, so local models have nowhere to go. Add oMLX, LM Studio or Ollama.").waitFor();
		assert.equal(await page.getByRole("button", { name: "Add provider" }).count(), 1);
		await assertPageHasNoPolish(page, "the empty panel");
	});
});

for (const [locale, language, tabNames] of [
	["pl", "pl", ["Modele", "Obrazy", "Providerzy"]],
	["pl-PL", "pl", ["Modele", "Obrazy", "Providerzy"]],
	["en-GB", "en", ["Models", "Images", "Providers"]],
	["de-DE", "en", ["Models", "Images", "Providers"]],
	["ja", "en", ["Models", "Images", "Providers"]],
]) {
	test(`Orca's language ${locale} gives the ${language === "pl" ? "Polish" : "English"} panel`, async () => {
		await runWithPanel({ locale }, {}, async ({ page }) => {
			await page.getByRole("tab").first().waitFor();
			assert.deepEqual(await page.getByRole("tab").allTextContents(), tabNames);
			assert.equal(await page.locator("html").getAttribute("lang"), language);
		});
	});
}

test("the panel reports Orca's language to the worker before it asks for the models", async () => {
	await runWithPanel({ locale: "en-US" }, {}, async ({ requests, page }) => {
		await rowOf(page, muse).waitFor();
		assert.deepEqual(requests.slice(0, 2).map((request) => request.name), ["language.set", "models.list"]);
		assert.deepEqual(requests[0].input, { locale: "en-US" });
	});
});

test("a worker that last spoke Polish answers in the panel's English from the first answer", async () => {
	await runWithPanel({ locale: "en-US", workerLocale: "pl-PL" }, {}, async ({ page }) => {
		await rowOf(page, muse).waitFor();
		await rowOf(page, lookalike).hover();
		await rowOf(page, lookalike).getByRole("button", { name: "Pin" }).click();
		const alert = rowOf(page, lookalike).locator("xpath=..").getByRole("alert");
		await alert.waitFor();
		assert.match(await alert.innerText(), /^Could not pin claude-lookalike-7B: model claude-lookalike-7B starts with “claude”/);
	});
});

test("when Orca's language changes while the panel is open, the panel follows it and keeps its place", async () => {
	await runWithPanel({ locale: "en-US" }, {}, async ({ page, requests }) => {
		await rowOf(page, muse).waitFor();
		await page.getByRole("tab", { name: "Providers" }).click();
		await page.getByRole("button", { name: /^Providers/ }).click();
		await rowOf(page, "oMLX").waitFor({ state: "hidden" });

		await page.evaluate(() => (window.__locale = "pl-PL"));
		await page.getByRole("tab", { name: "Providerzy" }).waitFor();
		assert.equal(await page.getByRole("tab", { name: "Providerzy" }).getAttribute("aria-selected"), "true", "the tab stays");
		assert.equal(await page.getByRole("button", { name: /^Providerzy/ }).getAttribute("aria-expanded"), "false", "the collapsed section stays");
		assert.equal(await page.locator("html").getAttribute("lang"), "pl");
		assert.equal(await page.getByRole("tab", { name: "Providers" }).count(), 0);
		assert.equal(await page.getByRole("heading", { name: "Claude Router" }).count(), 1, "one panel, not two");
		await eventually(() => assert.deepEqual(requests.filter((request) => request.name === "language.set").map((request) => request.input.locale), ["en-US", "pl-PL"]));
	});
});

test("the rename dialog and its failure read in English", async () => {
	await runWithPanel({ locale: "en-US", workerLocale: "pl-PL" }, {}, async ({ page }) => {
		await pressRowAction(page, muse, "Rename");
		const dialog = page.getByRole("dialog", { name: "Rename model" });
		await dialog.waitFor();
		assert.ok(await dialog.getByText("Only the lists show this name. Requests still use the model ID Muse-Glimmer-1.5-30B-INT4-Q4_K.").isVisible());
		assert.ok(await dialog.getByText("An empty name gives the default name back.").isVisible());
		await dialog.getByLabel("Name").fill("Glimmer");
		assert.equal(await dialog.getByRole("button", { name: "Reset to default" }).isEnabled(), true);
		await assertPageHasNoPolish(page, "the rename dialog");
		await dialog.getByRole("button", { name: "Save" }).click();
		await rowOf(page, "Glimmer").waitFor();
	});
});
