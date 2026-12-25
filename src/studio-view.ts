import { createTabs } from "orca-plugin-ui";
import type { Translator } from "../runtime/i18n/translator.mjs";
import { mediaLibraries } from "../runtime/media-kinds.mjs";
import { createImagesSection, type ImagesSectionActions } from "./images-section.ts";
import { createMediaSection } from "./media-section.ts";
import type { MediaViewActions } from "./media-view.ts";
import { createElement } from "./panel-elements.ts";
import type { RouterAdminPort } from "./router-admin-port.ts";
import type { SectionMemory } from "./section-memory.ts";
import type { StudioSection } from "./studio-section.ts";
import { studioTabs, type StudioTab } from "./studio-tabs.ts";

export type StudioViewOptions = {
	admin: RouterAdminPort;
	actions: ImagesSectionActions & MediaViewActions;
	sections: SectionMemory;
	initialTab?: StudioTab;
	onTabChange?(tab: StudioTab): void;
};

/** Draws the Studio with a tab for each group of media. Every tab keeps its form while another one is shown. */
export function createStudioView({ admin, actions, sections, initialTab = "images", onTabChange }: StudioViewOptions, translator: Translator): StudioSection {
	const { translate } = translator;
	const sectionsByTab = new Map<StudioTab, StudioSection>([
		["images", createImagesSection(admin, actions, sections, translator)],
		...mediaLibraries.map(({ id }): [StudioTab, StudioSection] => [id, createMediaSection(id, admin, actions, sections, translator)]),
	]);
	const tabs = createTabs({
		label: translate("studio.tabsLabel"),
		value: initialTab,
		items: studioTabs.map((id) => ({ id, label: translate(`studio.tab.${id}`) })),
		onChange: (tab) => {
			showTab();
			getShown().refresh();
			onTabChange?.(tab as StudioTab);
		},
	});
	tabs.element.classList.add("router-studio-tabs");
	const getShown = () => sectionsByTab.get(tabs.getValue() as StudioTab)!;
	const content = createElement("router-studio__content");
	const showTab = () => content.replaceChildren(getShown().element);
	showTab();

	return {
		element: createElement("router-studio", tabs.element, content),
		refresh: () => getShown().refresh(),
		clearStartErrors: () => sectionsByTab.forEach((section) => section.clearStartErrors()),
		pollJobs: () => getShown().pollJobs(),
		showPanelState: (state) => sectionsByTab.forEach((section) => section.showPanelState(state)),
	};
}
