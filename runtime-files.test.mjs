import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { test } from "node:test";
import { routerFileNames, runtimeFileNames, saveChangedRuntimeFiles } from "./runtime-files.mjs";
import { routerUrl } from "./runtime/router-port.mjs";

function createSourceDir() {
	const sourceDir = mkdtempSync(join(tmpdir(), "router-source-"));
	for (const fileName of runtimeFileNames) {
		mkdirSync(dirname(join(sourceDir, fileName)), { recursive: true });
		writeFileSync(join(sourceDir, fileName), `// ${fileName}\n`);
	}
	return sourceDir;
}

test("a first deploy writes every runtime file into a new folder", () => {
	const runtimeDir = join(mkdtempSync(join(tmpdir(), "router-home-")), "claude-router");
	assert.deepEqual(saveChangedRuntimeFiles(createSourceDir(), runtimeDir), runtimeFileNames);
	assert.equal(readFileSync(join(runtimeDir, "router.mjs"), "utf8"), "// router.mjs\n");
});

test("a second deploy of the same files changes nothing", () => {
	const sourceDir = createSourceDir();
	const runtimeDir = mkdtempSync(join(tmpdir(), "router-home-"));
	saveChangedRuntimeFiles(sourceDir, runtimeDir);
	assert.deepEqual(saveChangedRuntimeFiles(sourceDir, runtimeDir), []);
});

test("only the file that differs is reported and no temporary file stays behind", () => {
	const sourceDir = createSourceDir();
	const runtimeDir = mkdtempSync(join(tmpdir(), "router-home-"));
	saveChangedRuntimeFiles(sourceDir, runtimeDir);
	writeFileSync(join(sourceDir, "local-model-approval.mjs"), "// new review rules\n");
	assert.deepEqual(saveChangedRuntimeFiles(sourceDir, runtimeDir), ["local-model-approval.mjs"]);
	const leftFileNames = readdirSync(runtimeDir, { recursive: true, withFileTypes: true })
		.filter((entry) => entry.isFile())
		.map((entry) => relative(runtimeDir, join(entry.parentPath, entry.name)));
	assert.deepEqual(leftFileNames.sort(), [...runtimeFileNames].sort());
});

test("files the plugin does not own stay untouched", () => {
	const sourceDir = createSourceDir();
	const runtimeDir = mkdtempSync(join(tmpdir(), "router-home-"));
	writeFileSync(join(runtimeDir, "usage.json"), "{}");
	saveChangedRuntimeFiles(sourceDir, runtimeDir);
	assert.equal(readFileSync(join(runtimeDir, "usage.json"), "utf8"), "{}");
});

test("every module the router needs is deployed before the file that imports it", () => {
	const listImports = (fileName) =>
		[...readFileSync(new URL(`./runtime/${fileName}`, import.meta.url), "utf8").matchAll(/from "\.\/([^"]+)"/g)].map((match) => match[1]);
	routerFileNames.forEach((fileName, index) => {
		const deployedBefore = routerFileNames.slice(0, index);
		for (const importedName of listImports(fileName)) assert.ok(deployedBefore.includes(importedName), `${fileName} imports ${importedName}`);
	});
	assert.equal(routerFileNames.at(-1), "router.mjs");
});

test("the manifest offers agents the MCP server at the router's address", () => {
	const manifest = JSON.parse(readFileSync(new URL("./orca-plugin.json", import.meta.url), "utf8"));
	assert.deepEqual(manifest.contributes.mcpServers, [{ name: "claude-router", url: `${routerUrl}/mcp` }]);
});
