const bytesPerSecond = 48_000;

/** A silent mono WAV of 16 bits at 24 kHz, as the speech servers send it. */
export function createWav({ seconds }) {
	const soundBytes = seconds * bytesPerSecond;
	const header = Buffer.alloc(44);
	header.write("RIFF", 0, "latin1");
	header.writeUInt32LE(36 + soundBytes, 4);
	header.write("WAVEfmt ", 8, "latin1");
	header.writeUInt32LE(16, 16);
	header.writeUInt16LE(1, 20);
	header.writeUInt16LE(1, 22);
	header.writeUInt32LE(bytesPerSecond / 2, 24);
	header.writeUInt32LE(bytesPerSecond, 28);
	header.writeUInt16LE(2, 32);
	header.writeUInt16LE(16, 34);
	header.write("data", 36, "latin1");
	header.writeUInt32LE(soundBytes, 40);
	return Buffer.concat([header, Buffer.alloc(soundBytes)]);
}
