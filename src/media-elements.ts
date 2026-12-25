import type { Translate } from "../runtime/i18n/translator.mjs";
import { createElement, createPictureElement } from "./panel-elements.ts";
import type { MediaPreview } from "./protocol.ts";

/** Shows a file of the Studio. A drawing comes from a model, so it is only ever the source of an image and never part of the page. */
export function createMediaPreviewElement({ previewUrl, soundUrl, text }: MediaPreview, name: string, translate: Translate): HTMLElement {
	if (previewUrl !== undefined) {
		const picture = createPictureElement(previewUrl, name);
		picture.className = "router-drawing";
		return picture;
	}
	if (soundUrl !== undefined) {
		const player = document.createElement("audio");
		player.className = "router-player";
		player.controls = true;
		// Orca's frame has no downloads, and "Show in Finder" leads to the file.
		player.setAttribute("controlslist", "nodownload");
		player.src = soundUrl;
		player.setAttribute("aria-label", name);
		return player;
	}
	const transcript = createElement("router-transcript", document.createTextNode(text ?? ""));
	transcript.tabIndex = 0;
	transcript.setAttribute("role", "region");
	transcript.setAttribute("aria-label", translate("studio.transcript"));
	return transcript;
}
