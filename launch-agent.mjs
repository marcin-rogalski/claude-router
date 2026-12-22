export const routerLabel = "dev.claude-router";
export const previousRouterLabel = "com.marcinrogalski.claude-router";
const bootstrapAttemptCount = 10;
const bootstrapRetryDelayMs = 300;

const xmlEntitiesByCharacter = { "&": "&amp;", "<": "&lt;", ">": "&gt;" };

function escapeXml(text) {
	return text.replace(/[&<>]/g, (character) => xmlEntitiesByCharacter[character]);
}

function unescapeXml(text) {
	return text.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
}

export function createLaunchAgentPlist({ nodePath, routerPath, logPath }) {
	return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
	<key>Label</key>
	<string>${routerLabel}</string>
	<key>ProgramArguments</key>
	<array>
		<string>${escapeXml(nodePath)}</string>
		<string>${escapeXml(routerPath)}</string>
	</array>
	<key>RunAtLoad</key>
	<true/>
	<key>KeepAlive</key>
	<true/>
	<key>StandardOutPath</key>
	<string>${escapeXml(logPath)}</string>
	<key>StandardErrorPath</key>
	<string>${escapeXml(logPath)}</string>
</dict>
</plist>
`;
}

export function findNodePathInPlist(plistText) {
	const match = plistText.match(/<key>ProgramArguments<\/key>\s*<array>\s*<string>([^<]*)<\/string>/);
	return match ? unescapeXml(match[1]) : undefined;
}

function getServiceTarget(userId, label = routerLabel) {
	return `gui/${userId}/${label}`;
}

export async function bootOutPreviousRouter({ userId, runFile }) {
	await runFile("/bin/launchctl", ["bootout", getServiceTarget(userId, previousRouterLabel)]).catch(() => undefined);
}

export async function startRouter({ plistPath, userId, runFile }) {
	try {
		await runFile("/bin/launchctl", ["kickstart", getServiceTarget(userId)]);
	} catch {
		await runFile("/bin/launchctl", ["bootstrap", `gui/${userId}`, plistPath]);
	}
}

export async function restartRouter({ plistPath, userId, runFile, wait }) {
	await runFile("/bin/launchctl", ["bootout", getServiceTarget(userId)]).catch(() => undefined);
	for (let attempt = 1; ; attempt += 1) {
		try {
			await runFile("/bin/launchctl", ["bootstrap", `gui/${userId}`, plistPath]);
			return;
		} catch (error) {
			// launchd refuses a bootstrap while the booted-out job is still stopping.
			if (attempt >= bootstrapAttemptCount) throw error;
			await wait(bootstrapRetryDelayMs);
		}
	}
}
