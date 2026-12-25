/** A failure of a job of the Studio. `message` is English for agents; the panel translates `code` with `params`. */
export class MediaError extends Error {
	constructor(code, params, message) {
		super(message);
		this.name = "MediaError";
		this.code = code;
		this.params = params;
	}
}
