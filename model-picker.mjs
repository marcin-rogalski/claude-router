function listOptions(settings) {
	return Array.isArray(settings?.modelPicker?.options) ? settings.modelPicker.options : [];
}

export function listModelPickerOptions(settings) {
	return listOptions(settings).filter((option) => typeof option?.model === "string");
}

export function addModelPickerOption(settings, option) {
	const options = listOptions(settings);
	if (options.some((existing) => existing?.model === option.model)) return settings;
	return { ...settings, modelPicker: { ...settings?.modelPicker, options: [...options, option] } };
}

export function removeModelPickerOption(settings, model) {
	const options = listOptions(settings).filter((option) => option?.model !== model);
	return { ...settings, modelPicker: { ...settings?.modelPicker, options } };
}

export function setModelPickerLabel(settings, model, label) {
	const options = listOptions(settings);
	if (!options.some((option) => option?.model === model && option.label !== label)) return settings;
	return { ...settings, modelPicker: { ...settings.modelPicker, options: options.map((option) => (option?.model === model ? { ...option, label } : option)) } };
}
