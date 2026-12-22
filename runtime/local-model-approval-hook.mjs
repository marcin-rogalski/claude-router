import { decideToolUse } from "./local-model-approval.mjs";

const routerUrl = "http://127.0.0.1:8098";

async function readStdin() {
	const chunks = [];
	for await (const chunk of process.stdin) chunks.push(chunk);
	return Buffer.concat(chunks).toString("utf8");
}

const output = await decideToolUse(JSON.parse(await readStdin()), {
	routerUrl,
	baseUrl: process.env.ANTHROPIC_BASE_URL,
	fetch,
});
if (output) process.stdout.write(JSON.stringify(output));
