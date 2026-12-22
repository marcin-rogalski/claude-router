import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createTranslator } from "./i18n/translator.mjs";
import { decideToolUse } from "./local-model-approval.mjs";
import { routerUrl } from "./router-port.mjs";

async function readStdin() {
	const chunks = [];
	for await (const chunk of process.stdin) chunks.push(chunk);
	return Buffer.concat(chunks).toString("utf8");
}

// The plugin worker writes the language it learned from Orca beside this file; without one the system's decides.
function readLocale() {
	try {
		return readFileSync(join(dirname(fileURLToPath(import.meta.url)), "locale.txt"), "utf8").trim();
	} catch {
		return Intl.DateTimeFormat().resolvedOptions().locale;
	}
}

const output = await decideToolUse(JSON.parse(await readStdin()), {
	routerUrl,
	baseUrl: process.env.ANTHROPIC_BASE_URL,
	fetch,
	translate: createTranslator(readLocale()).translate,
});
if (output) process.stdout.write(JSON.stringify(output));
