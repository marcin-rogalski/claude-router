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

/** Runs the files a deploy writes, in a home folder and on a port of their own. */
export async function startTestRouter({ omlxApiKey, routes }) {
	const homeDir = mkdtempSync(join(tmpdir(), "router-test-home-"));
	mkdirSync(join(homeDir, ".omlx"));
	writeFileSync(join(homeDir, ".omlx", "settings.json"), JSON.stringify({ auth: { api_key: omlxApiKey } }));
	const runtimeDir = mkdtempSync(join(tmpdir(), "router-test-runtime-"));
	for (const fileName of routerFileNames) copyFileSync(join(sourceDir, fileName), join(runtimeDir, fileName));
	const imageSettingsPath = join(runtimeDir, "image-settings.json");
	const saveRoutes = ({ imageSettings, ...nextRoutes }) => {
		writeFileSync(join(runtimeDir, "provider-routes.json"), JSON.stringify(nextRoutes));
		if (imageSettings) writeFileSync(imageSettingsPath, JSON.stringify(imageSettings));
		else rmSync(imageSettingsPath, { force: true });
	};
	saveRoutes(routes);
	const port = await findFreePort();
	const routerProcess = spawn(process.execPath, [join(runtimeDir, "router.mjs")], {
		env: { ...process.env, HOME: homeDir, CLAUDE_ROUTER_PORT: String(port) },
		stdio: "ignore",
	});
	await waitForRouter(port);
	return { homeDir, port, imageSettingsPath, saveRoutes, stop: () => routerProcess.kill() };
}
