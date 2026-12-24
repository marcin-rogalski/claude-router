/** Reads a provider's answer to its end, or throws `ANSWER_TOO_LARGE` and closes it once it is over `maxBytes`. */
export async function readAnswer(answer, maxBytes) {
	const chunks = [];
	let byteCount = 0;
	for await (const chunk of answer) {
		byteCount += chunk.length;
		if (byteCount > maxBytes) throw Object.assign(new Error(`the answer is over ${maxBytes / 1024 ** 2} MB`), { code: "ANSWER_TOO_LARGE" });
		chunks.push(chunk);
	}
	return Buffer.concat(chunks);
}
