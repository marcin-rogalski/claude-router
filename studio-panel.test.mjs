import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after } from "node:test";
import { test } from "orca/testing";
import { closeBrowser, eventually, runWithPanel } from "./models-panel-harness.mjs";
import { getProviderRoutes } from "./model-pins.mjs";
import { createWav } from "./runtime/fixtures/wav.mjs";

after(closeBrowser);

const needsMac = { skip: process.platform !== "darwin" && "details are kept with a macOS tool" };
const speaker = { providerId: "omlx", model: "Qwen3-TTS-12Hz-1.7B-Base-8bit" };
const listener = { providerId: "omlx", model: "whisper-large-v3" };
const writer = { providerId: "omlx", model: "Qwen4-35B-A3B-oQ6e-mtp" };
const drawing = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><circle cx="5" cy="5" r="4"/></svg>';
const hostileDrawing = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10" onload="document.title=1"><script>document.title = 1</script><image href="https://example.com/a.png"/><circle cx="5" cy="5" r="4"/></svg>';
const savedAt = new Date(2026, 0, 2);
const mediaFiles = {
	audio: {
		"2026-01-02-120000-dzien.wav": { bytes: createWav({ seconds: 1 }), savedAt, details: { kindId: "speech", text: "Dzień dobry\nwszystkim", ...speaker, voice: "marek", soundSeconds: 1, seconds: 2 } },
		"2026-01-01-120000-plan.txt": { bytes: "Zaczynamy o dziesiątej.", savedAt: new Date(2026, 0, 1), details: { kindId: "transcript", text: "Zaczynamy o dziesiątej.", ...listener, seconds: 4, sourcePath: "/tmp/plan.m4a" } },
	},
	vectors: { "2026-01-02-120000-kubek.svg": { bytes: hostileDrawing, savedAt, details: { kindId: "vector", text: "Kubek", ...writer, seconds: 9 } } },
};

const buttonOf = (page, name) => page.getByRole("button", { name, exact: true });
const textOf = (page) => page.getByLabel("Tekst do przeczytania");
const optionsOf = (page, label) => page.getByLabel(label, { exact: true }).locator("visible=true").locator("option").allTextContents();
const listStarts = ({ requests }) => requests.filter(({ name }) => name === "studio.startJob").map(({ input }) => input);
const chooseTranscript = (page) => page.getByText("Transkrypcja", { exact: true }).click();

function saveRecording() {
	const path = join(mkdtempSync(join(tmpdir(), "recording-")), "spotkanie.wav");
	writeFileSync(path, createWav({ seconds: 1 }));
	return path;
}

function createMaker(answers) {
	const inputs = [];
	return {
		inputs,
		async makeMedia(kindId, input, { folder }) {
			inputs.push({ kindId, ...input });
			const { name, bytes, ...answer } = answers[kindId];
			mkdirSync(folder, { recursive: true });
			writeFileSync(join(folder, name), bytes);
			return { path: join(folder, name), model: input.model, voice: input.voice, provider: "oMLX", seconds: 3, ...answer };
		},
	};
}

const makeForever = (_kindId, _input, { signal }) => new Promise((_resolve, reject) => signal.addEventListener("abort", () => reject(signal.reason)));

const runInStudio = (tab, overrides, body, options = {}) =>
	runWithPanel(overrides, { height: 1400, ...options }, async (panel) => {
		await panel.page.getByRole("tab", { name: "Studio" }).click();
		await panel.page.getByRole("tab", { name: tab }).click();
		await body(panel);
	});

test("the panel opens on the tab of the Studio left before, and version 0.13.1 finds its Images tab", async () => {
	await runInStudio("Dźwięk", {}, async ({ page }) => {
		assert.equal(await page.evaluate(() => localStorage.getItem("orca-storage:selectedTab")), "images");
		await page.reload();
		await textOf(page).waitFor();
		assert.deepEqual(await page.getByRole("tab", { selected: true }).allTextContents(), ["Studio", "Dźwięk"]);
	});
});

