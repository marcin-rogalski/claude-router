import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { after } from "node:test";
import { test } from "orca/testing";
import { closeBrowser, openPanel } from "./models-panel-harness.mjs";

after(closeBrowser);

const qwen = "Qwen4-35B-A3B-oQ6e-mtp";
const nemo = "NemoChonk-Nano-95B-A7B-Preview-oQ4e-mtp";
const muse = "Muse-Glimmer-1.5-30B-INT4-Q4_K";
const lookalike = "claude-lookalike-7B";

async function eventually(check) {
	const deadline = Date.now() + 5000;
	for (;;) {
		try {
			return await check();
		} catch (error) {
			if (Date.now() > deadline) throw error;
			await new Promise((resolve) => setTimeout(resolve, 40));
		}
	}
}

async function runWithPanel(overrides, options, body) {
	const panel = await openPanel(overrides, options);
	try {
		await body(panel);
		assert.deepEqual(panel.outsideRequests, [], "requests that would have left the machine");
		assert.deepEqual(panel.consoleProblems, [], "console errors and warnings");
	} finally {
		await panel.close();
	}
}

const rowOf = (page, title) => page.getByRole("listitem").filter({ has: page.getByText(title, { exact: true }) });
const infoOf = (row) => row.locator(".ds-list-row__info");
const actionsOf = (row) => row.getByRole("group");
const getOpacity = (locator) => locator.evaluate((element) => getComputedStyle(element).opacity);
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
		for (const node of document.querySelectorAll("h2, .ds-list-row__title")) {
			if (node.tagName === "H2") section = node.textContent;
			else (sections[section] ??= []).push(node.textContent);
		}
		return sections;
	});
}

test("the models tab lists pinned models, then the rest by provider, then the ones without chat", async () => {
	await runWithPanel({}, {}, async ({ page }) => {
		await rowOf(page, muse).waitFor();
		assert.deepEqual(await page.getByRole("heading", { level: 3 }).allTextContents(), ["oMLX", "Ollama", "LM Studio nie odpowiada", "Bez czatu"]);
		assert.ok(await page.getByText("widoczne w /model").isVisible());
		assert.deepEqual(await listTitlesBySection(page), {
			Przypięte: [qwen, nemo, "gemma4:31b"],
			Dostępne: [lookalike, muse, "qwen3-coder:30b", "Qwen3-TTS-12Hz-1.7B-Base-8bit", "whisper-large-v3"],
		});
		assert.equal(await page.getByText(/odświeżono/i).count(), 0, "the header shows no last-refreshed time");
	});
});

test("each row shows a haiku badge, whether the model is in memory, and its size from oMLX", async () => {
	await runWithPanel({}, {}, async ({ page }) => {
		await rowOf(page, muse).waitFor();
		assert.equal(await infoOf(rowOf(page, qwen)).innerText(), "haiku\nw pamięci\n51 GB");
		assert.equal(await infoOf(rowOf(page, nemo)).innerText(), "61 GB");
		assert.equal(await infoOf(rowOf(page, muse)).innerText(), "17 GB");
		assert.equal(await infoOf(rowOf(page, "whisper-large-v3")).innerText(), "mowa na tekst");
		assert.equal(await infoOf(rowOf(page, "Qwen3-TTS-12Hz-1.7B-Base-8bit")).innerText(), "tekst na mowę");
		assert.equal(await rowOf(page, "qwen3-coder:30b").locator(".ds-list-row__info").count(), 0, "Ollama gives no size");
		assert.equal(await rowOf(page, "gemma4:31b").locator(".ds-list-row__info").count(), 0);
	});
});

test("icon buttons cover a row's information on hover and on keyboard focus, and not before", async () => {
	await runWithPanel({}, {}, async ({ page }) => {
		const nemoRow = rowOf(page, nemo);
		await nemoRow.waitFor();
		await page.mouse.move(0, 0);
		assert.equal(await getOpacity(actionsOf(nemoRow)), "0");
		assert.equal(await getOpacity(infoOf(nemoRow)), "1");

		await nemoRow.hover();
		await eventually(async () => assert.equal(await getOpacity(actionsOf(nemoRow)), "1"));
		assert.equal(await getOpacity(infoOf(nemoRow)), "0");
		assert.deepEqual(await actionsOf(nemoRow).getByRole("button").evaluateAll((buttons) => buttons.map((button) => button.ariaLabel)), ["Kieruj tu haiku", "Odepnij"]);

		await page.mouse.move(0, 0);
		const qwenRow = rowOf(page, qwen);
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
		await eventually(() => assert.deepEqual(requests.at(-1), { name: "haiku.set", input: { providerId: "omlx", model: nemo } }));
		await eventually(async () => assert.match(await infoOf(rowOf(page, nemo)).innerText(), /haiku/));
		assert.doesNotMatch(await infoOf(rowOf(page, qwen)).innerText(), /haiku/);

		await pressRowAction(page, nemo, "Przywróć haiku do Anthropic");
		await eventually(() => assert.deepEqual(requests.at(-1), { name: "haiku.set", input: {} }));
		await eventually(async () => assert.equal(await page.locator(".ds-badge", { hasText: "haiku" }).count(), 0));
	});
});

test("a haiku route to a model that is not listed is named, with a way back to Anthropic", async () => {
	await runWithPanel({ haikuModel: "ghost-model" }, {}, async ({ page, requests }) => {
		const note = page.getByText(/Haiku idzie do ghost-model, którego teraz nie widać na liście/);
		await note.waitFor();
		await page.getByRole("button", { name: "Przywróć haiku" }).click();
		await eventually(() => assert.deepEqual(requests.at(-1), { name: "haiku.set", input: {} }));
		await eventually(async () => assert.equal(await note.count(), 0));
	});
});

