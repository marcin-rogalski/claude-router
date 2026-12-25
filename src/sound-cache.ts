const maxKeptSounds = 4;

type SoundPart = { base64: string; byteCount: number };

/** Keeps the last few sounds as addresses the panel can play, so a refresh does not cut off the one being played. */
export function createSoundCache(readPart: (path: string, start: number) => Promise<SoundPart>) {
	const urlsByPath = new Map<string, Promise<string>>();

	async function loadUrl(path: string): Promise<string> {
		const parts: Uint8Array<ArrayBuffer>[] = [];
		let start = 0;
		for (;;) {
			const { base64, byteCount } = await readPart(path, start);
			const bytes = Uint8Array.from(atob(base64), (character) => character.charCodeAt(0));
			parts.push(bytes);
			start += bytes.length;
			if (start >= byteCount || bytes.length === 0) return URL.createObjectURL(new Blob(parts, { type: "audio/wav" }));
		}
	}

	return {
		getUrl(path: string): Promise<string> {
			const url = urlsByPath.get(path) ?? loadUrl(path);
			urlsByPath.delete(path);
			urlsByPath.set(path, url);
			url.catch(() => urlsByPath.delete(path));
			const [oldestPath] = urlsByPath.keys();
			if (urlsByPath.size > maxKeptSounds) {
				void urlsByPath.get(oldestPath)!.then(URL.revokeObjectURL, () => {});
				urlsByPath.delete(oldestPath);
			}
			return url;
		},
	};
}