test("the text is read by the chosen voice, played in the panel and kept in the library", async () => {
	// More than one part of what a single answer to the panel may hold.
	const { inputs, makeMedia } = createMaker({ speech: { name: "2026-01-05-120000-dzien.wav", bytes: createWav({ seconds: 13 }), soundSeconds: 13 } });
	await runInStudio("Dźwięk", { makeMedia, voices: ["anna", { id: "marek" }] }, async ({ page }) => {
		await eventually(async () => assert.deepEqual(await optionsOf(page, "Głos"), ["Domyślny", "anna", "marek"]));
		await page.getByLabel("Głos").selectOption("anna");
		await buttonOf(page, "Generuj mowę").click();
		await page.getByText("Najpierw wpisz tekst.").waitFor();
		await textOf(page).fill(" Dzień dobry ");
		await buttonOf(page, "Generuj mowę").click();
		const player = page.locator("audio");
		await player.waitFor();
		await eventually(async () => assert.equal(await player.evaluate(({ duration }) => duration), 13));
		await page.getByText("0:13 · Qwen3 TTS 12Hz 1.7B Base · gotowe w 3 s").waitFor();
		assert.deepEqual(inputs, [{ kindId: "speech", ...speaker, text: "Dzień dobry", voice: "anna", audioFile: undefined }]);
		await buttonOf(page, "Pokaż plik: dzien").waitFor();
		await player.evaluate((element) => (element.isTheSamePlayer = true));
		await buttonOf(page, "Odśwież").click();
		await page.waitForTimeout(400);
		assert.equal(await player.evaluate(({ isTheSamePlayer }) => isTheSamePlayer), true, "a refresh does not stop the sound");
	});
});

test("a recording is written down, and its text can be copied", async () => {
	const { inputs, makeMedia } = createMaker({ transcript: { name: "2026-01-05-120000-spotkanie.txt", bytes: "Zażółć <b>gęślą</b>" } });
	const recordingPath = saveRecording();
	await runInStudio("Dźwięk", { makeMedia, chosenRecordingPaths: [recordingPath] }, async ({ page, commands }) => {
		await chooseTranscript(page);
		await buttonOf(page, "Przepisz nagranie").click();
		await page.getByText("Najpierw wybierz nagranie.").waitFor();
		await buttonOf(page, "Wybierz nagranie").click();
		await page.getByText("spotkanie.wav").waitFor();
		assert.equal(await page.getByText("Nagranie opuści ten komputer").count(), 0);
		await buttonOf(page, "Przepisz nagranie").click();
		await page.getByRole("region", { name: "Tekst nagrania" }).getByText("Zażółć <b>gęślą</b>").waitFor();
		assert.deepEqual(inputs.map(({ kindId, model }) => [kindId, model]), [["transcript", listener.model]]);
		await buttonOf(page, "Kopiuj tekst").click();
		await page.getByText("Tekst skopiowany.").waitFor();
		assert.equal(commands.find(({ file }) => file.endsWith("pbcopy")).input, "Zażółć <b>gęślą</b>");
		await buttonOf(page, "Usuń nagranie").click();
		await buttonOf(page, "Wybierz nagranie").waitFor();
	});
});

test("the form says which other computer gets the recording", async () => {
	const remote = { providerId: "compatible", model: "a" };
	const overrides = {
		providers: [{ kind: "compatible", name: "Serwer", baseUrl: "http://192.0.2.10:11434" }],
		pinned: [],
		studioSettings: { chosenModelTasks: [{ ...remote, tasks: ["speechToText"] }], defaultModels: { transcript: remote } },
		chosenRecordingPaths: [saveRecording()],
	};
	await runInStudio("Dźwięk", overrides, async ({ page }) => {
		await chooseTranscript(page);
		await buttonOf(page, "Wybierz nagranie").click();
		await page.getByText("Nagranie opuści ten komputer: Serwer pod adresem 192.0.2.10:11434 dostanie cały plik. Połączenie nie jest szyfrowane, więc inni w sieci mogą je odsłuchać.").waitFor();
		await page.getByText("Gdy wybierzesz model na tym komputerze, będą go używać także agenci. Na inny komputer nie mogą wysyłać nagrań.").waitFor();
	});
});

test("the form says when an Ollama on this Mac passes the recording on to its cloud", async () => {
	const capabilities = ["completion", "audio"];
	const overrides = {
		ollamaModels: [{ name: "far", capabilities, remote_host: "https://ollama.com:443" }, { name: "near", capabilities }],
		studioSettings: { defaultModels: { transcript: { providerId: "ollama", model: "far" } } },
		chosenRecordingPaths: [saveRecording()],
	};
	await runInStudio("Dźwięk", overrides, async ({ page }) => {
		await chooseTranscript(page);
		await buttonOf(page, "Wybierz nagranie").click();
		const warning = page.getByText("Nagranie opuści ten komputer: Ollama przekazuje je do swojej chmury, która dostanie cały plik.");
		await warning.waitFor();
		await page.getByLabel("Model").filter({ visible: true }).selectOption({ label: "near · Ollama" });
		await warning.waitFor({ state: "hidden" });
	});
});

