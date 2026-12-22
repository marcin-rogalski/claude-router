import { execFile } from "node:child_process";
import { homedir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

const routerLabel = "com.marcinrogalski.claude-router";
const runFile = promisify(execFile);

export async function startRouter() {
	const domain = `gui/${process.getuid()}`;
	try {
		await runFile("/bin/launchctl", ["kickstart", `${domain}/${routerLabel}`]);
	} catch {
		const plistPath = join(homedir(), "Library", "LaunchAgents", `${routerLabel}.plist`);
		await runFile("/bin/launchctl", ["bootstrap", domain, plistPath]);
	}
}
