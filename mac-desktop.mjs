export async function showInFinder(path, { runFile }) {
	await runFile("/usr/bin/open", ["-R", path]);
}

export async function copyText(text, { runFile }) {
	// Without a UTF-8 locale pbcopy reads the bytes as Mac OS Roman and breaks every letter outside ASCII.
	const copying = runFile("/usr/bin/pbcopy", [], { env: { LC_CTYPE: "UTF-8" } });
	copying.child.stdin.end(text);
	await copying;
}

const chooseFilesScript = `
function run([prompt, multiple, ...ofType]) {
	const app = Application.currentApplication();
	app.includeStandardAdditions = true;
	app.activate();
	try {
		const chosen = app.chooseFile({ withPrompt: prompt, ofType, multipleSelectionsAllowed: multiple === "multiple" });
		return JSON.stringify([].concat(chosen).map(String));
	} catch (error) {
		const isCancelled = error.errorNumber === -128;
		if (isCancelled) return "[]";
		throw error;
	}
}`;

async function chooseFiles(prompt, { types, isMultiple, runFile }) {
	const { stdout } = await runFile("/usr/bin/osascript", ["-l", "JavaScript", "-e", chooseFilesScript, prompt, isMultiple ? "multiple" : "single", ...types]);
	return JSON.parse(stdout);
}

/** Opens the macOS window for choosing files and waits until the owner is done. Answers with no paths when they cancel. */
export const chooseImageFiles = (prompt, { runFile }) => chooseFiles(prompt, { types: ["public.png", "public.jpeg", "org.webmproject.webp"], isMultiple: true, runFile });

/** Like `chooseImageFiles`, for one recording. */
export const chooseAudioFile = (prompt, { runFile }) => chooseFiles(prompt, { types: ["public.audio", "public.mpeg-4", "org.webmproject.webm"], isMultiple: false, runFile });

const moveToTrashScript = `
ObjC.import("Foundation");
function run(paths) {
	for (const path of paths) $.NSFileManager.defaultManager.trashItemAtURLResultingItemURLError($.NSURL.fileURLWithPath(path), null, null);
}`;

/** Asks macOS to move the files to the Trash. A file it could not move stays where it is, so the caller looks which ones remain. */
export async function moveToTrash(paths, { runFile }) {
	await runFile("/usr/bin/osascript", ["-l", "JavaScript", "-e", moveToTrashScript, ...paths]);
}
