import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { MediaError } from "./media-error.mjs";

async function readRegularFile(path, { maxBytes, canFollowLinks }) {
	let file;
	try {
		// Every check reads this open file, so replacing it meanwhile changes nothing. Without O_NONBLOCK a named pipe would never open.
		file = await open(path, constants.O_RDONLY | constants.O_NONBLOCK | (canFollowLinks ? 0 : constants.O_NOFOLLOW));
		if (!(await file.stat()).isFile()) throw new MediaError("notAFile", { path }, `${path} is not a file`);
		const chunks = [];
		for await (const chunk of file.createReadStream({ end: maxBytes, autoClose: false })) chunks.push(chunk);
		return Buffer.concat(chunks);
	} catch (error) {
		if (error instanceof MediaError) throw error;
		if (error.code === "ENOENT") throw new MediaError("fileGone", { path }, `there is no file ${path}`);
		if (error.code === "ELOOP") throw new MediaError("fileIsLink", { path }, `${path} is a link to another file now`);
		const reason = error.code ?? error.message;
		throw new MediaError("fileNotReadable", { path, reason }, `cannot read ${path} (${reason})`);
	} finally {
		await file?.close();
	}
}

/**
 * Creates a reader whose files together get `timeoutMs`: a file on a disk that is gone, or one iCloud has to fetch,
 * may never open. It reads one byte more than `maxBytes` of a larger file, so the caller sees that it is too large.
 * @param {{ signal?: AbortSignal, timeoutMs: number }} options
 * @returns {(path: string, limits: { maxBytes: number, canFollowLinks: boolean }) => Promise<Buffer>}
 */
export function createFileReader({ signal, timeoutMs }) {
	signal?.throwIfAborted();
	const timeoutSignal = AbortSignal.timeout(timeoutMs);
	const givingUp = AbortSignal.any([timeoutSignal, ...(signal ? [signal] : [])]);
	const givenUp = new Promise((_resolve, reject) => givingUp.addEventListener("abort", () => reject(givingUp.reason), { once: true }));
	// The time limit also runs out after everything was read.
	givenUp.catch(() => {});
	return async function readFile(path, limits) {
		try {
			return await Promise.race([readRegularFile(path, limits), givenUp]);
		} catch (error) {
			if (error !== timeoutSignal.reason) throw error;
			const seconds = timeoutMs / 1000;
			throw new MediaError("fileTooSlow", { path, seconds }, `${path} could not be read in ${seconds} s, so nothing was sent`);
		}
	};
}
