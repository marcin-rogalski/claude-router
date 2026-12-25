import type { Translator } from "../runtime/i18n/translator.mjs";
import type { DrawingLimits } from "../runtime/image-size.mjs";
import { createImageLibraryView } from "./image-library-view.ts";
import { createImagesStore } from "./images-store.ts";
import { createImagesView } from "./images-view.ts";
import { createImageLibraryPort, createLibraryStore } from "./library-store.ts";
import { createPhotosStore } from "./photos-store.ts";
import type { ModelNames } from "./protocol.ts";
import type { RouterAdminPort } from "./router-admin-port.ts";
import type { SectionMemory } from "./section-memory.ts";
import type { StudioSection } from "./studio-section.ts";

export type ImagesSectionActions = {
	openModels(): void;
	openProviders(): void;
	openImageSizes(limits: DrawingLimits | undefined, onClose: () => void): void;
};

/** Draws the images of the Studio: the form, the result and the library below. */
export function createImagesSection(admin: RouterAdminPort, actions: ImagesSectionActions, sections: SectionMemory, translator: Translator): StudioSection {
	const { translate } = translator;
	let modelNames: ModelNames = {};
	const imagesStore = createImagesStore(admin, translate, { onFileMade: () => void libraryStore.refresh() });
	const libraryStore = createLibraryStore(createImageLibraryPort(admin), translate, { trashIncompleteText: "library.trashIncomplete", onMovedToTrash: imagesStore.forget });
	const photosStore = createPhotosStore(admin, translate, { onFirstPhotoAdded: () => imagesView.followPhotoSize() });
	const libraryView = createImageLibraryView(
		libraryStore,
		{ getModelNames: () => modelNames, reuseImage: (details) => imagesView.fillForm(details), editImage: (path) => imagesView.editImage(path) },
		sections,
		translator,
	);
	const imagesView = createImagesView(imagesStore, photosStore, { ...actions, listTimings: () => libraryStore.getState().timings }, libraryView.element, translator);
	libraryStore.subscribe(libraryView.sync);
	libraryStore.subscribe(imagesView.syncEstimate);
	imagesStore.subscribe(imagesView.sync);
	photosStore.subscribe(imagesView.sync);

	return {
		element: imagesView.element,
		refresh() {
			void imagesStore.refresh();
			void libraryStore.refresh();
		},
		clearStartErrors: imagesStore.clearStartError,
		pollJobs() {
			imagesView.syncElapsed();
			void imagesStore.pollRunningJob();
		},
		showPanelState(state) {
			modelNames = state.config?.modelNames ?? {};
			imagesView.showPanelState(state);
		},
	};
}
