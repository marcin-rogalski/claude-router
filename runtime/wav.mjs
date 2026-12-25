const riffHeaderBytes = 12;
const chunkHeaderBytes = 8;

/**
 * Corrects the sizes in the header of a WAV file, because a server that streams writes them before it knows them.
 * Undefined for bytes that are not a WAV file with sound in it.
 * @param {Buffer} bytes
 * @returns {{ bytes: Buffer, soundSeconds: number } | undefined}
 */
export function findPlayableWav(bytes) {
	if (bytes.toString("latin1", 0, 4) !== "RIFF" || bytes.toString("latin1", 8, 12) !== "WAVE") return undefined;
	let bytesPerSecond = 0;
	for (let offset = riffHeaderBytes; offset + chunkHeaderBytes <= bytes.length; ) {
		const id = bytes.toString("latin1", offset, offset + 4);
		const size = bytes.readUInt32LE(offset + 4);
		const contentOffset = offset + chunkHeaderBytes;
		if (id === "fmt " && contentOffset + 12 <= bytes.length) bytesPerSecond = bytes.readUInt32LE(contentOffset + 8);
		if (id === "data") {
			const availableBytes = bytes.length - contentOffset;
			const soundBytes = size === 0 ? availableBytes : Math.min(size, availableBytes);
			if (soundBytes === 0 || bytesPerSecond === 0) return undefined;
			const corrected = Buffer.from(bytes);
			corrected.writeUInt32LE(bytes.length - chunkHeaderBytes, 4);
			corrected.writeUInt32LE(soundBytes, offset + 4);
			return { bytes: corrected, soundSeconds: soundBytes / bytesPerSecond };
		}
		offset = contentOffset + size + (size % 2);
	}
	return undefined;
}
