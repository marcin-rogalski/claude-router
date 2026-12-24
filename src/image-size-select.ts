import type { Translate } from "../runtime/i18n/translator.mjs";
import { createSelect, type SelectOption } from "./form-controls.ts";

// The provider decides which sizes its model takes; it refuses the others with a reason the panel shows.
const offeredSizes = ["1024x1024", "1536x1024", "1024x1536", "1344x768", "768x1344"];

export const formatImageSize = (size: string) => size.replace("x", " × ");

export function listImageSizeOptions(chosenSizes: (string | undefined)[], translate: Translate): SelectOption[] {
	const otherSizes = chosenSizes.filter((size) => size !== undefined && !offeredSizes.includes(size)) as string[];
	const sizes = [...new Set([...otherSizes, ...offeredSizes])];
	return [{ value: "", label: translate("images.sizeAuto") }, ...sizes.map((size) => ({ value: size, label: formatImageSize(size) }))];
}

export function createImageSizeSelect(chosenSize: string | undefined, translate: Translate, onChange: (size: string | undefined) => void): HTMLSelectElement {
	return createSelect({ value: chosenSize ?? "", options: listImageSizeOptions([chosenSize], translate), onChange: (value) => onChange(value || undefined) });
}
