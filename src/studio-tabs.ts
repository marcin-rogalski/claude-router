import { mediaLibraries, type MediaLibraryId } from "../runtime/media-kinds.mjs";

/** Images have a form and a library of their own, and every media library has a tab. */
export type StudioTab = "images" | MediaLibraryId;
export const studioTabs: StudioTab[] = ["images", ...mediaLibraries.map(({ id }) => id)];
