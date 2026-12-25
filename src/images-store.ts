import type { Translate } from "../runtime/i18n/translator.mjs";
import { createJobStore, type JobState, type JobStore } from "./job-store.ts";
import type { GeneratedImage, ImagePreview, ImageRequest } from "./protocol.ts";
import type { RouterAdminPort } from "./router-admin-port.ts";

type ImageResult = { image: GeneratedImage };

export type ImagesState = JobState<ImageRequest, ImageResult, ImagePreview>;
export type ImagesStore = JobStore<ImageRequest, ImageResult, ImagePreview>;

export const createImagesStore = (admin: RouterAdminPort, translate: Translate, options?: { getNowMs?: () => number; onFileMade?: () => void }): ImagesStore =>
	createJobStore(
		{
			getJob: () => admin.getImageJob(),
			startJob: (request) => admin.startImageJob(request),
			cancelJob: () => admin.cancelImageJob(),
			getPath: ({ image }) => image.path,
			findPreview: (path) => admin.findImagePreview(path),
			showInFinder: (path) => admin.showImageInFinder(path),
			copyPath: (path) => admin.copyImagePath(path),
		},
		translate,
		options,
	);
