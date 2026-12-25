export async function showInFinder(path, { runFile }) {
	await runFile("/usr/bin/open", ["-R", path]);
}

export async function copyText(text, { runFile }) {
	// Without a UTF-8 locale pbcopy reads the bytes as Mac OS Roman and breaks every letter outside ASCII.
	const copying = runFile("/usr/bin/pbcopy", [], { env: { LC_CTYPE: "UTF-8" } });
	copying.child.stdin.end(text);
	await copying;
}

const moveToTrashScript = `
ObjC.import("Foundation");
function run(paths) {
	for (const path of paths) $.NSFileManager.defaultManager.trashItemAtURLResultingItemURLError($.NSURL.fileURLWithPath(path), null, null);
}`;

/** Asks macOS to move the files to the Trash. A file it could not move stays where it is, so the caller looks which ones remain. */
export async function moveToTrash(paths, { runFile }) {
	await runFile("/usr/bin/osascript", ["-l", "JavaScript", "-e", moveToTrashScript, ...paths]);
}
