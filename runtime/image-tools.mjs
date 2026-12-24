import { homedir } from "node:os";
import { createPreview, getImagesDir } from "./image-files.mjs";
import { generateImage, listImageModels } from "./image-generation.mjs";
import { findProviderApiKey } from "./providers.mjs";

const createTextContent = (value) => ({ type: "text", text: typeof value === "string" ? value : JSON.stringify(value, null, 2) });

async function createImageContent(image) {
	try {
		return [createTextContent(image), { type: "image", ...(await createPreview(image.path)) }];
	} catch (error) {
		return [createTextContent(image), createTextContent(`The image is saved, but its preview could not be made: ${error.message}`)];
	}
}

/** The MCP tools for images. Routes are read on every call, so a provider changed in the panel counts at once. */
export function createImageTools({ getProviderRoutes }) {
	const homeDir = homedir();
	const createOptions = () => ({ routes: getProviderRoutes(), homeDir, findApiKey: (provider) => findProviderApiKey(provider, homeDir), fetch });
	return [
		{
			definition: {
				name: "generate_image",
				title: "Generate an image",
				description:
					"Generates one image from a text prompt with a model on the user's own machine and saves it as a new file. Returns the file path, seed, model, size and time, and a small preview. One image takes from half a minute to several minutes, longer while the machine answers other requests. It cannot edit an existing image.",
				inputSchema: {
					type: "object",
					properties: {
						prompt: { type: "string", description: "What the image shows." },
						output_path: {
							type: "string",
							description: `Absolute path of the new file, ending in .png, .jpg or .webp. Missing folders are created. An existing file is never overwritten. Without a path the image is saved in ${getImagesDir(homeDir)}.`,
						},
						size: { type: "string", pattern: "^[1-9][0-9]*x[1-9][0-9]*$", description: "Width x height in pixels, for example 1024x1024. The model decides which sizes it takes." },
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
				description: "Lists the models that can generate images, which one is the default, and the providers that do not answer.",
				inputSchema: { type: "object", properties: {}, additionalProperties: false },
				annotations: { readOnlyHint: true, openWorldHint: false },
			},
			call: async () => [createTextContent(await listImageModels(createOptions()))],
		},
	];
}
