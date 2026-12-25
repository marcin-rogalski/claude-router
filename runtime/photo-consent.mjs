import { isLoopbackBaseUrl } from "./provider-address.mjs";
import { hasPhotoConsent } from "./providers.mjs";

/** Whether agents may send photos of the owner to this provider. On this computer they always may. */
export const canAgentsSendPhotos = (provider) => isLoopbackBaseUrl(provider.baseUrl) || hasPhotoConsent(provider);

export function assertAgentsCanSendPhotos(provider) {
	if (canAgentsSendPhotos(provider)) return;
	const { name, baseUrl } = provider;
	throw new Error(
		`${name} at ${baseUrl} is not on this computer, and the owner has not allowed agents to send photos there, so no photo was sent. Ask the owner to open the "Providers" tab of the Claude Router panel, edit ${name}, and set "Photos from agents" to "Allow" (the panel may show these words in another language). A model that list_image_models marks with canEdit and canAgentsSendPhotos needs no change.`,
	);
}
