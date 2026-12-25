import "orca-plugin-ui/ui.css";
import "./panel.css";
import { createTranslator } from "../runtime/i18n/translator.mjs";
import { createOrcaFrameRouterAdmin, type OrcaFramePlugin } from "./orca-frame-router-admin.ts";
import { mountPanel } from "./panel.ts";
import { panelTabs, type PanelTab } from "./panel-store.ts";
import { studioTabs, type StudioTab } from "./studio-tabs.ts";

type OrcaFrame = {
	/** Orca's UI language as a BCP-47 tag, or the browser's when Orca gave none. */
	locale: string;
	plugin: OrcaFramePlugin;
	storage: { get(key: string): Promise<unknown>; set(key: string, value: string): Promise<void> };
};

const selectedTabKey = "selectedTab";
const selectedStudioTabKey = "selectedStudioTab";
// Version 0.13.1 knows the Studio by this name, so the saved tab opens in both.
const savedStudioTab = "images";
const collapsedSectionsKey = "collapsedSections";
const localeCheckEveryMs = 1000;
const localeReportTimeoutMs = 3000;

async function findCollapsedSectionIds(frame: OrcaFrame): Promise<string[]> {
	try {
		const saved = await frame.storage.get(collapsedSectionsKey);
		const ids: unknown = typeof saved === "string" ? JSON.parse(saved) : [];
		return Array.isArray(ids) ? ids.filter((id): id is string => typeof id === "string") : [];
	} catch {
		return [];
	}
}

async function findSavedText(frame: OrcaFrame, key: string): Promise<unknown> {
	return frame.storage.get(key).catch(() => undefined);
}

async function findSavedTab(frame: OrcaFrame): Promise<PanelTab | undefined> {
	const saved = await findSavedText(frame, selectedTabKey);
	return saved === savedStudioTab ? "studio" : panelTabs.find((tab) => tab === saved);
}

async function findSavedStudioTab(frame: OrcaFrame): Promise<StudioTab | undefined> {
	const saved = await findSavedText(frame, selectedStudioTabKey);
	return studioTabs.find((tab) => tab === saved);
}

// Only a panel can read Orca's language, so the worker learns it here for the status bar, its messages and the approval hook.
async function recordLocale(frame: OrcaFrame, locale: string): Promise<void> {
	try {
		await frame.plugin.request("language.set", { locale }, { timeoutMs: localeReportTimeoutMs });
	} catch {
		// The worker keeps the language it had; the panel itself does not depend on it.
	}
}

async function start() {
	const frame = (globalThis as unknown as { orca: OrcaFrame }).orca;
	const admin = createOrcaFrameRouterAdmin(frame.plugin);
	let tab = await findSavedTab(frame);
	let studioTab = await findSavedStudioTab(frame);
	let collapsedSectionIds = await findCollapsedSectionIds(frame);
	let drawnLocale: string | undefined;
	let isDrawing = false;
	let stopPanel: (() => void) | undefined;

	async function drawPanel() {
		isDrawing = true;
		const locale = frame.locale;
		await recordLocale(frame, locale);
		drawnLocale = locale;
		stopPanel?.();
		const translator = createTranslator(locale);
		document.documentElement.lang = translator.language;
		stopPanel = mountPanel(document.body, admin, translator, {
			initialTab: tab,
			onTabChange: (selectedTab) => {
				tab = selectedTab;
				void frame.storage.set(selectedTabKey, selectedTab === "studio" ? savedStudioTab : selectedTab).catch(() => undefined);
			},
			initialStudioTab: studioTab,
			onStudioTabChange: (selectedTab) => {
				studioTab = selectedTab;
				void frame.storage.set(selectedStudioTabKey, selectedTab).catch(() => undefined);
			},
			initialCollapsedSectionIds: collapsedSectionIds,
			onCollapsedSectionsChange: (ids) => {
				collapsedSectionIds = ids;
				void frame.storage.set(collapsedSectionsKey, JSON.stringify(ids)).catch(() => undefined);
			},
		});
		isDrawing = false;
	}

	await drawPanel();
	// Orca sends no event when its language changes, but the frame's `locale` follows it.
	setInterval(() => {
		if (!isDrawing && frame.locale !== drawnLocale) void drawPanel();
	}, localeCheckEveryMs);
}

void start();