test("pinning moves a model to the pinned list, and unpinning returns it", async () => {
	await runWithPanel({}, {}, async ({ page, requests }) => {
		await pressRowAction(page, muse, "Przypnij");
		await eventually(() => assert.deepEqual(requests.at(-1), { name: "models.pin", input: { providerId: "omlx", model: muse } }));
		await eventually(async () => assert.deepEqual((await listTitlesBySection(page)).Przypięte, [qwen, nemo, "gemma4:31b", muse]));

		await pressRowAction(page, "gemma4:31b", "Odepnij");
		await eventually(() => assert.deepEqual(requests.at(-1), { name: "models.unpin", input: { model: "gemma4:31b" } }));
		await eventually(async () => assert.ok((await listTitlesBySection(page)).Dostępne.includes("gemma4:31b")));
	});
});

test("a failed pin shows the reason and what to do under its own row", async () => {
	await runWithPanel({}, {}, async ({ page }) => {
		await pressRowAction(page, lookalike, "Przypnij");
		const alert = rowOf(page, lookalike).locator("xpath=..").getByRole("alert");
		await alert.waitFor();
		assert.match(await alert.innerText(), /Nie udało się przypiąć claude-lookalike-7B: .*zaczyna się od „claude”.*Sprawdź prawa do zapisu w ~\/\.claude\/settings\.json i spróbuj ponownie\./);
		assert.ok((await listTitlesBySection(page)).Dostępne.includes(lookalike));
	});
});

test("a provider that does not answer says so in its group, with its reason, and its pinned model stays", async () => {
	await runWithPanel({ isOllamaUp: false }, {}, async ({ page }) => {
		const group = page.getByRole("heading", { level: 3, name: "Ollama nie odpowiada" });
		await group.waitFor();
		assert.match(await page.getByRole("alert").first().innerText(), /ECONNREFUSED.*Uruchom Ollama/);
		assert.match(await infoOf(rowOf(page, "gemma4:31b")).innerText(), /nie odpowiada/);
		assert.equal(await rowOf(page, "gemma4:31b").getByRole("button", { name: "Odepnij" }).count(), 1);
	});
});

test("the providers tab shows each provider's address, default badge and status", async () => {
	await runWithPanel({}, {}, async ({ page }) => {
		await page.getByRole("tab", { name: "Providerzy" }).click();
		assert.ok(await page.getByRole("heading", { name: "Providerzy" }).isVisible());
		assert.equal(await page.getByText("127.0.0.1:8099", { exact: true }).count(), 1);
		assert.equal(await infoOf(rowOf(page, "oMLX")).innerText(), "domyślny\n6 modeli");
		assert.equal(await infoOf(rowOf(page, "Ollama")).innerText(), "2 modele");
		assert.equal(await infoOf(rowOf(page, "LM Studio")).innerText(), "nie odpowiada");
		assert.match(await page.getByRole("alert").innerText(), /ECONNREFUSED.*Uruchom LM Studio/);
	});
});

test("the default provider offers no star and no trash, so it cannot be removed", async () => {
	await runWithPanel({}, {}, async ({ page }) => {
		await page.getByRole("tab", { name: "Providerzy" }).click();
		await rowOf(page, "oMLX").hover();
		assert.equal(await rowOf(page, "oMLX").getByRole("button").count(), 0);
		assert.equal(await rowOf(page, "Ollama").getByRole("button").count(), 2);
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
		assert.match(await dialog.innerText(), /Odepnie też z \/model: gemma4:31b\./);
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
		assert.equal(await rowOf(page, "gemma4:31b").count(), 0, "its pinned model went with it");
	});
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
		await dialog.getByLabel("Adres").fill("http://192.168.1.20:11434");
		await dialog.getByRole("button", { name: "Sprawdź" }).click();
		await dialog.getByText("działa, 4 modele").waitFor();

		await dialog.getByRole("button", { name: "Dodaj" }).click();
		await dialog.waitFor({ state: "detached" });
		const added = requests.find((request) => request.name === "providers.add");
		assert.deepEqual(added.input, { kind: "ollama", name: "Ollama 2", baseUrl: "http://192.168.1.20:11434", apiKey: "" });
		await rowOf(page, "Ollama 2").waitFor();
		assert.equal(await page.getByText("192.168.1.20:11434", { exact: true }).count(), 1);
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

test("the last item scrolls clear of the floating notice on both tabs, also when the notice is tall", async () => {
	const longFailure = "launchctl: Operation not permitted, and a long explanation that makes the notice wrap over several lines in a narrow panel";
	await runWithPanel({ isRestartPending: true, restartFailure: longFailure }, {}, async ({ page }) => {
		await page.getByRole("status").waitFor();
		for (const tab of ["Modele", "Providerzy"]) {
			await page.getByRole("tab", { name: tab }).click();
			const { lastItemBottom, noticeTop } = await measureLastItemAgainstNotice(page);
			assert.ok(lastItemBottom <= noticeTop, `${tab}: the last item ends at ${lastItemBottom}, the notice starts at ${noticeTop}`);
		}
		await page.getByRole("button", { name: "Uruchom ponownie" }).click();
		await page.getByRole("alert").filter({ hasText: "Nie udało się uruchomić routera" }).waitFor();
		for (const tab of ["Modele", "Providerzy"]) {
			await page.getByRole("tab", { name: tab }).click();
			const { lastItemBottom, noticeTop } = await measureLastItemAgainstNotice(page);
			assert.ok(lastItemBottom <= noticeTop, `${tab} with the failure notice: the last item ends at ${lastItemBottom}, the notice starts at ${noticeTop}`);
		}
	});
});
