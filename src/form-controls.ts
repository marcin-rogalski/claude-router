export type SelectOption = { value: string; label: string; isDisabled?: boolean };

export type SelectOptions = { value: string; options: SelectOption[]; onChange?: (value: string) => void };

export function setSelectOptions(select: HTMLSelectElement, options: SelectOption[], value: string): void {
	select.replaceChildren(
		...options.map(({ value: optionValue, label, isDisabled }) => {
			const option = document.createElement("option");
			option.value = optionValue;
			option.textContent = label;
			option.disabled = isDisabled ?? false;
			return option;
		}),
	);
	select.value = value;
}

/** A native select in the design system's input style, which has no select of its own. */
export function createSelect({ value, options, onChange }: SelectOptions): HTMLSelectElement {
	const select = document.createElement("select");
	select.className = "ds-input router-select";
	setSelectOptions(select, options, value);
	if (onChange) select.addEventListener("change", () => onChange(select.value));
	return select;
}

export function createTextArea({ placeholder, rows, onInput }: { placeholder: string; rows: number; onInput: () => void }): HTMLTextAreaElement {
	const textArea = document.createElement("textarea");
	textArea.className = "ds-input router-textarea";
	textArea.rows = rows;
	textArea.placeholder = placeholder;
	textArea.addEventListener("input", onInput);
	return textArea;
}

/** Leaves the options alone while they are the same: replacing them would close an open list. */
export function createSelectSync(select: HTMLSelectElement) {
	let drawnKey = "";
	return (options: SelectOption[], value: string) => {
		const nextKey = JSON.stringify(options);
		if (nextKey !== drawnKey) setSelectOptions(select, options, value);
		drawnKey = nextKey;
		if (select.value !== value) select.value = value;
	};
}
