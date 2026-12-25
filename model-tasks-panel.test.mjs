import assert from "node:assert/strict";
import { after } from "node:test";
import { test } from "orca/testing";
import { closeBrowser, eventually, runWithPanel } from "./models-panel-harness.mjs";
import { getProviderRoutes } from "./model-pins.mjs";

after(closeBrowser);

const rowOf = (page, title) => page.getByRole("listitem").filter({ has: page.getByText(title, { exact: true }) });
const listChatTitles = (page, providerName) => page.locator(".ds-section", { has: page.getByRole("heading", { name: new RegExp(`^${providerName}`) }) }).locator(".ds-list-row__title").allTextContents();

test("Ollama's embedding, speech and image models stay out of the chat list, and a model without capabilities stays in it", async () => {
	const ollamaModels = [
		{ name: "gemma4:31b", capabilities: ["completion"] },
		{ name: "nomic-embed-text", capabilities: ["embedding"] },
		{ name: "phonon", capabilities: ["speech"] },
		{ name: "z-image", capabilities: ["image"] },
		{ name: "homemade" },
	];
	await runWithPanel({ pinned: [], ollamaModels }, {}, async ({ page }) => {
		await rowOf(page, "gemma4 31b").waitFor();
		assert.deepEqual(await listChatTitles(page, "Ollama"), ["gemma4 31b", "homemade"]);
		assert.equal(await page.getByText("z image").count(), 0, "a model the server refuses is offered nowhere");
		await page.getByRole("tab", { name: "Providerzy" }).click();
		assert.deepEqual(await rowOf(page, "Ollama").locator("..").locator(".router-provider-badges .ds-badge").allTextContents(), ["Czat", "Mowa"]);
	});
});

test("the owner sets what an undescribed model does, and it leaves the chat list until they take it back", async () => {
	const providers = [{ kind: "compatible", name: "Serwer", baseUrl: "http://192.0.2.10:11434" }];
	await runWithPanel({ providers, pinned: [], haikuModel: undefined }, { width: 240 }, async ({ page, paths }) => {
		await page.getByRole("tab", { name: "Providerzy" }).click();
		const openDialog = async () => {
			await rowOf(page, "Serwer").hover();
			await page.getByRole("button", { name: "Co robią modele: Serwer" }).click();
			return page.getByRole("dialog");
		};
		let dialog = await openDialog();
		assert.equal(await dialog.getByRole("combobox").count(), 4);
		await dialog.getByLabel("b", { exact: true }).selectOption({ label: "Czyta tekst na głos" });
		await eventually(() => assert.deepEqual(getProviderRoutes(paths).studioSettings.chosenModelTasks, [{ providerId: "compatible", model: "b", tasks: ["textToSpeech"] }]));
		await dialog.getByRole("button", { name: "Gotowe" }).click();
		await page.getByRole("tab", { name: "Modele" }).click();
		await eventually(async () => assert.deepEqual(await listChatTitles(page, "Serwer"), ["a", "c", "d"]));

		await page.getByRole("tab", { name: "Providerzy" }).click();
		dialog = await openDialog();
		assert.equal(await dialog.getByLabel("b", { exact: true }).locator("option:checked").textContent(), "Czyta tekst na głos");
		await dialog.getByLabel("b", { exact: true }).selectOption({ label: "Nie ustawiono" });
		await dialog.getByRole("button", { name: "Gotowe" }).click();
		await page.getByRole("tab", { name: "Modele" }).click();
		await eventually(async () => assert.deepEqual(await listChatTitles(page, "Serwer"), ["a", "b", "c", "d"]));
	});
});
