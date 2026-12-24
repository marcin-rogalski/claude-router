export async function showInFinder(path, { runFile }) {
	await runFile("/usr/bin/open", ["-R", path]);
}

export async function copyText(text, { runFile }) {
	// Without a UTF-8 locale pbcopy reads the bytes as Mac OS Roman and breaks every letter outside ASCII.
	const copying = runFile("/usr/bin/pbcopy", [], { env: { LC_CTYPE: "UTF-8" } });
	copying.child.stdin.end(text);
	await copying;
}
