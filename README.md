# Claude Router

An Orca plugin that runs a small local router between Claude Code and the API.
Claude models still go to Anthropic. Models that do not start with `claude` go to a server on your
machine or network (oMLX, LM Studio, Ollama, or any server that speaks the Anthropic Messages API).

What it does:

- Runs the router as a macOS launch agent and keeps it running.
- Shows a panel that lists the models of every provider you add, pins them to the Claude Code model
  picker, picks the default provider and picks the model that answers Claude Haiku requests. Each model shows a
  short display name, which you can change.
- Has a Studio in the panel that makes and edits images, reads texts aloud, transcribes recordings and draws vector pictures
  with local models, and keeps the files in libraries you can search and tidy up. See [The Studio](#the-studio).
- Gives agents MCP tools for the same work. See [Images for agents](#images-for-agents) and
  [Speech, transcripts and vectors for agents](#speech-transcripts-and-vectors-for-agents).
- Shows router health and your Claude 5-hour and weekly limits in the Orca status bar.
- Deploys a Claude Code `PreToolUse` hook that lets the local model review its own tool calls in auto mode.
  You register that hook yourself (see below).

The status bar item is a single plug icon. Its colour is the state, and its tooltip says the same in words:
green when the router answers, yellow when it runs but a provider does not answer or a restart is waiting,
red when it does not answer.

| State | Item |
| --- | --- |
| Working | ![Green plug, tooltip: Claude Router is running, answering: oMLX, Ollama.](docs/status-bar-success.png) |
| Degraded | ![Yellow plug, tooltip: Claude Router is running, but LM Studio does not answer.](docs/status-bar-warning.png) |
| Down | ![Red plug, tooltip: Claude Router does not answer.](docs/status-bar-danger.png) |

These three images are drawn from the item's real tooltips and Orca's dark theme colours. They are not captures:
`orca plugin shot --status-bar` needs the plugin installed and running.

The interface (panel, status bar, messages) is in English or Polish, following the language of Orca. See
[Language](#language).

## Requirements

- macOS. The router runs under `launchd`, so Linux and Windows are not supported.
- Orca 1.4.276 or newer, the first version that gives agents the MCP servers of a plugin.
- Node 22.18 or newer (the `engines` field of this repository). The router runs under the Node of the launch agent, see "Node path" below.
- Claude Code, and at least one local server with an Anthropic-compatible `/v1/messages` endpoint.

## Install

### From the marketplace

1. In Orca, open Settings, then Plugins, and find Claude Router in the community catalog.
2. Read the access it asks for, then approve it. The plugin runs code with your user account, so Orca shows what it
   asks for before it starts.

This plugin works on macOS only, because it runs the router under `launchd`.

What it puts on your machine, so you know before you approve:

- The router and the review hook, copied to `~/.local/share/claude-router`.
- A launch agent, `~/Library/LaunchAgents/dev.claude-router.plist`, which starts the router at login and keeps it
  running. The router listens on `127.0.0.1:8098` only.
- A log, `~/Library/Logs/claude-router.log`.
- Pins and renames you make in the panel are written to `~/.claude/settings.json` (the `modelPicker.options` list).

Nothing else changes until you add a provider. [What the plugin touches on disk](#what-the-plugin-touches-on-disk)
lists every path. Uninstalling the plugin does not stop the launch agent: run
`launchctl bootout gui/$(id -u)/dev.claude-router` and delete the files above to remove it.

### From the command line

```sh
orca plugin install <path-to-this-folder>
```

Or, from GitHub: `orca plugin install marcin-rogalski/claude-router`.

When you install from a working copy, delete `node_modules` first (`rm -rf node_modules`). Orca refuses plugin
content that holds a symlink, and `node_modules/.bin` is full of them (`symlink not allowed in plugin content:
node_modules/.bin/esbuild`). Orca has no ignore file and no manifest field that leaves folders out of an install: it
skips `node_modules` only for `orca plugin dev load`. Run `npm ci` again after the install if you want to develop.

The plugin runs code with your user account, so Orca stops first and prints a fingerprint. Read what it asks
for, then repeat the command with `--approve <fingerprint>`.

On the first activation the plugin copies the router to `~/.local/share/claude-router`, writes the launch agent
and starts it. If you had the older agent `com.marcinrogalski.claude-router`, the plugin boots it out and removes
its plist once, and keeps its Node path.

## Language

The plugin speaks English and Polish. Any other language of Orca gets English.

- **The panel** reads `orca.locale`, the language Orca reports to a panel. If Orca reports none, the panel falls back
  to `navigator.language`. Orca sends the language once, when it opens the panel. The panel checks it every second, so
  a change of Orca's language redraws the panel in place and keeps the tab and the collapsed sections.
- **The worker** has no language API in Orca. The panel therefore sends its language to the worker (`language.set`),
  and the worker keeps it in the plugin storage. Before any panel has reported a language, the worker uses the
  language of the system. The status bar, the notices and the error messages follow the worker's language.
- **The review hook** is a separate process that Claude Code starts. The worker writes the language to
  `~/.local/share/claude-router/locale.txt`, and the hook reads it. The hook's prompt for the local model stays in
  English, and only the reason a person reads is in the language.
- **The manifest** cannot be translated: Orca has no localised strings there. The command title, the setting and the
  first tooltip of the status bar items are in English. The worker replaces the status bar text and tooltip with
  translated ones as soon as it runs.
- **The router's HTTP errors**, its log and the texts of its MCP tools stay in English.

All texts live in `runtime/i18n/en.mjs` and `runtime/i18n/pl.mjs`, one flat list of keys per language. A test fails
when a key is missing in one of them, or when a plural form or a `{placeholder}` differs. Plurals use `Intl.PluralRules`,
so Polish has the forms `1 model`, `2 modele`, `5 modeli`.

To add a language, copy `en.mjs`, translate it, register it in `runtime/i18n/translator.mjs` and in the list of
`runtimeFileNames` in `runtime-files.mjs`, The parity tests then cover it without a change.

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
           "hooks": [{ "type": "command", "command": "/opt/homebrew/bin/node /Users/you/.local/share/claude-router/local-model-approval-hook.mjs", "timeout": 300 }]
         }
       ]
     }
   }
   ```

   Until the hook is registered, the status bar item shows a warning.

   The review can wait behind an image, or behind another model that has to leave memory first. oMLX lets a request
   queue for 300 seconds, so the hook waits 280 seconds for the verdict and then asks you. The `timeout` of 300 seconds
   leaves room for Node to start, because Claude Code drops the answer of a hook that runs longer than its `timeout`.
   When an existing entry has a shorter `timeout`, the plugin raises it to 300 once and adds no second entry. A shorter
   value you set after that stays.
3. **Node path (only when needed).** The plugin writes the launch agent with the Node path of the existing agent,
   and on a first install with the Node that the plugin worker runs in. Set the plugin setting `nodePath`
   (for example `/opt/homebrew/bin/node`) when you want a different, more stable Node.
4. **Add a provider.** On a Mac with `~/.omlx/settings.json` the panel starts with oMLX at `http://127.0.0.1:8099`.
   On any other Mac it starts with no provider and the status bar says so. Open the panel and add one.

## What each model can do

The plugin asks every provider what its models do, and turns the answer into one list: chat, makes images, edits images, speech
from text, text from recordings, embeddings, or unknown. The Models tab lists only models that chat. The Studio offers each model
only where it fits.

| Provider | Where the answer comes from |
| --- | --- |
| oMLX | `model_type` and `tasks` in `/v1/models`. The router also reads `is_helper` in `/v1/models/status`, so a model that only speeds up another one is not offered. In the panel its admin API adds helper models, the size and whether a model is in memory. |
| Ollama | `capabilities` in `/api/tags`. Image models are offered nowhere, because the Ollama server refuses them. A model transcribes when it has both `completion` and `audio`. |
| LM Studio | `type` in `/api/v1/models`: `llm`, `embedding` or `decision`. An older server without that list gives only names. |
| Any other server | The same fields as oMLX when it has them, and otherwise only names. |

**A model with only a name counts as a chat model**, so nothing that works disappears. You can say what it really does: on the
Providers tab open "What the models do" of that provider. The plugin keeps your choice. Where the provider answers for itself, its answer
counts and there is nothing to choose.

## The Studio

The Studio tab has three tabs of its own. **Images** makes and edits images, **Vectors** draws SVG pictures, and **Audio** reads a
text aloud or transcribes a recording. The panel opens on the one you left.

**The router does one heavy thing at a time.** Images, speech, transcripts and drawings share one queue, whether you or an agent
asked. A job that waits says so. After a cancel a job has 3 seconds to end, and then the next one starts. A disk that does not answer
for 30 seconds fails the job.

### Audio and vectors

- **Speech.** Write a text of up to 10,000 characters, choose a model and a voice, and press Generate speech. Ollama takes up to
  4096 characters. The sound is saved as a WAV file and plays in the panel.
- **Transcript.** Choose a recording in the macOS window: WAV, MP3, M4A, MP4, AAC, FLAC, OGG, WebM, AIFF or CAF, up to 100 MB. The text is
  saved as a `.txt` file and can be copied. **The recording leaves this computer when the provider is on another one**, and the form then
  names the provider and its address. It says so too when an Ollama on this Mac passes the recording on to its cloud. The provider does not
  get the file name.
- **Vector.** Describe the drawing, and a chat model writes it as SVG. How good it is depends on the model.
- **A drawing from a model is not trusted.** The router removes scripts, event handlers, animations and every reference to something outside the file, and
  says when it removed something. It refuses a drawing over 512 KB, a damaged one, and one that would take too long to draw. The panel shows a
  drawing only as an image, never as part of the page.
- **Models.** The list holds every model that can do the job. **A model you choose here becomes the default for agents too**, except
  a transcript model on another computer. A chosen
  model that is not available stays chosen, and the start waits until you start its provider or choose another. So a recording never
  goes to another provider by itself.
- **Libraries.** Sounds and transcripts are in `~/Music/claude-router`, drawings in `~/Pictures/claude-router/vectors`. Search, Use
  again and Move to Trash work as for images. The details of a file are kept on it in the extended attribute
  `dev.claude-router.studio`, with the text and the full path of the recording.

### Images

Write what the image shows, choose a model and a size, and press Generate. An empty seed means a random one. The image is
saved in `~/Pictures/claude-router`, and the tab shows it with its seed and time. New version repeats the prompt with a new
seed. A description in English usually works better, because a model can misunderstand another language. The panel sends
what you wrote and translates nothing.

**To edit a photo**, add it to the form and write what to change. A photo comes from your disk with Add photos, which opens the
macOS window for files, or from the library with Edit on a thumbnail or in the details. You can add up to 16 PNG, JPEG or
WebP files, 25 MB each and 100 MB together. How many of them a model takes depends on the model.

- The model list then holds only pinned models that edit. The Image models section marks them with "edits photos".
- The size follows the first photo, or is the closest one the model draws when the photo is larger. You can choose another.
- The result is a new file in the library, and the photo stays as it is. The details say what an image was made from. Use again
  brings the photos back, as long as they are where they were.
- **A photo leaves this computer when the provider is on another one.** The form then names the provider and its address. The
  provider gets the whole file, with everything a camera stored in it, such as the place. The form also warns when the
  connection is not encrypted. File names are not sent.

- **Models.** The list holds the image models you pinned in the Image models section of the Models tab, and starts with the
  default one. A choice here does not change the default that agents use. With nothing pinned, the tab sends you to Models.
- **Sizes.** The list starts with Full HD, 2K, 4K, a square and a portrait size. The pencil next to it lets you add, change
  and remove sizes and choose the default, which agents get too. When you remove the default, the first size left becomes
  the default. The last size cannot be removed. See [Sizes](#sizes) for what happens when a model cannot draw one.
- **Time.** The tab shows how long recent images with the same model, drawn size and steps took. Edits and new images count
  apart. Without such images it gives no number.
- **The router makes the image, not the panel.** You can close the panel or change the tab. When you come back, the image is
  still running or ready. The router keeps one image job at a time in memory, so a restart of the router loses a running image.
- **Cancel** closes the router's request to the provider, and nothing is saved. oMLX still finishes an image it has already
  started, so the GPU can stay busy for as long as that image takes.
- When oMLX answers but its list of chat models cannot be read, its image models keep working. The Models and Providers tabs
  then say what is wrong with the chat list.

**The library** shows every image directly inside `~/Pictures/claude-router`, the newest first, including those that agents
made there. An image an agent saved elsewhere is not in it, and links are left out.

- Search looks in descriptions and file names. Case and diacritics do not matter.
- A picture opens with its description, model, size, seed, steps, time and date, and the photos it was made from. Use again
  fills the form with them.
- Move to Trash works on one image or on several you select, and asks first. Nothing is deleted for good: you can put an
  image back in Finder until the Trash is emptied.
- The router keeps these details on the file itself, in the extended attribute `dev.claude-router.image`. They follow the
  file when you rename it. The description and the full paths of edited photos are part of them, and some ways of sharing a file keep such attributes. Remove
  it with `xattr -d dev.claude-router.image <file>`. An image from before 0.12.0 has no details and shows its name and date.

#### Sizes

A model draws only some sizes. The router asks it for the closest one it can draw, and then cuts or enlarges the file with
the macOS tool `sips` to exactly the size you chose.

- A provider can report the limits of a model in `/v1/models`, as `image_limits` with `min_side`, `max_side`, `max_pixels` and
  `multiple_of`. Without them the router assumes sides from 256 to 2048 pixels that are multiples of 16.
- With those assumed limits, Full HD is drawn as 1920x1088 and cut. 2K and 4K are drawn as 2048x1152 and enlarged.
- An enlarged file holds no more detail than the model drew. The panel and the answer of the tool say so.
- `sips` cannot write WebP, so a `.webp` file keeps the size the model drew, and the answer says that too.
- A side of a file can be up to 8192 pixels.

## Images for agents

The router serves MCP at `http://127.0.0.1:8098/mcp`. The plugin declares that address, so Orca gives the server to the
agents it starts. You see it in Orca under Settings, MCP servers, From plugins, and choose there which agents and
workspaces get it. Orca asks you to approve the plugin again when an update adds or changes an MCP server. A session that was
already running gets the tools after a restart.

**`generate_image`** makes one image and saves it as a new file.

| Input | Meaning |
| --- | --- |
| `prompt` | What the image shows. The only required input. The tool asks the agent to write it in English and to keep text that should be visible in the image in its original language. |
| `output_path` | Absolute path ending in `.png`, `.jpg`, `.jpeg` or `.webp`. Missing folders are created. Without it the image goes to `~/Pictures/claude-router/<date>-<time>-<prompt>.png`. |
| `size` | For example `1920x1080`. Without it the image gets your default size. The file has exactly this size, see [Sizes](#sizes). |
| `steps`, `seed` | At most 150 steps. Without a seed the router picks one and returns it, so the image can be made again. |
| `model` | One of the models from `list_image_models`. |

It returns the path, seed, model, provider, size, steps and seconds, and a JPEG preview of at most 512 pixels a side. When
the model drew another size, it returns that size as well, with a note when the file was enlarged. It never overwrites a file: a path that exists is refused before the image is made.
An answer that is not a PNG, JPEG or WebP image is not saved. Agents' images are made one after another, so a second call waits.

**`edit_image`** makes a new image from existing ones. It takes `prompt` and `image_paths`, a list of 1 to 16 absolute paths, and
the same optional inputs as `generate_image`. Without `size` the result gets the size of the first image, or the closest one the
model draws when that image is larger. It answers like `generate_image` and waits in the same queue.

- The router follows a link first, then checks the bytes it is about to send. It sends only files that start like a PNG, JPEG or
  WebP image, so a path cannot send a text file or a key.
- An agent can edit any image your account can read, and the provider of the model gets it.
- **A provider on another computer gets no photo from an agent until you allow it.** Edit the provider on the Providers tab and
  set "Photos from agents" to "Allow". The setting shows only for an address away from this computer and starts at "Refuse". The
  refusal tells the agent what to ask you for. Changing the address of the provider brings "Refuse" back.
- The setting covers `edit_image` only. In the Studio you choose the files yourself, so the form just tells you where they go.
  For recordings there is no such setting: see `transcribe_audio` below.

**`list_image_models`** lists the image models, your sizes, and the providers that do not answer. For each model it says whether it
generates (`canGenerate`), edits (`canEdit`), is the default for either (`isDefault`, `isDefaultForEditing`), runs on this
computer (`isOnThisComputer`), and can get photos from agents (`canAgentsSendPhotos`).

**Which provider can do it.** The router asks every provider for `/v1/models`. A model counts as an image model when the
provider reports `model_type` or `engine_type` as `image`, and its `tasks` say what it does: `generation`, `edit` or
both. Without `tasks` it only generates. The provider must serve `POST /v1/images/generations` with `b64_json`, and for edits
`POST /v1/images/edits` as multipart, with one `image` part for each photo. Today that is an oMLX build with image support.
The official oMLX, Ollama and LM Studio do not serve it. The panel lists image models in a section of their own on the Models
tab. Pinning one never adds it to the Claude Code model picker.

**The model for an edit.** Without `model`, `edit_image` takes the default model when it edits, and otherwise the first pinned
one that does. When a pinned model that comes earlier is not available, or no pinned model edits, the call is refused and the
agent must name a model. So a photo never goes to another provider just because one of them is down. The Studio follows the
same rule: a model that is not available stays chosen, and Generate waits until you start its provider or choose another.

**The default model.** Agents get the default image model when they name none. The first one you pin becomes the default, and
you can choose another in the Image models section. When you unpin the default, the first pinned one left takes its place.
A model that only edits photos never becomes the default, because the default also makes new images.
With nothing pinned, the only image model there is becomes the default, and with several the agent must name one. A choice
works from the next call, without a restart. Each pinned model keeps its own number of steps.

**Long waits.** An image can queue for minutes while the provider answers other requests. The router starts its response
at once and reports progress every 10 seconds, and it gives up after 15 minutes.

- Claude Code ends an HTTP tool call after 5 minutes without progress, so the progress keeps the call open. After 2 minutes
  it moves the call to the background and goes on working.
- When the client cancels or disconnects, the router closes its request to the provider. oMLX then drops an image that is
  still queued. An image it has already started runs to its end, and nothing is saved.

## Speech, transcripts and vectors for agents

The same MCP server has four more tools. They wait in the same queue as images, report progress the same way, and never overwrite a file.

| Tool | Inputs | What it does |
| --- | --- | --- |
| `generate_speech` | `text`, `voice`, `model`, `output_path` | Saves the text read aloud as a `.wav` file. |
| `transcribe_audio` | `audio_path`, `model`, `output_path` | Returns the text of a recording and saves it as a `.txt` file. |
| `generate_vector` | `prompt`, `model`, `output_path` | Saves a drawing as a `.svg` file, cleaned as in the Studio. |
| `list_media_models` | | Lists the models for each tool, the defaults, the voices, and the providers that do not answer. |

Only `text`, `audio_path` and `prompt` are required. Without `output_path` a file goes to its library. Without `model` an agent gets the
one you chose in the Studio, or the only one there is. With several models and no choice, it must name one.

**Agents cannot send recordings off this Mac, and no setting changes that.** `transcribe_audio` works only with a model on this Mac and
refuses any other before it reads the file. `list_media_models` leaves such models out, and a default you chose on another computer does not count
for agents. A model that an Ollama on this Mac passes on to its cloud is refused too. The router cannot see whether another server on this Mac
passes a recording on. `transcribe_audio` also checks the bytes and sends only files that start like a sound recording.

## What the plugin touches on disk

The plugin is a `trusted-worker`: it runs with your user account, not in a sandbox.

| Path | What happens |
| --- | --- |
| `~/.local/share/claude-router/` | Writes the router and its modules, the hook files and the `i18n/` dictionaries. Writes `provider-routes.json`, `image-settings.json` and `studio-settings.json` (all mode 0600), `usage.json` and `locale.txt` (the language, for the hook). |
| `~/Pictures/claude-router/` | The images of the Studio, and those of `generate_image` that got no `output_path`. With one, the router writes a new image file at that path. The router writes how an image was made onto the file, as the extended attribute `dev.claude-router.image`. The panel reads this folder and moves an image to the macOS Trash when you confirm it. |
| `~/Pictures/claude-router/vectors/`, `~/Music/claude-router/` | The drawings, and the sounds and transcripts, of the Studio and of agents that gave no `output_path`. How a file was made is in the extended attribute `dev.claude-router.studio`. The panel reads these folders and moves a file to the macOS Trash when you confirm it. |
| Recordings you transcribe | Read when you choose them and again at the start, and sent to the provider of the model. Never changed. |
| The system's temporary folder | A small JPEG preview of an image, the image itself while `sips` fits it to its size, and a copy of a photo while its size is read. All are removed at once. |
| `open`, `pbcopy`, `osascript` | Show in Finder runs `open -R`. Copy path and Copy text replace the contents of the clipboard. Move to Trash runs `osascript`, which asks macOS to move the file. Add photos and Choose a recording run `osascript`, which opens the window for files. |
| Photos you edit | Read when you add them and again when you press Generate, and sent to the provider of the model. Never changed. |
| `sips`, `xattr` | Read the size of an image, fit it, make previews, and write and read its details. |
| `~/Library/LaunchAgents/dev.claude-router.plist` | Writes the launch agent. Removes `com.marcinrogalski.claude-router.plist` if it exists. |
| `~/Library/Logs/claude-router.log` | The router's output: one line per request with time, path, model and target. No request bodies. The file is not rotated. |
| `~/.claude/settings.json` | Reads it to see the hook. Rewrites it when you pin, unpin or rename a model (the `modelPicker.options` list), and once to raise a `timeout` under 300 on the review hook's entry. Keeps its indentation and file mode, changes the target when the file is a link, and writes only when something changes. |
| `~/.omlx/settings.json` | Reads the oMLX API key from it. |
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
  from requests it sends to a local provider. A provider that answers with a redirect gives an error, because your client
  would follow it with that credential.
- **A provider gets only `POST /v1/messages` and `/v1/messages/count_tokens`.** The router adds the provider's key, so any
  other path, such as an admin page of the provider, is refused.
- **A damaged `provider-routes.json` stops the local models, not Claude.** They get an error that names the file, and no
  conversation goes to another provider instead. Every model named `claude…` goes to Anthropic, Haiku too, until you mend it.
- **The approval hook is a convenience, not a security boundary.** In auto mode the hook sends each tool call from
  a local model to that same model and asks it to answer `allow` or `ask`. The tool call can contain text written
  by someone else (a web page, a file, a command output), so a prompt-injected model can approve something
  it should not. A small local model is also less careful than Claude. Use the hook only when you accept that, and
  keep sensitive work out of auto mode. When the review fails, the hook answers `ask`. It also asks, without a
  review, when a call is over 6000 characters, and when the reply is anything but one JSON verdict. For Claude
  models it gives no opinion.
- **The MCP address has no password.** Every program that runs on this Mac can call it. Web pages cannot: the router
  refuses a request whose `Host` is not its own address or that carries another site's `Origin`, which also stops DNS
  rebinding. Through it a caller can only create new image, sound, text and SVG files, with your account's rights, and never overwrite one,
  and send image files and recordings it names to a provider you added. A provider on another computer gets images only after you allow it, and
  recordings never.
  This limits the tool, not an agent that can run commands: such an agent can send files and change settings without it.
  Provider keys are never returned, and the headers an agent sends never reach a provider.
- **The job addresses, `/images/job` and `/studio/jobs/<kind>`, follow the same rules.** Any program on this Mac can read the last prompt or
  text, start a job or cancel it. A web page cannot. They take the bytes of photos and recordings and open no file by its path.
- `/health`, `/usage` and `/tool-uses/<id>` on the router answer without authentication, on the loopback interface only, and
  refuse web pages in the same way. A request to a model is refused when it carries another site's `Origin`. Its `Host` is not
  checked, so a container or a tunnel can still reach the router under another name.
- **The panel can name only files directly inside the folders of its libraries.** The worker refuses every other path,
  and it moves only files of the kinds kept there to the Trash, never links or folders. It sends only a recording you chose in the macOS window, or
  one that a transcript of the library was made from. As a photo to edit it also accepts a file you chose in the
  macOS window, and one that an image of the library was made from. A file that was replaced by a link after that is refused.

## Glossary

- **Provider**: one server that answers model requests, such as an oMLX, an Ollama or an LM Studio instance. It has
  a name, an address and optionally an API key. One provider is the default.
- **Route**: the rule that sends one model name to one provider. A model without a route goes to the default provider.
  A model whose name starts with `claude` always goes to Anthropic, except Haiku requests when a Haiku route is set.
- **Pin**: adding a model to the Claude Code model picker and creating its route in one step. Unpinning removes both.
- **Display name**: the short name a model has in the panel's lists, for example `Qwen4 35B` for
  `Qwen4-35B-A3B-oQ6e-mtp`. It is only for reading: the router and every request use the model ID, which the panel
  shows in the tooltip of the row's text and in the rename dialog. Without a name of your own the panel derives one
  from the ID: it drops the `owner/` prefix, quantisation and format tokens (`oQ4e`, `INT4`, `Q4_K`, `4bit`, `mtp`, `GGUF`, `MLX`),
  active-parameter tags (`A3B`) and `Preview`, and turns dashes and underscores into spaces. The pencil button of a row
  renames it, and an empty name brings the derived one back. The names are kept per provider and model ID in the plugin's
  storage in Orca, not in `provider-routes.json` or the Claude Code settings, and they go when you remove the provider.
  The model picker of Claude Code (`/model`) shows the name too: pinning writes the label `<display name> (<provider>)`,
  for example `Qwen4 35B (oMLX)`, and the entry's `model` field stays the ID. A rename or a reset rewrites the label of
  that model's entry. The settings carry no marker, so the plugin treats an entry as its own only when its label is
  exactly `<ID> (<provider>)` or `<previous name> (<provider>)`, the shapes it writes. Any other label, such as a
  hand-written `Glimmer 1.5 (lokalny)`, and its description stay as they are. The first activation of a version that
  has this feature renames the labels of the first shape once; a label you edit afterwards is not touched again.
  The description the plugin writes is in the language Orca reported when you pinned, and a language change does not
  rewrite it. Claude Code watches its settings files, and its documentation says most edits reach a running session,
  but it does not say whether `modelPicker` is one of them. Open `/model` in a new session to see a changed label for
  sure.
- **Image model**: a model the provider reports as an image model. It makes images, edits them or both, and cannot chat.
- **Photo**: an image given to a model to edit, whether a camera or a model made it.
- **Pinned image model**: an image model offered in the Studio, with its own number of steps. One of them is the default,
  which agents get. It is not a pin in the Claude Code model picker.
- **Image size**: a named width and height in the owner's list. One is the default. The **drawn size** is the one the model
  was asked for, before the file is cut or enlarged.
- **Media kind**: something the Studio makes besides images: speech, a transcript or a vector drawing. `runtime/media-kinds.mjs` describes each
  one once, and the router, the worker and the panel read it.
- **Job**: one file the router makes for the Studio. It is running, finished, failed or cancelled, and a running one may wait in the queue. The
  router remembers the last job of images and of each media kind.
- **Library**: the files of one folder of the Studio, with how each was made.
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
- The panel uses the design system `orca-plugin-ui`, which comes from `github:marcin-rogalski/orca-plugin-ui#v0.1.1`.
  The tests need only the committed `panel/dist`.
- The panel tests drive a real Chromium through `playwright-core`. Install the browser once:
  `npx playwright-core install chromium`.
- No test reaches the network: providers, the router's upstreams and the launch agent are stubbed or run on local ports.
- `runtime/fixtures/providers-0.11.0.mjs` and `providers-0.13.1.mjs` are the code of released versions, unchanged. The tests save and read the routes file with
  it, so that going back one version costs nothing. When you release a version that people go back to, add its copy.
- `orca plugin check` runs the real worker on your machine, so it is not part of the tests.
- CI runs on Linux without the Orca CLI, so it runs `npm run test:node` and not the tests that import `orca/testing`
  (the plugin worker and the panel). Run `npm test` locally before you open a pull request.
- `.githooks/pre-push` runs `npm test` before every push and stops the push when a test fails. It is off until you turn it on in
  your clone: `git config core.hooksPath .githooks`.

## License

[MIT](LICENSE)
