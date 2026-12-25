import type { Translator } from "../runtime/i18n/translator.mjs";
import { calculateEnlargement } from "../runtime/image-size.mjs";
import { getModelName } from "../model-names.mjs";
import { openFileDialog, type FileDialogOptions, type FileFact } from "./file-dialog.ts";
import { formatImageName, formatSavedAt, getImageNameFromPath } from "./format.ts";
import { formatImageSize } from "./image-sizes.ts";
import { createPictureElement } from "./panel-elements.ts";
import type { ImageDetails, ImagePreview, LibraryImage, ModelNames } from "./protocol.ts";

export type ImageDialogActions = Pick<FileDialogOptions<ImagePreview>, "findPreview" | "showInFinder" | "copyPath" | "requestTrash"> & {
	reuseImage(details: ImageDetails): void;
	editImage(path: string): void;
};

/** Shows one image of the library with everything known about it. */
export function openImageDialog(translator: Translator, { image, modelNames }: { image: LibraryImage; modelNames: ModelNames }, { reuseImage, editImage, ...fileActions }: ImageDialogActions): void {
	const { translate, locale } = translator;
	const { path, details, savedAtMs } = image;
	const name = formatImageName(image.name);

	function describeSize(fileSize: string | undefined): string | undefined {
		const drawnSize = details?.drawnSize;
		if (fileSize === undefined) return undefined;
		const isEnlarged = drawnSize !== undefined && calculateEnlargement(drawnSize, fileSize) > 1;
		return isEnlarged ? translate("library.sizeEnlarged", { size: formatImageSize(fileSize), drawnSize: formatImageSize(drawnSize) }) : formatImageSize(fileSize);
	}

	const listFacts = (preview?: ImagePreview): FileFact[] => [
		{ label: translate("images.prompt"), value: details?.prompt },
		{ label: translate("library.madeFrom"), value: details?.photoPaths?.map(getImageNameFromPath).join(", "), title: details?.photoPaths?.join("\n") },
		{ label: translate("images.model"), value: details ? getModelName(modelNames, details.providerId, details.model) : undefined },
		{ label: translate("images.size"), value: describeSize(preview?.size ?? details?.size) },
		{ label: translate("images.seed"), value: details?.seed?.toString() },
		{ label: translate("images.steps"), value: details?.steps?.toString() },
		{ label: translate("library.duration"), value: details?.seconds === undefined ? undefined : translate("library.seconds", { seconds: details.seconds }) },
		{ label: translate("library.date"), value: formatSavedAt(savedAtMs, locale) },
	];

	openFileDialog(translator, {
		path,
		name,
		listFacts,
		createPreviewElement: ({ previewUrl }) => createPictureElement(previewUrl, name),
		loadingText: translate("images.loadingPreview"),
		noDetailsText: details ? undefined : translate("library.noDetails"),
		fileActions: [{ label: translate("library.edit"), run: () => editImage(path) }],
		reuse: () => details && reuseImage(details),
		...fileActions,
	});
}
