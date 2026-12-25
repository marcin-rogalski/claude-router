export const routerPort = 8098;
export const routerUrl = `http://127.0.0.1:${routerPort}`;
/** Names the provider a request is for. A model name alone may lead to another provider. The router never passes it on. */
export const providerHeader = "x-claude-router-provider";
