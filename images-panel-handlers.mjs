import { basename, dirname } from "node:path";
import { copyText, showInFinder } from "./mac-desktop.mjs";
import { createPreview, findImageFile, getImagesDir, isImagePath, listImageFiles } from "./runtime/image-files.mjs";
import { routerUrl } from "./runtime/router-port.mjs";

const requestTimeoutMs = 5000;
const maxRecentImages = 9;
// Twice the size they are shown at, for sharp pictures on a Retina display.
const thumbnailSidePx = 240;
const previewSidePx = 768;

async function createPreviewUrl(path, sidePx) {
	const { data, mimeType } = await createPreview(path, { sidePx });
	return `data:${mimeType};base64,${data}`;
}

export function registerImagesPanelHandlers(orca, { homeDir, fetch, runFile, router, translate }) {
	const imagesDir = getImagesDir(homeDir);
	let thumbnailsByKey = new Map();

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
	async function hasImage(path) {
		if (typeof path !== "string" || dirname(path) !== imagesDir || !isImagePath(path)) throw new Error(translate("images.outsideFolder", { folder: imagesDir }));
		return (await findImageFile(path)) !== undefined;
	}

	async function getImagePath(path) {
		if (!(await hasImage(path))) throw new Error(translate("images.fileGone"));
		return path;
	}

	async function findThumbnail({ path, savedAtMs }) {
		const key = `${savedAtMs}:${path}`;
		const thumbnail = thumbnailsByKey.get(key) ?? (await createPreviewUrl(path, thumbnailSidePx).catch(() => undefined));
		return { key, thumbnail };
	}

	orca.panels.handle("images.getJob", () => fetchImageJob("GET"));

	orca.panels.handle("images.startJob", async ({ prompt, size, seed }) => {
		await fetchImageJob("GET");
		return fetchImageJob("POST", { prompt, size, seed });
	});

	orca.panels.handle("images.cancelJob", () => fetchImageJob("DELETE"));

	orca.panels.handle("images.listRecent", async () => {
		const files = (await listImageFiles(imagesDir)).slice(0, maxRecentImages);
		const thumbnails = await Promise.all(files.map(findThumbnail));
		thumbnailsByKey = new Map(thumbnails.filter(({ thumbnail }) => thumbnail !== undefined).map(({ key, thumbnail }) => [key, thumbnail]));
		return files.map(({ path, savedAtMs }, index) => ({ path, name: basename(path), savedAtMs, thumbnailUrl: thumbnails[index].thumbnail ?? null }));
	});

	orca.panels.handle("images.findPreview", async ({ path }) => ((await hasImage(path)) ? { previewUrl: await createPreviewUrl(path, previewSidePx) } : null));

	orca.panels.handle("images.showInFinder", async ({ path }) => {
		await showInFinder(await getImagePath(path), { runFile });
	});

	orca.panels.handle("images.copyPath", async ({ path }) => {
		await copyText(await getImagePath(path), { runFile });
	});
}
