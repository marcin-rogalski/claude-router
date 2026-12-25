import { lstat, realpath } from "node:fs/promises";
import { basename, dirname } from "node:path";
import { createImageLibrary, createPreviewUrl } from "./image-library.mjs";
import { chooseImageFiles, copyText, moveToTrash, showInFinder } from "./mac-desktop.mjs";
import { createFileChoice } from "./file-choice.mjs";
import { MediaError } from "./runtime/media-error.mjs";
import { getImagesDir, getImageSize, isImagePath } from "./runtime/image-files.mjs";
import { maxPhotoCount } from "./runtime/photo-limits.mjs";
import { assertPhotosAreValid, getPhotoSize, photoReadTimeoutMs, readPhotos, runWithPhotoCopy } from "./runtime/photos.mjs";
import { findSavedFile } from "./runtime/saved-files.mjs";
import { routerUrl } from "./runtime/router-port.mjs";

const requestTimeoutMs = 5000;
// Up to 100 MB of photos go to the router in one request.
const photosTimeoutMs = 30 * 1000;
// Orca ends a request from the panel after 60 s at the latest.
const photoChoiceAnswerMs = 20 * 1000;
// Twice the size they are shown at, for a sharp picture on a Retina display.
const previewSidePx = 768;
const photoPreviewSidePx = 160;

/** The panel never follows a link when it sends a file, so what the owner chose is remembered as the file itself. */
async function resolveLink(path) {
	const isLink = await lstat(path).then((stats) => stats.isSymbolicLink(), () => false);
	return isLink ? realpath(path).catch(() => path) : path;
}

export function registerImagesPanelHandlers(orca, { homeDir, fetch, runFile, router, translate }) {
	const imagesDir = getImagesDir(homeDir);
	const library = createImageLibrary({ imagesDir });
	const photoChoice = createFileChoice({ chooseFiles: choosePhotoFiles, answerWithinMs: photoChoiceAnswerMs });

	async function choosePhotoFiles() {
		const paths = await chooseImageFiles(translate("images.photosWindowPrompt"), { runFile });
		return Promise.all(paths.map(resolveLink));
	}

	async function fetchImageJob(method, imageRequest) {
		// A router from before this address would forward the request, and the prompt in it, to Anthropic.
		if (router.isRestartPending()) throw new Error(translate("images.routerOutdated"));
		let response;
		try {
			response = await fetch(`${routerUrl}/images/job`, {
				method,
				...(imageRequest && { headers: { "content-type": "application/json" }, body: JSON.stringify(imageRequest) }),
				signal: AbortSignal.timeout(imageRequest?.photos ? photosTimeoutMs : requestTimeoutMs),
			});
		} catch (error) {
			throw new Error(translate("images.routerUnreachable", { reason: error.cause?.code ?? error.message }));
		}
		if (response.status === 409) throw new Error(translate("images.routerBusy"));
		const job = await response.json().catch(() => undefined);
		if (!response.ok || typeof job?.phase !== "string") throw new Error(translate("images.routerRefused", { status: response.status }));
		return job;
	}

	// The panel is a web page, so it may name only the images of this one folder.
	async function findImage(path) {
		if (typeof path !== "string" || dirname(path) !== imagesDir || !isImagePath(path)) throw new Error(translate("images.outsideFolder", { folder: imagesDir }));
		return findSavedFile(path);
	}

	async function getImagePath(path) {
		if (!(await findImage(path))) throw new Error(translate("images.fileGone"));
		return path;
	}

	// The panel is a web page, so it may not name a file of its own: it can only repeat what the owner chose.
	async function canEditPhoto(path) {
		if (typeof path !== "string") return false;
		if (dirname(path) === imagesDir && isImagePath(path)) return true;
		return photoChoice.hasChosen(path) || library.hasImageMadeFrom(path);
	}

	/** Reads photos with every failure in the words of the panel. */
	async function readAllowedPhotos(paths, { signal } = {}) {
		for (const path of paths) if (!(await canEditPhoto(path))) throw new Error(translate("images.photoNotAdded", { path }));
		return translateMediaErrors(() => readPhotos(paths, { signal, canFollowLinks: false }));
	}

	async function translateMediaErrors(run) {
		try {
			return await run();
		} catch (error) {
			throw error instanceof MediaError ? new Error(translate(`mediaError.${error.code}`, error.params)) : error;
		}
	}

	async function createPanelPhoto(photo) {
		const [size, previewUrl] = await translateMediaErrors(() => Promise.all([getPhotoSize(photo), runWithPhotoCopy(photo, (copyPath) => createPreviewUrl(copyPath, photoPreviewSidePx))]));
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
				await translateMediaErrors(async () => assertPhotosAreValid([...readFiles, photo]));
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
		const files = await Promise.all(paths.map(findImage));
		return library.listThumbnails(files.filter((file) => file !== undefined));
	});

	orca.panels.handle("images.findPreview", async ({ path }) => {
		if (!(await findImage(path))) return null;
		const [previewUrl, size] = await Promise.all([createPreviewUrl(path, previewSidePx), getImageSize(path).catch(() => null)]);
		return { previewUrl, size };
	});

	orca.panels.handle("images.moveToTrash", async ({ paths }) => {
		const files = (await Promise.all(paths.map(findImage))).filter((file) => file !== undefined);
		if (files.length > 0) await moveToTrash(files.map(({ path }) => path), { runFile });
		const remaining = await Promise.all(files.map(({ path }) => findSavedFile(path)));
		return { remainingPaths: remaining.filter((file) => file !== undefined).map(({ path }) => path) };
	});

	orca.panels.handle("images.showInFinder", async ({ path }) => {
		await showInFinder(await getImagePath(path), { runFile });
	});

	orca.panels.handle("images.copyPath", async ({ path }) => {
		await copyText(await getImagePath(path), { runFile });
	});
}
