import type { Translator } from "../runtime/i18n/translator.mjs";
import { formatImageName } from "./format.ts";
import { openImageDialog } from "./image-dialog.ts";
import type { LibraryStore } from "./library-store.ts";
import { createLibraryView, type LibraryTexts } from "./library-view.ts";
import type { ImageDetails, ImagePreview, LibraryImage, ModelNames } from "./protocol.ts";
import type { SectionMemory } from "./section-memory.ts";

const texts: LibraryTexts = {
	title: "library.title",
	loading: "library.loading",
	loadFailed: "library.loadFailed",
	empty: "library.empty",
	nothingFound: "library.nothingFound",
	showFile: "library.showImage",
	selectFile: "library.selectImage",
	trashTitle: "library.trashTitle",
};

export type ImageLibraryStore = LibraryStore<LibraryImage, ImagePreview>;

export type ImageLibraryActions = { getModelNames(): ModelNames; reuseImage(details: ImageDetails): void; editImage(path: string): void };

export function createImageLibraryView(store: ImageLibraryStore, { getModelNames, reuseImage, editImage }: ImageLibraryActions, sections: SectionMemory, translator: Translator) {
	const { findPreview, showInFinder, copyPath } = store;
	return createLibraryView(
		store,
		{
			sectionId: "library",
			texts,
			layout: "tiles",
			describeFile: ({ name, details }) => ({ name: formatImageName(name), tooltip: details?.prompt.slice(0, 200) ?? formatImageName(name) }),
			openFile: (image, requestTrash) => openImageDialog(translator, { image, modelNames: getModelNames() }, { findPreview, showInFinder, copyPath, reuseImage, editImage, requestTrash }),
			edit: { getLabel: (name) => translator.translate("library.editImage", { name }), editFile: editImage },
		},
		sections,
		translator,
	);
}
