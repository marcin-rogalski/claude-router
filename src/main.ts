import "orca-plugin-ui/ui.css";
import "./panel.css";
import { createOrcaFrameRouterAdmin, type OrcaFramePlugin } from "./orca-frame-router-admin.ts";
import { mountPanel } from "./panel.ts";
import type { PanelTab } from "./panel-store.ts";

type OrcaFrame = {
	plugin: OrcaFramePlugin;
	storage: { get(key: string): Promise<unknown>; set(key: string, value: string): Promise<void> };
};

const selectedTabKey = "selectedTab";
const collapsedSectionsKey = "collapsedSections";

async function findCollapsedSectionIds(frame: OrcaFrame): Promise<string[]> {
	try {
		const saved = await frame.storage.get(collapsedSectionsKey);
		const ids: unknown = typeof saved === "string" ? JSON.parse(saved) : [];
		return Array.isArray(ids) ? ids.filter((id): id is string => typeof id === "string") : [];
	} catch {
		return [];
	}
}

async function findSavedTab(frame: OrcaFrame): Promise<PanelTab | undefined> {
	try {
		const saved = await frame.storage.get(selectedTabKey);
		return saved === "providers" || saved === "models" ? saved : undefined;
	} catch {
		return undefined;
	}
}

async function start() {
	const frame = (globalThis as unknown as { orca: OrcaFrame }).orca;
	mountPanel(document.body, createOrcaFrameRouterAdmin(frame.plugin), {
		initialTab: await findSavedTab(frame),
		onTabChange: (tab) => void frame.storage.set(selectedTabKey, tab).catch(() => undefined),
		initialCollapsedSectionIds: await findCollapsedSectionIds(frame),
		onCollapsedSectionsChange: (ids) => void frame.storage.set(collapsedSectionsKey, JSON.stringify(ids)).catch(() => undefined),
	});
}

void start();