test("a drawing is only ever an image, and the note says that something was removed", async () => {
	const { inputs, makeMedia } = createMaker({ vector: { name: "2026-01-05-120000-sowa.svg", bytes: drawing, note: "removed" } });
	await runInStudio("Wektory", { makeMedia, mediaFiles }, async ({ page }) => {
		await page.getByLabel("Opis rysunku").fill("Sowa");
		await buttonOf(page, "Generuj wektor").click();
		await page.locator("img.router-drawing").waitFor();
		await page.getByText("Model dodał do rysunku coś niebezpiecznego").waitFor();
		assert.equal(inputs[0].text, "Sowa");
		await eventually(async () => assert.equal(await page.locator(".router-thumbnail img").count(), 2));
		assert.equal(await page.locator("main svg circle, main script").count(), 0);
		const sources = await page.locator("main img").evaluateAll((all) => all.map(({ src }) => src));
		for (const source of sources) {
			assert.match(source, /^data:image\/svg\+xml;base64,/);
			assert.doesNotMatch(Buffer.from(source.split(",")[1], "base64").toString("utf8"), /script|onload|example\.com/);
		}
	});
});

test("the model chosen in the form is the one agents get, also after the panel was closed", async () => {
	await runInStudio("Wektory", {}, async ({ page, paths }) => {
		await eventually(async () => assert.ok((await optionsOf(page, "Model")).length > 3));
		assert.deepEqual((await optionsOf(page, "Model")).filter((label) => /TTS|whisper/.test(label)), [], "only models that chat");
		await page.getByLabel("Model", { exact: true }).locator("visible=true").selectOption({ label: "qwen3 coder 30b · Ollama" });
		await eventually(() => assert.deepEqual(getProviderRoutes(paths).studioSettings.defaultModels, { vector: { providerId: "ollama", model: "qwen3-coder:30b" } }));
		await page.reload();
		await page.getByLabel("Opis rysunku").waitFor();
		await eventually(async () => assert.equal(await page.getByLabel("Model", { exact: true }).locator("visible=true").locator("option:checked").textContent(), "qwen3 coder 30b · Ollama"));
	});
});

test("a default model that is not there blocks the start and gets no substitute", async () => {
	await runInStudio("Dźwięk", { studioSettings: { defaultModels: { speech: { providerId: "ollama", model: "gone" } } } }, async (panel) => {
		const { page } = panel;
		await page.getByText("gone jest niedostępny w Ollama.").waitFor();
		assert.equal(await buttonOf(page, "Generuj mowę").isDisabled(), true);
		assert.deepEqual(listStarts(panel), []);
	});
});

test("without a model for the task the tab leads to the providers", async () => {
	await runInStudio("Dźwięk", { omlxModelIds: [writer.model] }, async ({ page }) => {
		await page.getByText("Żaden działający provider nie ma modelu do tego zadania.").first().waitFor();
		assert.equal(await textOf(page).isVisible(), false);
		await buttonOf(page, "Otwórz Providerów").click();
		assert.equal(await page.getByRole("tab", { name: "Providerzy" }).getAttribute("aria-selected"), "true");
	});
});

test("a job waits for the one before it, and can be cancelled", async () => {
	await runInStudio("Wektory", { makeMedia: makeForever }, async ({ page, mediaJobs }) => {
		await page.getByLabel("Opis rysunku").fill("Sowa");
		await buttonOf(page, "Generuj wektor").click();
		await page.getByText(/^Rysuję, \d+ s$/).waitFor();
		await page.getByRole("tab", { name: "Dźwięk" }).click();
		await textOf(page).fill("Dzień dobry");
		await buttonOf(page, "Generuj mowę").click();
		await page.getByText(/Czeka na swoją kolej, \d+ s/).waitFor();
		await page.waitForTimeout(600);
		await buttonOf(page, "Anuluj").click();
		await page.getByText("Anulowano i nic się nie zapisze.").waitFor();
		assert.deepEqual([mediaJobs.speech.getState().phase, mediaJobs.vector.isRunning()], ["cancelled", true]);
		await mediaJobs.vector.cancel();
	});
});

test("a failed job says why", async () => {
	const makeMedia = async () => {
		throw new Error("out of memory");
	};
	await runInStudio("Dźwięk", { makeMedia }, async ({ page }) => {
		await textOf(page).fill("Dzień dobry");
		await buttonOf(page, "Generuj mowę").click();
		await page.getByText("Nie udało się wygenerować mowy: out of memory").first().waitFor();
	});
});

test("a panel opened during a transcript shows that form first", async () => {
	await runInStudio("Dźwięk", { makeMedia: makeForever, chosenRecordingPaths: [saveRecording()] }, async ({ page, mediaJobs }) => {
		await chooseTranscript(page);
		await buttonOf(page, "Wybierz nagranie").click();
		await buttonOf(page, "Wybierz inne").waitFor();
		await buttonOf(page, "Przepisz nagranie").click();
		await page.getByText(/^Przepisuję nagranie, \d+ s$/).waitFor();
		await page.reload();
		await page.getByText(/^Przepisuję nagranie, \d+ s$/).waitFor();
		assert.equal(await page.getByText("spotkanie.wav").isVisible(), true);
		await mediaJobs.transcript.cancel();
	});
});

