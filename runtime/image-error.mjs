/** A failure of an image job. `message` is English for agents; the panel translates `code` with `params`. */
export class ImageError extends Error {
	constructor(code, params, message) {
		super(message);
		this.name = "ImageError";
		this.code = code;
		this.params = params;
	}
}
