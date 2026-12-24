import { createPreview, getImagesDir } from "./image-files.mjs";
import { generateImage, listImageModels } from "./image-generation.mjs";
import { maxImageSidePx } from "./image-size.mjs";

const createTextContent = (value) => ({ type: "text", text: typeof value === "string" ? value : JSON.stringify(value, null, 2) });

async function createImageContent(image) {
	try {
		return [createTextContent(image), { type: "image", ...(await createPreview(image.path)) }];
	} catch (error) {
		return [createTextContent(image), createTextContent(`The image is saved, but its preview could not be made: ${error.message}`)];
	}
}

/** The MCP tools for images. `createOptions` runs on every call, so a provider changed in the panel counts at once. */
export function createImageTools({ homeDir, createOptions }) {
	return [
		{
			definition: {
				name: "generate_image",
				title: "Generate an image",
				description:
					"Generates one image from a text prompt with a model on the user's own machine and saves it as a new file. Returns the file path, seed, model, size and time, and a small preview. One image takes from half a minute to several minutes, more for a larger size and while the machine answers other requests. It cannot edit an existing image.",
				inputSchema: {
					type: "object",
					properties: {
						prompt: { type: "string", description: "What the image shows. Write it in English, also when the user writes in another language. Keep text that should be visible in the image in its original language." },
						output_path: {
							type: "string",
							description: `Absolute path of the new file, ending in .png, .jpg or .webp. Missing folders are created. An existing file is never overwritten. Without a path the image is saved in ${getImagesDir(homeDir)}.`,
						},
						size: { type: "string", pattern: "^[1-9][0-9]*x[1-9][0-9]*$", description: `Width x height in pixels, for example 1920x1080, with sides up to ${maxImageSidePx}. Leave it out for the owner's default. The model draws the closest size it can, and the file is then cut or enlarged to exactly this size; the answer says when it was enlarged. A .webp file keeps the size the model drew.` },
						steps: { type: "integer", minimum: 1, description: "Number of steps. More steps take longer. Leave it out for the default." },
						seed: { type: "integer", minimum: 0, description: "The same seed, prompt, model, size and steps give the same image. Leave it out for a random one." },
						model: { type: "string", description: "A model from list_image_models. Leave it out for the default." },
					},
					required: ["prompt"],
					additionalProperties: false,
				},
				annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
			},
			call: async (input, { signal }) => createImageContent(await generateImage(input, { ...createOptions(), signal })),
		},
		{
			definition: {
				name: "list_image_models",
				title: "List image models",
				description: "Lists the models that can generate images, which one is the default, the default size and the sizes the owner keeps, and the providers that do not answer.",
				inputSchema: { type: "object", properties: {}, additionalProperties: false },
				annotations: { readOnlyHint: true, openWorldHint: false },
			},
			call: async () => [createTextContent(await listImageModels(createOptions()))],
		},
	];
}