test("the library lists sounds and texts, opens one, and fills the form of its kind with it", needsMac, async () => {
	await runInStudio("Dźwięk", { mediaFiles, voices: ["anna", "marek"] }, async ({ page }) => {
		await eventually(async () => assert.deepEqual(await page.locator(".router-file-row").allInnerTexts(), ["Dzień dobry\nQwen3 TTS 12Hz 1.7B Base, 0:01", "Zaczynamy o dziesiątej.\nwhisper large v3, tekst"]));
		await buttonOf(page, "Pokaż plik: Zaczynamy o dziesiątej.").click();
		const dialog = page.getByRole("dialog");
		await dialog.getByRole("region", { name: "Tekst nagrania" }).waitFor();
		await dialog.getByText("plan.m4a").waitFor();
		await dialog.getByRole("button", { name: "Użyj ponownie" }).click();
		await page.getByLabel("Nagranie").getByText("plan.m4a").waitFor();
		await buttonOf(page, "Pokaż plik: Dzień dobry").click();
		await dialog.locator("audio").waitFor();
		await dialog.getByRole("button", { name: "Użyj ponownie" }).click();
		await eventually(async () => assert.deepEqual([await textOf(page).inputValue(), await page.getByLabel("Głos").inputValue()], ["Dzień dobry\nwszystkim", "marek"]));
	});
});

test("selected files go to the Trash after one question", async () => {
	await runInStudio("Dźwięk", { mediaFiles }, async ({ page, trashDir }) => {
		await page.locator(".router-file-row").first().waitFor();
		assert.equal(await buttonOf(page, "Przenieś do Kosza").isVisible(), false);
		await buttonOf(page, "Zaznacz").click();
		for (const row of await page.locator(".router-file-row").all()) await row.click();
		await buttonOf(page, "Przenieś do Kosza").click();
		await page.getByRole("dialog", { name: "Przenieść 2 pliki do Kosza?" }).getByRole("button", { name: "Przenieś do Kosza" }).click();
		await page.getByText("Nie ma jeszcze plików.").waitFor();
		assert.equal(readdirSync(trashDir).length, 2);
	});
});

test("a file deleted outside the panel is said to be gone", async () => {
	await runInStudio("Wektory", { mediaFiles }, async ({ page, homeDir }) => {
		await page.locator(".router-thumbnail").waitFor();
		rmSync(join(homeDir, "Pictures", "claude-router", "vectors"), { recursive: true });
		await page.locator(".router-thumbnail").click();
		await page.getByRole("dialog").getByText("Tego pliku nie ma już w folderze.").waitFor();
	});
});

for (const width of [240, 420]) {
	test(`nothing of the Studio sticks out of a ${width} px panel`, async () => {
		const { makeMedia } = createMaker({ speech: { name: "2026-01-05-120000-a.wav", bytes: createWav({ seconds: 1 }), soundSeconds: 1 } });
		await runInStudio("Dźwięk", { makeMedia, mediaFiles }, async ({ page }) => {
			await textOf(page).fill("Dzień dobry");
			await buttonOf(page, "Generuj mowę").click();
			await page.locator("audio").waitFor();
			const listProblems = () =>
				page.evaluate(() => {
					const { right } = document.querySelector("main").getBoundingClientRect();
					return [...document.querySelectorAll("main button, main label, main audio, main select")].filter((element) => element.getBoundingClientRect().right > right).map(({ textContent }) => textContent);
				});
			assert.deepEqual(await listProblems(), []);
			await chooseTranscript(page);
			assert.deepEqual(await listProblems(), []);
			await page.getByRole("tab", { name: "Wektory" }).click();
			await page.locator(".router-thumbnail").waitFor();
			assert.deepEqual(await listProblems(), []);
		}, { width });
	});
}

test("the Studio reads in English", async () => {
	await runWithPanel({ locale: "en-US" }, {}, async ({ page }) => {
		await page.getByRole("tab", { name: "Studio" }).click();
		await page.getByRole("tab", { name: "Audio" }).click();
		await page.getByRole("button", { name: "Generate speech" }).waitFor();
		assert.doesNotMatch(await page.locator("body").innerText(), /[ąćęłńóśźż]/i);
		await page.getByRole("tab", { name: "Vectors" }).click();
		await page.getByRole("button", { name: "Generate vector" }).waitFor();
		assert.doesNotMatch(await page.locator("body").innerText(), /[ąćęłńóśźż]/i);
	});
});
