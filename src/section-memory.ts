import { createSection } from "orca-plugin-ui";
import { setFocusKey } from "./panel-elements.ts";

/** Which sections the owner collapsed, kept across redraws and saved by the caller. */
export type SectionMemory = {
	isExpanded(sectionId: string): boolean;
	setExpanded(sectionId: string, isExpanded: boolean): void;
};

export function createSectionMemory(collapsedSectionIds: string[], onChange: (collapsedSectionIds: string[]) => void): SectionMemory {
	const collapsedIds = new Set(collapsedSectionIds);
	return {
		isExpanded: (sectionId) => !collapsedIds.has(sectionId),
		setExpanded(sectionId, isExpanded) {
			if (isExpanded) collapsedIds.delete(sectionId);
			else collapsedIds.add(sectionId);
			onChange([...collapsedIds]);
		},
	};
}

export type RememberedSectionOptions = {
	sectionId: string;
	title: string;
	meta?: string;
	actions?: HTMLElement[];
	content: HTMLElement[];
};

export function createRememberedSection(memory: SectionMemory, options: RememberedSectionOptions): HTMLElement {
	const section = createSection({
		title: options.title,
		meta: options.meta,
		actions: options.actions,
		content: options.content,
		isExpanded: memory.isExpanded(options.sectionId),
		onToggle: (isExpanded) => memory.setExpanded(options.sectionId, isExpanded),
	});
	setFocusKey(section.toggleButton, `section:${options.sectionId}`, "toggle");
	return section.element;
}
