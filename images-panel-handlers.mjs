import { basename, dirname } from "node:path";
import { createFileChoice } from "./file-choice.mjs";
import { createImageLibrary, createPreviewUrl } from "./image-library.mjs";
import { chooseImageFiles } from "./mac-desktop.mjs";
import { createPanelFiles, resolveLink, translateMediaErrors } from "./panel-files.mjs";
import { fetchRouterJob } from "./router-jobs.mjs";
import { getImagesDir, getImageSize, isImagePath } from "./runtime/image-files.mjs";
import { maxPhotoCount } from "./runtime/photo-limits.mjs";
import { assertPhotosAreValid, getPhotoSize, photoReadTimeoutMs, readPhotos, runWithPhotoCopy } from "./runtime/photos.mjs";

// Orca ends a request from the panel after 60 s at the latest.
const photoChoiceAnswerMs = 20 * 1000;
// Twice the size they are shown at, for a sharp picture on a Retina display.
const previewSidePx = 768;
const photoPreviewSidePx = 160;

export function registerImagesPanelHandlers(orca, { homeDir, fetch, runFile, router, translate }) {
	const imagesDir = getImagesDir(homeDir);
	const library = createImageLibrary({ imagesDir });
	const isLibraryPath = (path) => dirname(path) === imagesDir && isImagePath(path);
	const files = createPanelFiles({ isAllowedPath: isLibraryPath, getOutsideText: () => translate("images.outsideFolder", { folder: imagesDir }), runFile, translate });
	const photoChoice = createFileChoice({ chooseFiles: choosePhotoFiles, answerWithinMs: photoChoiceAnswerMs });

	async function choosePhotoFiles() {
		const paths = await chooseImageFiles(translate("images.photosWindowPrompt"), { runFile });
		return Promise.all(paths.map(resolveLink));
	}

	const fetchImageJob = (method, imageRequest) =>
		fetchRouterJob("/images/job", { method, body: imageRequest, hasFiles: imageRequest?.photos !== undefined, busyText: translate("images.routerBusy"), fetch, router, translate });

	// The panel is a web page, so it may not name a file of its own: it can only repeat what the owner chose.
	async function canEditPhoto(path) {
		if (typeof path !== "string") return false;
		if (isLibraryPath(path)) return true;
		return photoChoice.hasChosen(path) || library.hasImageMadeFrom(path);
	}

	/** Reads photos with every failure in the words of the panel. */
	async function readAllowedPhotos(paths, { signal } = {}) {
		for (const path of paths) if (!(await canEditPhoto(path))) throw new Error(translate("images.photoNotAdded", { path }));
		return translateMediaErrors(translate, () => readPhotos(paths, { signal, canFollowLinks: false }));
	}

	async function createPanelPhoto(photo) {
		const [size, previewUrl] = await translateMediaErrors(translate, () => Promise.all([getPhotoSize(photo), runWithPhotoCopy(photo, (copyPath) => createPreviewUrl(copyPath, photoPreviewSidePx))]));
		return { path: photo.path, name: basename(photo.path), previewUrl, size };
	}

	orca.panels.handle("images.choosePhotos", async ({ isWaiting }) => {
		const paths = await photoChoice.findChoice({ isWaiting: isWaiting === true });
		if (paths === undefined) return { photos: null };
		const signal = AbortSignal.timeout(photoReadTimeoutMs);
		const readFiles = [];
		const photos = [];
		const problems = paths.length > maxPhotoCount ? [translate("mediaError.tooManyPhotos", { max: maxPhotoCount })] : [];
		for (const path of paths.slice(0, maxPhotoCount)) {
			try {
				const [photo] = await readAllowedPhotos([path], { signal });
				await translateMediaErrors(translate, async () => assertPhotosAreValid([...readFiles, photo]));
				photos.push(await createPanelPhoto(photo));
				readFiles.push(photo);
			} catch (error) {
				if (signal.aborted) {
					problems.push(translate("mediaError.fileTooSlow", { path, seconds: photoReadTimeoutMs / 1000 }));
					break;
				}
				problems.push(error.message);
			}
		}
		return { photos, problems: [...new Set(problems)] };
	});

	orca.panels.handle("images.listPhotos", async ({ paths }) => {
		const results = await Promise.allSettled(paths.map(async (path) => createPanelPhoto((await readAllowedPhotos([path]))[0])));
		return results.filter(({ status }) => status === "fulfilled").map(({ value }) => value);
	});

	orca.panels.handle("images.getJob", () => fetchImageJob("GET"));

	orca.panels.handle("images.startJob", async ({ prompt, size, seed, providerId, model, photoPaths = [] }) => {
		await fetchImageJob("GET");
		const photos = (await readAllowedPhotos(photoPaths)).map(({ path, bytes }) => ({ path, base64: bytes.toString("base64") }));
		return fetchImageJob("POST", { prompt, size, seed, providerId, model, ...(photos.length > 0 && { photos }) });
	});

	orca.panels.handle("images.cancelJob", () => fetchImageJob("DELETE"));

	orca.panels.handle("images.list", (request) => library.listImages(request ?? {}));

	orca.panels.handle("images.listThumbnails", async ({ paths }) => {
		const images = await Promise.all(paths.map(files.findFile));
		return library.listThumbnails(images.filter((image) => image !== undefined));
	});

	orca.panels.handle("images.findPreview", async ({ path }) => {
		if (!(await files.findFile(path))) return null;
		const [previewUrl, size] = await Promise.all([createPreviewUrl(path, previewSidePx), getImageSize(path).catch(() => null)]);
		return { previewUrl, size };
	});

	orca.panels.handle("images.moveToTrash", ({ paths }) => files.moveToTrash(paths));

	orca.panels.handle("images.showInFinder", ({ path }) => files.showInFinder(path));

	orca.panels.handle("images.copyPath", ({ path }) => files.copyPath(path));
}
