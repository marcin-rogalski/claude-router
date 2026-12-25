import { spawn } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { routerFileNames } from "../runtime-files.mjs";

const sourceDir = fileURLToPath(new URL(".", import.meta.url));

export function findFreePort() {
	return new Promise((resolve) => {
		const probe = http.createServer().listen(0, "127.0.0.1", () => {
			const { port } = probe.address();
			probe.close(() => resolve(port));
		});
	});
}

async function waitForRouter(port) {
	for (let attempt = 0; attempt < 100; attempt += 1) {
		try {
			return await fetch(`http://127.0.0.1:${port}/usage`);
		} catch {
			await new Promise((resolve) => setTimeout(resolve, 50));
		}
	}
	throw new Error("router did not start");
}

// The router asks Anthropic by its real name, so without this a test would leave the Mac.
const createAnthropicStub = (port) => `
import http from "node:http";
import https from "node:https";
https.request = ({ servername, ...options }, onResponse) => http.request({ ...options, host: "127.0.0.1", port: ${port} }, onResponse);
`;

// A folder that is made on a disk that is gone: the call never ends.
const createDeadDiskStub = (path) => `
import fsPromises from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
const { mkdir } = fsPromises;
fsPromises.mkdir = (folder, ...args) => (folder.startsWith(${JSON.stringify(path)}) ? new Promise(() => {}) : mkdir(folder, ...args));
syncBuiltinESMExports();
`;

/**
 * Runs the files a deploy writes, in a home folder and on a port of their own. What the router sends to
 * Anthropic goes to `anthropicPort` on this Mac, and without one nowhere. A folder under `deadDiskPath` never gets made.
 */
export async function startTestRouter({ omlxApiKey, routes, anthropicPort, deadDiskPath }) {
	const homeDir = mkdtempSync(join(tmpdir(), "router-test-home-"));
	mkdirSync(join(homeDir, ".omlx"));
	writeFileSync(join(homeDir, ".omlx", "settings.json"), JSON.stringify({ auth: { api_key: omlxApiKey } }));
	const runtimeDir = mkdtempSync(join(tmpdir(), "router-test-runtime-"));
	for (const fileName of routerFileNames) copyFileSync(join(sourceDir, fileName), join(runtimeDir, fileName));
	const providerRoutesPath = join(runtimeDir, "provider-routes.json");
	const imageSettingsPath = join(runtimeDir, "image-settings.json");
	const studioSettingsPath = join(runtimeDir, "studio-settings.json");
	const saveOptionalSettings = (path, settings) => (settings ? writeFileSync(path, JSON.stringify(settings)) : rmSync(path, { force: true }));
	const saveRoutes = ({ imageSettings, studioSettings, ...nextRoutes }) => {
		writeFileSync(providerRoutesPath, JSON.stringify(nextRoutes));
		saveOptionalSettings(imageSettingsPath, imageSettings);
		saveOptionalSettings(studioSettingsPath, studioSettings);
	};
	saveRoutes(routes);
	const port = await findFreePort();
	const stubUrl = `data:text/javascript,${encodeURIComponent(createAnthropicStub(anthropicPort ?? (await findFreePort())) + (deadDiskPath ? createDeadDiskStub(deadDiskPath) : ""))}`;
	const routerProcess = spawn(process.execPath, ["--import", stubUrl, join(runtimeDir, "router.mjs")], {
		env: { ...process.env, HOME: homeDir, CLAUDE_ROUTER_PORT: String(port) },
		stdio: ["ignore", "pipe", "pipe"],
	});
	let logText = "";
	for (const stream of [routerProcess.stdout, routerProcess.stderr]) stream.on("data", (chunk) => (logText += chunk));
	await waitForRouter(port);
	return {
		homeDir,
		port,
		providerRoutesPath,
		imageSettingsPath,
		saveRoutes,
		getLogText: () => logText,
		isRunning: () => routerProcess.exitCode === null && routerProcess.signalCode === null,
		stop: () => routerProcess.kill(),
	};
}
