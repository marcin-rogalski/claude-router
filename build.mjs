import { build } from "esbuild";

// Orca has no build step and refuses bare imports, so the committed panel/dist is what ships.
await build({
	entryPoints: { main: "src/main.ts" },
	outdir: "panel/dist",
	bundle: true,
	format: "iife",
	target: "es2022",
	minify: true,
	external: ["orca", "orca/*"],
});
