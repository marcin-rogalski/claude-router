import { dirname } from "node:path";
import { createImageLibrary, createPreviewUrl } from "./image-library.mjs";
import { copyText, moveToTrash, showInFinder } from "./mac-desktop.mjs";
import { findImageFile, getImagesDir, getImageSize, isImagePath } from "./runtime/image-files.mjs";
import { routerUrl } from "./runtime/router-port.mjs";

const requestTimeoutMs = 5000;
// Twice the size it is shown at, for a sharp picture on a Retina display.
const previewSidePx = 768;

export function registerImagesPanelHandlers(orca, { homeDir, fetch, runFile, router, translate }) {
	const imagesDir = getImagesDir(homeDir);
	const library = createImageLibrary({ imagesDir });

	async function fetchImageJob(method, imageRequest) {
		// A router from before this address would forward the request, and the prompt in it, to Anthropic.
		if (router.isRestartPending()) throw new Error(translate("images.routerOutdated"));
		let response;
		try {
			response = await fetch(`${routerUrl}/images/job`, {
				method,
				...(imageRequest && { headers: { "content-type": "application/json" }, body: JSON.stringify(imageRequest) }),
				signal: AbortSignal.timeout(requestTimeoutMs),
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
		return findImageFile(path);
	}

	async function getImagePath(path) {
		if (!(await findImage(path))) throw new Error(translate("images.fileGone"));
		return path;
	}

	orca.panels.handle("images.getJob", () => fetchImageJob("GET"));

	orca.panels.handle("images.startJob", async ({ prompt, size, seed, providerId, model }) => {
		await fetchImageJob("GET");
		return fetchImageJob("POST", { prompt, size, seed, providerId, model });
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
		const remaining = await Promise.all(files.map(({ path }) => findImageFile(path)));
		return { remainingPaths: remaining.filter((file) => file !== undefined).map(({ path }) => path) };
	});

	orca.panels.handle("images.showInFinder", async ({ path }) => {
		await showInFinder(await getImagePath(path), { runFile });
	});

	orca.panels.handle("images.copyPath", async ({ path }) => {
		await copyText(await getImagePath(path), { runFile });
	});
}
