import { execFile } from "node:child_process";
import { constants } from "node:fs";
import { access, mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, extname, isAbsolute, join, normalize, parse } from "node:path";
import { promisify } from "node:util";

const runFile = promisify(execFile);
const imageFormatsByExtension = { ".png": "png", ".jpg": "jpeg", ".jpeg": "jpeg", ".webp": "webp" };
const maxSlugLength = 48;
const previewSidePx = 512;
const previewQualityPercent = 70;
const previewTimeoutMs = 10 * 1000;

export function getImagesDir(homeDir) {
	return join(homeDir, "Pictures", "claude-router");
}

export function getImageFormatFromPath(path) {
	const format = imageFormatsByExtension[extname(path).toLowerCase()];
	if (!format) throw new Error(`output_path must end in ${Object.keys(imageFormatsByExtension).join(", ")}: ${path}`);
	return format;
}

function toSlug(prompt) {
	const words = prompt.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "-");
	return [...words].slice(0, maxSlugLength).join("").replace(/^-+|-+$/g, "") || "image";
}

const padTwo = (value) => String(value).padStart(2, "0");

function createTimestamp(at) {
	const date = [at.getFullYear(), at.getMonth() + 1, at.getDate()].map(padTwo).join("-");
	return `${date}-${[at.getHours(), at.getMinutes(), at.getSeconds()].map(padTwo).join("")}`;
}


async function hasFile(path) {
	try {
		await stat(path);
		return true;
	} catch (error) {
		if (error.code === "ENOENT") return false;
		throw error;
	}
}

async function prepareFolder(folder) {
	try {
		await mkdir(folder, { recursive: true });
		await access(folder, constants.W_OK);
	} catch (error) {
		throw new Error(`cannot write to ${folder}: ${error.code ?? error.message}`);
	}
}

/** Checks a path the agent chose before the long wait, so a path that cannot be written costs no image. */
export async function prepareChosenPath(outputPath) {
	if (!isAbsolute(outputPath)) throw new Error(`output_path must be absolute: ${outputPath}`);
	const path = normalize(outputPath);
	getImageFormatFromPath(path);
	await prepareFolder(dirname(path));
	if (await hasFile(path)) throw new Error(`${path} already exists, and an existing file is never overwritten: choose another path`);
	return path;
}

export async function prepareDefaultPath({ homeDir, prompt, at }) {
	const imagesDir = getImagesDir(homeDir);
	await prepareFolder(imagesDir);
	return join(imagesDir, `${createTimestamp(at)}-${toSlug(prompt)}.png`);
}

/** Saves under `path`, or under the next free numbered name when a file took that path meanwhile. Returns the path used. */
export async function saveNewImage(path, bytes) {
	const { dir, name, ext } = parse(path);
	for (let number = 1; ; number += 1) {
		const candidatePath = number === 1 ? path : join(dir, `${name}-${number}${ext}`);
		try {
			await writeFile(candidatePath, bytes, { flag: "wx" });
			return candidatePath;
		} catch (error) {
			if (error.code !== "EEXIST") throw new Error(`cannot save ${candidatePath}: ${error.code ?? error.message}`);
		}
	}
}

/** A small JPEG for the agent's context, made with the macOS tool sips. */
export async function createPreview(imagePath) {
	const previewDir = await mkdtemp(join(tmpdir(), "claude-router-preview-"));
	try {
		const previewPath = join(previewDir, "preview.jpg");
		const args = ["-Z", String(previewSidePx), "-s", "format", "jpeg", "-s", "formatOptions", String(previewQualityPercent), imagePath, "--out", previewPath];
		await runFile("/usr/bin/sips", args, { timeout: previewTimeoutMs });
		return { data: (await readFile(previewPath)).toString("base64"), mimeType: "image/jpeg" };
	} finally {
		await rm(previewDir, { recursive: true, force: true });
	}
}
