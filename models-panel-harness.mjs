import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { createRequire } from "node:module";
import { basename, dirname, extname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { mountWorker } from "orca/testing";
import { registerImagesPanelHandlers } from "./images-panel-handlers.mjs";
import { registerModelsPanelHandlers } from "./models-panel-handlers.mjs";
import { saveModelNames } from "./model-name-store.mjs";
import { calculateDefaultModelName } from "./model-names.mjs";
import { pinModel, saveProviderRoutes } from "./model-pins.mjs";
import { assertMessageIsJson } from "./orca-json.mjs";
import { getRouterPaths } from "./router-plugin.mjs";
import { getImagesDir } from "./runtime/image-files.mjs";
import { saveImageDetails } from "./runtime/image-details.mjs";
import { createImageJob } from "./runtime/image-job.mjs";
import { recordMediaDetails } from "./runtime/media-details.mjs";
import { getLibraryDir } from "./runtime/media-generation.mjs";
import { createMediaJob } from "./runtime/media-job.mjs";
import { mediaKinds, mediaLibraries } from "./runtime/media-kinds.mjs";
import { createMediaQueue } from "./runtime/media-queue.mjs";
import { addProvider, createDefaultProviderRoutes, setHaikuRoute } from "./runtime/providers.mjs";
import { createTranslator } from "./runtime/i18n/translator.mjs";
import { registerStudioPanelHandlers } from "./studio-panel-handlers.mjs";
import { startWorkerLanguage } from "./worker-language.mjs";

// Orca's test loader allows only "orca" and relative imports, so the browser driver, which is a dev tool and never ships, loads through require.
const { chromium } = createRequire(import.meta.url)("playwright-core");

const panelDir = fileURLToPath(new URL("./panel/", import.meta.url));
const panelOrigin = "https://plugin.test";
// Orca's policy for sandboxed-ui panels, as the design system's tests have it.
const orcaPanelContentSecurityPolicy =
	"default-src 'self'; script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; media-src 'self' data: blob:; connect-src 'self' data: blob:; worker-src 'self' blob:; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'";
// Orca refuses a larger message between the panel and its worker.
const maxRequestBytes = 64 * 1024;
const maxAnswerBytes = 1024 * 1024;
const contentTypes = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css" };

export const themes = {
	dark: {
		colourScheme: "dark",
		variables: {
			"--orca-background": "#1e1e1e",
			"--orca-foreground": "#d4d4d4",
			"--orca-popover": "#252526",
			"--orca-muted": "#262626",
			"--orca-muted-foreground": "#acacac",
			"--orca-accent": "#404040",
			"--orca-accent-foreground": "#f0f0f0",
			"--orca-destructive": "#ff6568",
			"--orca-border": "#303031",
			"--orca-ring": "#737373",
			"--orca-radius": "0.625rem",
		},
	},
	light: {
		colourScheme: "light",
		variables: {
			"--orca-background": "#ffffff",
			"--orca-foreground": "#0a0a0a",
			"--orca-popover": "#ffffff",
			"--orca-muted": "#f5f5f5",
			"--orca-muted-foreground": "#737373",
			"--orca-accent": "#f5f5f5",
			"--orca-accent-foreground": "#171717",
			"--orca-destructive": "#e7000b",
			"--orca-border": "#e5e5e5",
			"--orca-ring": "#a1a1a1",
			"--orca-radius": "0.625rem",
		},
	},
};

const connectionRefused = () => Object.assign(new Error("fetch failed"), { cause: { code: "ECONNREFUSED" } });

const omlxModels = [
	{ id: "Qwen4-35B-A3B-oQ6e-mtp", engine_type: "vlm", estimated_size: 51_000_000_000, loaded: true },
	{ id: "NemoChonk-Nano-95B-A7B-Preview-oQ4e-mtp", engine_type: "vlm", estimated_size: 61_000_000_000, loaded: false },
	{ id: "Muse-Glimmer-1.5-30B-INT4-Q4_K", engine_type: "vlm", estimated_size: 17_000_000_000, loaded: false },
	{ id: "claude-lookalike-7B", engine_type: "vlm", estimated_size: 4_200_000_000, loaded: false },
	{ id: "Qwen3-DFlash-draft", engine_type: "batched", is_helper: true },
	{ id: "whisper-large-v3", engine_type: "audio_stt", estimated_size: 3_000_000_000, loaded: false },
	{ id: "Qwen3-TTS-12Hz-1.7B-Base-8bit", engine_type: "audio_tts", estimated_size: 2_000_000_000, loaded: false },
];

const getOmlxModels = (scenario) => omlxModels.filter(({ id }) => scenario.omlxModelIds === undefined || scenario.omlxModelIds.includes(id));

const listImageModels = ({ imageModelIds, imageModelTasks, imageLimits }) => imageModelIds.map((id) => ({ id, model_type: "image", engine_type: "image", tasks: imageModelTasks[id] ?? ["generation"], image_limits: imageLimits }));

async function answerImageJob(imageJob, { method, body }) {
	if (method === "DELETE") return Response.json(await imageJob.cancel());
	if (method === "GET") return Response.json(imageJob.getState());
	if (imageJob.isRunning()) return Response.json({ error: "busy" }, { status: 409 });
	return Response.json(imageJob.start(JSON.parse(body)), { status: 202 });
}

async function answerMediaJob(job, { method, body }) {
	if (method === "DELETE") return Response.json(await job.cancel());
	if (method === "GET") return Response.json(job.getState());
	if (job.isRunning()) return Response.json({ error: "busy" }, { status: 409 });
	const { audioFile, ...input } = JSON.parse(body);
	return Response.json(job.start({ ...input, ...(audioFile && { sourcePath: audioFile.path }) }, { ...input, audioFile }), { status: 202 });
}

/** A fetch that answers from fixtures and refuses every address the test did not name, so no test reaches the network. */
function createFixtureFetch(scenario, fetched, imageJob, mediaJobs) {
	return async (url, options = {}) => {
		const { origin, pathname } = new URL(url);
		fetched.push({ url: String(url), authorization: options.headers?.authorization });
		if (origin === "http://127.0.0.1:8098" && pathname === "/images/job") {
			if (!scenario.isRouterUp) throw connectionRefused();
			return answerImageJob(imageJob, options);
		}
		if (origin === "http://127.0.0.1:8098" && pathname.startsWith("/studio/jobs/")) {
			if (!scenario.isRouterUp) throw connectionRefused();
			return answerMediaJob(mediaJobs[basename(pathname)], options);
		}
		if (origin === "http://127.0.0.1:8099") {
			if (!scenario.isOmlxUp) throw connectionRefused();
			if (pathname === "/v1/audio/voices") return Response.json({ voices: scenario.voices });
			if (pathname === "/v1/models") return Response.json({ data: [...getOmlxModels(scenario).map(({ id, engine_type: engineType }) => ({ id, model_type: engineType === "batched" ? "llm" : engineType })), ...listImageModels(scenario)] });
			if (pathname.startsWith("/admin/") && !scenario.isOmlxAdminUp) return new Response("", { status: 500 });
			if (pathname === "/admin/api/login") return new Response("{}", { headers: { "set-cookie": "session=1; Path=/" } });
			if (pathname === "/admin/api/models" && options.headers?.cookie === "session=1") return Response.json({ models: getOmlxModels(scenario) });
		}
		if (origin === "http://127.0.0.1:11434" && pathname === "/api/tags") {
			if (!scenario.isOllamaUp) throw connectionRefused();
			return Response.json({ models: scenario.ollamaModels });
		}
		if (origin === "http://192.0.2.10:11434" && pathname.startsWith("/api/")) return new Response("", { status: 404 });
		if (origin === "http://192.0.2.10:11434" && pathname === "/v1/models") {
			return Response.json({ data: [{ id: "a" }, { id: "b" }, { id: "c" }, { id: "d" }, ...scenario.remoteImageModels] });
		}
		if (origin === "http://127.0.0.1:1234") throw connectionRefused();
		throw new Error(`the test has no answer for ${url}`);
	};
}

async function createHome(scenario) {
	const homeDir = mkdtempSync(join(tmpdir(), "models-panel-home-"));
	const paths = getRouterPaths(homeDir);
	if (scenario.hasOmlx) {
		mkdirSync(join(homeDir, ".omlx"), { recursive: true });
		writeFileSync(join(homeDir, ".omlx", "settings.json"), JSON.stringify({ auth: { api_key: "omlx-test-key" } }));
	}
	mkdirSync(dirname(paths.claudeSettingsPath), { recursive: true });
	writeFileSync(paths.claudeSettingsPath, "{}\n");
	mkdirSync(paths.runtimeDir, { recursive: true });
	let routes = createDefaultProviderRoutes(homeDir);
	for (const provider of scenario.providers) routes = addProvider(routes, provider);
	if (scenario.haikuModel) routes = setHaikuRoute(routes, { providerId: "omlx", model: scenario.haikuModel });
	if (scenario.imageSettings) routes = { ...routes, imageSettings: { ...routes.imageSettings, ...scenario.imageSettings } };
	if (scenario.studioSettings) routes = { ...routes, studioSettings: { ...routes.studioSettings, ...scenario.studioSettings } };
	saveProviderRoutes(paths, routes);
	for (const [name, { bytes, savedAt, details }] of Object.entries(scenario.imageFiles)) {
		mkdirSync(getImagesDir(homeDir), { recursive: true });
		writeFileSync(join(getImagesDir(homeDir), name), bytes);
		if (details) await saveImageDetails(join(getImagesDir(homeDir), name), details);
		utimesSync(join(getImagesDir(homeDir), name), savedAt, savedAt);
	}
	for (const { id } of mediaLibraries) {
		const folder = getLibraryDir(homeDir, id);
		for (const [name, { bytes, savedAt, details }] of Object.entries(scenario.mediaFiles[id] ?? {})) {
			mkdirSync(folder, { recursive: true });
			writeFileSync(join(folder, name), bytes);
			if (details) await recordMediaDetails(join(folder, name), details);
			utimesSync(join(folder, name), savedAt, savedAt);
		}
	}
	for (const { providerId, model } of scenario.pinned) pinModel(paths, { providerId, model, modelName: calculateDefaultModelName(model), translate: createTranslator("pl").translate });
	return { homeDir, paths };
}

export const defaultScenario = {
	hasOmlx: true,
	providers: [
		{ kind: "ollama", name: "Ollama", baseUrl: "http://127.0.0.1:11434" },
		{ kind: "lmstudio", name: "LM Studio", baseUrl: "http://127.0.0.1:1234" },
	],
	pinned: [
		{ providerId: "omlx", model: "Qwen4-35B-A3B-oQ6e-mtp" },
		{ providerId: "omlx", model: "NemoChonk-Nano-95B-A7B-Preview-oQ4e-mtp" },
		{ providerId: "ollama", model: "gemma4:31b" },
	],
	haikuModel: "Qwen4-35B-A3B-oQ6e-mtp",
	modelNames: {},
	omlxModelIds: undefined,
	ollamaModels: [
		{ name: "gemma4:31b", capabilities: ["completion", "tools"] },
		{ name: "qwen3-coder:30b", capabilities: ["completion", "tools"] },
	],
	imageModelIds: [],
	/** By model. A model that is not here only generates. */
	imageModelTasks: {},
	/** What the provider at 192.0.2.10 offers besides its chat models. It has no list but /v1/models. */
	remoteImageModels: [],
	/** Paths the owner chooses in the window of macOS, or a promise of them while it is open. */
	chosenPhotoPaths: [],
	/** The `image_limits` oMLX reports, undefined for a version that reports none. */
	imageLimits: undefined,
	/** Merged into the settings of a fresh install. */
	imageSettings: undefined,
	imageFiles: {},
	generateImage: async () => {
		throw new Error("the test has no image");
	},
	/** What the window of macOS for a recording answers, like `chosenPhotoPaths`. */
	chosenRecordingPaths: [],
	/** The files of each media library by name, like `imageFiles`. */
	mediaFiles: {},
	/** Merged into the settings of a fresh install. */
	studioSettings: undefined,
	/** The voices every speech model of oMLX has. */
	voices: [],
	/** Makes the file of a job of the Studio and resolves to what the router answers about it. */
	makeMedia: async () => {
		throw new Error("the test makes no media");
	},
	/** Names of files the stubbed Trash refuses. */
	lockedImageNames: [],
	isRouterUp: true,
	isOmlxUp: true,
	isOllamaUp: true,
	isOmlxAdminUp: true,
	isRestartPending: false,
	restartFailure: undefined,
	locale: "pl-PL",
	workerLocale: "pl-PL",
};

function assertMessageFits(message, maxBytes, label) {
	const byteCount = Buffer.byteLength(JSON.stringify(message) ?? "");
	if (byteCount > maxBytes) throw new Error(`${label} has ${byteCount} bytes, over the ${maxBytes} Orca allows`);
}

let browserPromise;
const getBrowser = () => (browserPromise ??= chromium.launch());
export const closeBrowser = async () => (await browserPromise)?.close();

function installFrameStub() {
	window.orca = {
		plugin: { request: (name, input) => window.__orcaRequest(name, input), on: () => ({ dispose() {} }) },
		storage: {
			get: async (key) => localStorage.getItem(`orca-storage:${key}`),
			set: async (key, value) => void localStorage.setItem(`orca-storage:${key}`, value),
		},
		get locale() {
			return window.__locale;
		},
	};
	let visibility = "visible";
	Object.defineProperty(Document.prototype, "visibilityState", { configurable: true, get: () => visibility });
	window.__setVisibility = (next) => {
		visibility = next;
		document.dispatchEvent(new Event("visibilitychange"));
	};
}

/**
 * Opens the built panel in Chromium under Orca's content security policy. Its requests go to the real
 * worker handlers on a temporary home, with every outside address answered from fixtures.
 */
/** A double click on one spot of the screen, whatever lies under the pointer at the second click. */
export async function pressTwice(page, button) {
	await button.hover({ force: true });
	const { x, y, width, height } = await button.boundingBox();
	const centre = [x + width / 2, y + height / 2];
	await page.mouse.click(...centre);
	await page.waitForTimeout(120);
	await page.mouse.click(...centre, { clickCount: 2 });
	await page.waitForTimeout(600);
}

export async function openPanel(overrides = {}, { theme = "dark", clock = false, width = 340, height = 560 } = {}) {
	const scenario = { ...defaultScenario, ...overrides };
	const { homeDir, paths } = await createHome(scenario);
	const router = {
		isRestartPending: () => scenario.isRestartPending,
		async restart() {
			if (scenario.restartFailure) throw new Error(scenario.restartFailure);
			scenario.isRestartPending = false;
		},
	};
	const trashDir = join(homeDir, "trash");
	const fetched = [];
	const commands = [];
	const queue = createMediaQueue();
	const imageJob = createImageJob({
		generate: (request, { photos, signal, onStart }) => queue.runInTurn(() => scenario.generateImage(request, { photos, signal, imagesDir: getImagesDir(homeDir) }), { signal, onStart }),
	});
	const createStudioJob = ({ id, libraryId }) =>
		createMediaJob({
			make: async (_request, { input, signal, onStart }) => ({ file: await queue.runInTurn(() => scenario.makeMedia(id, input, { signal, folder: getLibraryDir(homeDir, libraryId) }), { signal, onStart }) }),
		});
	const mediaJobs = Object.fromEntries(mediaKinds.map((kind) => [kind.id, createStudioJob(kind)]));
	const libraryDirs = [getImagesDir(homeDir), ...mediaLibraries.map(({ id }) => getLibraryDir(homeDir, id))];
	const isLibraryPath = (arg) => libraryDirs.some((folder) => arg.startsWith(folder));
	const fetch = createFixtureFetch(scenario, fetched, imageJob, mediaJobs);
	const runFile = (file, args, options) => {
		const command = { file, args, options };
		commands.push(command);
		// Stands in for the macOS Trash: the files move to a folder of this test's own home.
		if (file.endsWith("osascript") && command.args.some(isLibraryPath)) {
			mkdirSync(trashDir, { recursive: true });
			for (const path of command.args.filter(isLibraryPath)) {
				if (existsSync(path) && !scenario.lockedImageNames.includes(basename(path))) renameSync(path, join(trashDir, basename(path)));
			}
		}
		const isFileWindow = args.some((arg) => arg.includes("chooseFile"));
		const answer = isFileWindow ? Promise.resolve(args.includes("public.audio") ? scenario.chosenRecordingPaths : scenario.chosenPhotoPaths).then((chosenPaths) => ({ stdout: JSON.stringify(chosenPaths) })) : Promise.resolve();
		return Object.assign(answer, { child: { stdin: { end: (text) => (command.input = text) } } });
	};
	const worker = await mountWorker({
		default: async (orca) => {
			await saveModelNames(orca, scenario.modelNames);
			const language = await startWorkerLanguage(orca, { systemLocale: scenario.workerLocale, onChange: () => {} });
			registerModelsPanelHandlers(orca, { paths, homeDir, fetch, getNowMs: () => 0, router, language });
			registerImagesPanelHandlers(orca, { homeDir, fetch, runFile, router, translate: language.translate });
			registerStudioPanelHandlers(orca, { paths, homeDir, fetch, runFile, router, translate: language.translate });
		},
	});
	const requests = [];
	const responses = [];
	const outsideRequests = [];
	const consoleProblems = [];

	const context = await (await getBrowser()).newContext({ viewport: { width, height } });
	const page = await context.newPage();
	page.on("console", (message) => {
		if (message.type() === "error" || message.type() === "warning") consoleProblems.push(message.text());
	});
	page.on("pageerror", (error) => consoleProblems.push(String(error)));
	await page.route("**/*", async (route) => {
		const url = new URL(route.request().url());
		if (url.origin !== panelOrigin) {
			outsideRequests.push(url.href);
			return route.abort();
		}
		const file = join(panelDir, url.pathname === "/" ? "index.html" : url.pathname);
		if (!existsSync(file)) return route.fulfill({ status: 404 });
		await route.fulfill({
			body: readFileSync(file),
			headers: { "content-type": contentTypes[extname(file)] ?? "text/plain", "content-security-policy": orcaPanelContentSecurityPolicy },
		});
	});
	await page.exposeFunction("__orcaRequest", async (name, input) => {
		requests.push({ name, input });
		assertMessageIsJson(input, "input");
		assertMessageFits(input, maxRequestBytes, `the request ${name}`);
		const output = await worker.request(name, input);
		assertMessageIsJson(output, `the answer to ${name}`);
		assertMessageFits(output, maxAnswerBytes, `the answer to ${name}`);
		responses.push({ name, output });
		return output;
	});
	await page.addInitScript((locale) => (window.__locale = locale), scenario.locale);
	await page.addInitScript(installFrameStub);
	await page.addInitScript(
		({ colourScheme, variables }) => {
			const applyTheme = () => {
				document.documentElement.className = colourScheme;
				for (const [name, value] of Object.entries(variables)) document.documentElement.style.setProperty(name, value);
			};
			if (document.documentElement) return applyTheme();
			new MutationObserver((_changes, observer) => {
				if (!document.documentElement) return;
				observer.disconnect();
				applyTheme();
			}).observe(document, { childList: true });
		},
		themes[theme],
	);
	if (clock) await page.clock.install({ time: 0 });
	await page.goto(`${panelOrigin}/`);
	await page.getByRole("heading", { name: "Claude Router" }).waitFor();

	return {
		page,
		requests,
		responses,
		fetched,
		outsideRequests,
		consoleProblems,
		scenario,
		paths,
		commands,
		imageJob,
		queue,
		mediaJobs,
		homeDir,
		imagesDir: getImagesDir(homeDir),
		trashDir,
		namesOf: () => requests.map((request) => request.name),
		async close() {
			await context.close();
			await worker.deactivate();
		},
	};
}

export async function eventually(check) {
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

export async function runWithPanel(overrides, options, body) {
	const panel = await openPanel(overrides, options);
	try {
		await body(panel);
		assert.deepEqual(panel.outsideRequests, [], "requests that would have left the machine");
		assert.deepEqual(panel.consoleProblems, [], "console errors and warnings");
	} finally {
		await panel.close();
	}
}
