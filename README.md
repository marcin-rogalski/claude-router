# claude-router

An Orca plugin that runs a small local router between Claude Code and the API.
Claude models still go to Anthropic. Models that do not start with `claude` go to a server on your
machine or network (oMLX, LM Studio, Ollama, or any server that speaks the Anthropic Messages API).

What it does:

- Runs the router as a macOS launch agent and keeps it running.
- Shows a panel that lists the models of every provider you add, pins them to the Claude Code model
  picker, picks the default provider and picks the model that answers Claude Haiku requests.
- Shows router health and your Claude 5-hour and weekly limits in the Orca status bar.
- Deploys a Claude Code `PreToolUse` hook that lets the local model review its own tool calls in auto mode.
  You register that hook yourself (see below).

The interface (panel, status bar, messages) is in Polish. A translation layer is planned as a separate change.
This README and the code are in English.

## Requirements

- macOS. The router runs under `launchd`, so Linux and Windows are not supported.
- Orca 1.4.248 or newer.
- Node 22.18 or newer (the `engines` field of this repository). The router runs under the Node of the launch agent, see "Node path" below.
- Claude Code, and at least one local server with an Anthropic-compatible `/v1/messages` endpoint.

## Install

```sh
orca plugin install <path-to-this-folder>
```

Or, from GitHub: `orca plugin install marcin-rogalski/claude-router`.

The plugin runs code with your user account, so Orca stops first and prints a fingerprint. Read what it asks
for, then repeat the command with `--approve <fingerprint>`.

On the first activation the plugin copies the router to `~/.local/share/claude-router`, writes the launch agent
and starts it. If you had the older agent `com.marcinrogalski.claude-router`, the plugin boots it out and removes
its plist once, and keeps its Node path.

## Steps the plugin does not do

1. **Point Claude Code at the router.** Set `ANTHROPIC_BASE_URL` to `http://127.0.0.1:8098`, for example in
   `~/.claude/settings.json`:

   ```json
   { "env": { "ANTHROPIC_BASE_URL": "http://127.0.0.1:8098" } }
   ```

2. **Register the approval hook** (optional, only if you want the local-model review). Add this to
   `~/.claude/settings.json`, with the real path of your Node and your home folder:

   ```json
   {
     "hooks": {
       "PreToolUse": [
         {
           "matcher": "Bash|Edit|Write|MultiEdit|NotebookEdit|WebFetch|WebSearch|mcp__.*",
           "hooks": [{ "type": "command", "command": "/opt/homebrew/bin/node /Users/you/.local/share/claude-router/local-model-approval-hook.mjs" }]
         }
       ]
     }
   }
   ```

   Until the hook is registered, the status bar item shows a warning.
3. **Node path (only when needed).** The plugin writes the launch agent with the Node path of the existing agent,
   and on a first install with the Node that the plugin worker runs in. Set the plugin setting `nodePath`
   (for example `/opt/homebrew/bin/node`) when you want a different, more stable Node.
4. **Add a provider.** On a Mac with `~/.omlx/settings.json` the panel starts with oMLX at `http://127.0.0.1:8099`.
   On any other Mac it starts with no provider and the status bar says so. Open the panel and add one.

## What the plugin touches on disk

The plugin is a `trusted-worker`: it runs with your user account, not in a sandbox.

| Path | What happens |
| --- | --- |
| `~/.local/share/claude-router/` | Writes the router, `providers.mjs`, `router-port.mjs` and the hook files. Writes `provider-routes.json` (mode 0600) and `usage.json`. |
| `~/Library/LaunchAgents/dev.claude-router.plist` | Writes the launch agent. Removes `com.marcinrogalski.claude-router.plist` if it exists. |
| `~/Library/Logs/claude-router.log` | The router's output: one line per request with time, path, model and target. No request bodies. The file is not rotated. |
| `~/.claude/settings.json` | Reads it to see the hook. Rewrites it when you pin or unpin a model (the `modelPicker.options` list), keeping its indentation and file mode. |
| `~/.omlx/settings.json` | Reads the oMLX API key from it. |
| `~/Library/Application Support/orca/profiles/local-default/profile-state.db` | Reads, read-only, the Haiku model that Orca injects into Claude agents. |
| `launchctl` | Runs `kickstart`, `bootstrap` and `bootout` for your own user's agent. |

The router listens on `127.0.0.1:8098` only.

## Security notes

- **API keys are stored in plain text.** A key you type for a provider is saved in `provider-routes.json`, readable
  only by you (mode 0600). The panel never sends a saved key back to the browser frame. The key of oMLX is not
  copied: the router reads it from the oMLX settings on every request.
- **A key never follows a changed address.** When you edit a provider and change its address, you must type the
  key again before the plugin checks or saves it, so a saved key cannot reach a new host by accident. The oMLX
  settings key may move to another address on this Mac (`127.0.0.1`, `localhost`, `::1`).
- **The Anthropic credential never reaches a local provider.** The router removes `x-api-key` and `authorization`
  from requests it sends to a local provider.
- **The approval hook is a convenience, not a security boundary.** In auto mode the hook sends each tool call from
  a local model to that same model and asks it to answer `allow` or `ask`. The tool call can contain text written
  by someone else (a web page, a file, a command output), so a prompt-injected model can approve something
  it should not. A small local model is also less careful than Claude. Use the hook only when you accept that, and
  keep sensitive work out of auto mode. When the review fails, the hook answers `ask`. For Claude models it gives no opinion.
- `/usage` and `/tool-uses/<id>` on the router answer without authentication, on the loopback interface only.
- **`profile-state.db` is Orca's internal file.** The plugin reads its table `profile_state_documents` to show the
  Haiku model in the panel. Orca does not document that schema, so an Orca update can break this read. Nothing else
  depends on it: the panel then shows no Orca Haiku model.

## Glossary

- **Provider**: one server that answers model requests, such as an oMLX, an Ollama or an LM Studio instance. It has
  a name, an address and optionally an API key. One provider is the default.
- **Route**: the rule that sends one model name to one provider. A model without a route goes to the default provider.
  A model whose name starts with `claude` always goes to Anthropic, except Haiku requests when a Haiku route is set.
- **Pin**: adding a model to the Claude Code model picker and creating its route in one step. Unpinning removes both.
- **Haiku route**: the local model that answers the requests Claude Code makes to its small Haiku model.

## Development

```sh
npm ci
npm run typecheck      # tsc --noEmit
npm run build          # esbuild: src/ -> panel/dist
npm test               # orca plugin test .   (needs the Orca CLI)
npm run test:node      # the tests that do not need Orca
```

- Orca has no build step and does not resolve bare imports, so the built `panel/dist` is committed. Rebuild it after
  every change in `src/` and commit the result. CI rebuilds it and fails on a difference.
- The panel uses the design system `orca-plugin-ui`. Until it is published, building the panel needs it checked out
  next to this folder (`../orca-plugin-ui`). The tests need only the committed `panel/dist`.
- The panel tests drive a real Chromium through `playwright-core`. Install the browser once:
  `npx playwright-core install chromium`.
- No test reaches the network: providers, the router's upstreams and the launch agent are stubbed or run on local ports.
- `orca plugin check` runs the real worker on your machine, so it is not part of the tests.
- CI runs on Linux without the Orca CLI, so it runs `npm run test:node` and not the tests that import `orca/testing`
  (the plugin worker and the panel). Run `npm test` locally before you open a pull request.

## License

[MIT](LICENSE)
