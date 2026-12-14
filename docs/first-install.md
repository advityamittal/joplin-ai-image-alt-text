# First install on a real Joplin — checklist

> **macOS:** Joplin's settings are under **Joplin → Settings…** (⌘,), not Tools → Options; the sections are the same (found at the first real install, 2026-12-13).

The plugin is tested against a stand-in for Joplin's API and a mock model server. These are the
things only a real install can confirm. Run through them once on Joplin desktop 3.7+ with a
vision model in Ollama, and note each result (OK / what happened) in the issue or PR.

## Setup (about 10 minutes)
1. Install Ollama (ollama.com) and pull one small vision model, e.g. `ollama pull qwen2.5vl:3b`.
2. Build the plugin: `npm ci && npm run dist`.
3. Joplin: Tools > Options > Plugins > gear icon > Install from file >
   `publish/io.github.advityamittal.ai-alt-text.jpl`; restart Joplin.
4. Use a test profile, or a notebook made for this, not your real notes.
5. Tools > Options > AI Alt Text: set Model to the one you pulled.
6. For checks 9 and 11 only: Tools > Options > AI > **Enable AI features (Beta)** on, **Index notes
   for AI search** on (the default). **Allow remote AI providers** can stay off.

Where the plugin writes its files (the plugin data folder), from Joplin's source (@joplin/lib
3.7.4): `<profile folder>/plugin-data/io.github.advityamittal.ai-alt-text/`, with the profile
folder `~/.config/joplin-desktop` (default profile) or `~/.config/joplin-desktop/profile-<id>`
(other profiles). Tools > Options > General shows the profile folder ("Notes and settings are
stored in: ..."). Write down whether the real path matches.

## Already confirmed in Joplin's source (@joplin/lib 3.7.4), so the checks below only confirm the app
- Check 6: a command on the `folderContextMenu` receives the right-clicked notebook's id as its first
  argument (services/plugins/api/types.ts, MenuItemLocation.FolderContextMenu).
- Check 7: list endpoints take `order_by` (default `updated_time`), `order_dir`, `page` and
  `limit`, and refuse a limit above 100 (services/rest/utils/requestPaginationOptions.ts); the
  plugin asks for 100 per page, ordered by `created_time`.
- Checks 8, 9, 11: `joplin.require('fs-extra')` is one of the two native packages plugins get
  (services/plugins/api/Joplin.ts, `require`).
- Check 11 (binary files), read 2026-12-10 in Joplin's source (laurent22/joplin dev 2828b81): on
  desktop, `joplin.require` is answered inside the plugin's own process, not sent over IPC. The
  plugin API proxy turns the call into `target('require', ['fs-extra'])`
  (packages/lib/services/plugins/sandboxProxy.js), and the plugin window's `target` returns
  `require('fs-extra')` directly (packages/app-desktop/services/plugins/plugin_index.js); that window
  has Node integration on and context isolation off (PluginRunner.ts). So the plugin calls the real
  fs-extra with its own `Uint8Array`, nothing is serialised, and Node writes it as raw bytes. Joplin
  desktop pins fs-extra 11.4.0 (packages/app-desktop/package.json); with that exact version, a
  256-byte `Uint8Array` (every byte value) went through `outputFile` into a new nested folder and
  read back byte-identical, and `readFile` returns a Buffer, which `image.ts` treats as a
  `Uint8Array` (cloud, Node 22, 2026-12-10). Still UNCHECKED until the real install: that
  the exported .jpg files open as pictures (check 11: open one).
- Check 2 (CORS), read 2026-12-10 in both projects' source, so probably no `OLLAMA_ORIGINS` needed:
  Joplin desktop runs each plugin's script in a hidden window loaded from a `file://` URL
  (packages/app-desktop/services/plugins/PluginRunner.ts, laurent22/joplin dev 43fbff8), so the
  plugin's `fetch` to Ollama comes from a `file://` page; Ollama's default allowed origins include
  `file://*` and `app://*` besides localhost (envconfig/config.go `AllowedOrigins`, ollama/ollama
  41f5fe1). Still UNCHECKED: whether Electron sends that page's Origin as `file://` or as `null`
  (Ollama would refuse `null`). If check 2 shows a CORS or 403 error, `OLLAMA_ORIGINS=*` fixes it;
  write down which it was.
- Checks 3 and 4 (form data), read 2026-12-10 in Joplin's source (laurent22/joplin dev 43fbff8): when any
  dialog button is pressed, the dialog page serialises every `<form>` by its `name` attribute with the
  browser's `new FormData(form)` (packages/app-desktop/services/plugins/UserWebviewIndex.js
  `serializeForms`), and `open()` returns it as `formData` only if it is non-empty
  (UserWebviewDialog.tsx). So a ticked "Use" box arrives as `"accept-N": "on"`, an unticked one is
  absent, and the textarea arrives as typed: what `preview.ts` `changesFromForm` expects. Every
  button gets the form data, Cancel and Stop too; the plugin ignores it for them.
- Keys in the dialogs, same source, re-read 2026-12-11 at every Joplin version the plugin supports
  (v3.2.1 to dev 90c2641): Escape presses the first button whose id is `cancel`, `no` or `reject`.
  Since v0.17.3 the batch dialog's Stop button has the id `cancel`, so Escape stops the batch and
  writes nothing (before, Escape did nothing there). Enter presses the first `ok`/`yes`/`confirm`/
  `submit` button: on Joplin 3.2.0-3.3.4 from anywhere in the dialog except a textarea (a "Use"
  checkbox, or just after the dialog opens; hooks/useSubmitHandler.ts at v3.2.1), on 3.3.5+ only
  from a one-line text box (laurent22/joplin 527627b8b). Since v0.19.1 no button has one of those
  ids (Save is `save`), so Enter never saves on any version; in the alt-text box it is a new line,
  which the plugin turns into a space. (Up to v0.19.0 Save was `ok`: on 3.2.0-3.3.4 a stray Enter
  saved every ticked proposal unreviewed.) One gap Joplin fixed itself: with Tools > Options > Note >
  "Security: Improve plugin panel, editor, and dialog security" on (3.4+, off by default), Escape
  does not reach plugin dialogs before 3.6.3 (Joplin #13718, fixed in 345632324); the buttons still
  work. Check 6: press Escape on the second note's dialog and write down that it says "Stopped at
  note 2 of N"; then, on the next run, press Enter with a "Use" box focused and write down that
  nothing was saved.
- Check 1 ("reads images"), read 2026-12-10 in Ollama's source (ollama/ollama 41f5fe1): `POST /api/show`
  takes `{"model": ...}` (api/types.go `ShowRequest`) and answers `capabilities` from
  `publicCapabilities()` (server/routes.go). "vision" is added when the model's GGUF has the
  architecture-qualified key `vision.block_count`, or when the model ships a projector file with a
  vision encoder (server/images.go `ggufCapabilities`, `projectorCapabilities`;
  server/gguf_metadata.go `lookup`). The library's qwen2.5vl is architecture `qwen25vl`, and
  Ollama's own compatibility migration reads `qwen25vl.vision.block_count` from it and writes a
  projector with `clip.has_vision_encoder` (compatmigrate/qwen25vl.go), so either way
  `qwen2.5vl:3b` should list "vision" and pass check 1. Still UNCHECKED until the real install:
  the capability list the pulled model actually reports (`ollama show qwen2.5vl:3b` shows it under
  Capabilities; write it down).

## Checks
| # | Do this | Expect | Code that assumes it |
|---|---------|--------|----------------------|
| 1 | Tools > Check AI Alt Text model connection | "Connected to Ollama at http://localhost:11434 ... is installed and reads images" (with Ollama older than 0.6.4: "... does not report whether a model reads images"); a text-only model is refused with "cannot read images (it lists: ...)" | `vision.ts` checkConnection |
| 2 | Note with one pasted photo > Tools > Describe images in this note | a preview with a thumbnail and a proposal (no CORS error; if there is one, set `OLLAMA_ORIGINS=*` and restart Ollama, and write down what fixed it) | `vision.ts` fetch from the plugin |
| 2b | (v0.20.0) Right after the command, before the model answers | the dialog opens at once on "Describing N image(s) with <model>..." with only Cancel; then the same dialog shows the preview, and **every image's proposed text is visible in a full-width editable box with a "Use this alt text" box** (until v0.19.1 the box was cut off on Joplin 3.7.24 macOS). Cancel while it says Describing: nothing is written | `preview.ts` reviewLive, previewHtml |
| 2c | (v0.21.0) Quit and reopen Joplin with a model set; wait ~1 min; then describe an image | Ollama's log shows a POST /api/generate right after Joplin starts (the start-up load) and `ollama ps` lists the model; the first description doesn't wait for a load. While it works, the dialog shows a running clock and "Usually about N s per image on this computer" after the first run (v0.21.1: in the notebook dialog too). Settings > AI Alt Text > "Load the model when Joplin starts" off: no start-up request | `warmup.ts`, `vision.ts` warmUp + keep_alive |
| 2d | (v0.22.0) Quit Ollama, then describe an image | at once, with no dialog: "Ollama isn't answering at http://localhost:11434, so nothing was sent and nothing changed." plus how to start or install it. Start Ollama and describe again: it works, without restarting Joplin. The "Describing..." view is a compact dialog (also in the notebook dialog, v0.23.0); only the preview is large | `command.ts` pre-check, `vision.ts` ollamaAnswers, `preview.ts` sizeDialog |
| 3 | In the preview, edit the text, keep "Use" ticked, Save | the note's image now reads `![your edited text](:/...)` | `preview.ts` reads `formData[form][name]` |
| 4 | Same, but untick "Use", Save | "No image was ticked: nothing changed." | unticked boxes absent from formData |
| 5 | Run it, and while the preview is open edit the note, then Save | "The note changed while you were reviewing ... nothing was saved" | `describe.ts` writeAltTexts |
| 6 | Right-click a notebook > Describe images in this notebook | "Note 1 of N in notebook ..." dialogs for that notebook only | `folderContextMenu` passes the notebook id |
| 6b | (v0.20.1) Same, on a notebook with 3+ notes that need alt text | one dialog stays open for the whole run: "Note i of N ... Describing k image(s) with <model>..." with only Stop while the model works, then that note's preview (Save and next / Skip this note / Stop), then the next "Describing..." view. Press Stop (or Escape) on a "Describing..." view: the run ends, nothing is written for that note. If the last notes get no proposal, the run's summary appears in the same dialog with Close | `preview.ts` BatchDialog, `batch.ts` |
| 7 | Tools > Describe images in all notes on a profile with 100+ notes | it pages through every note (no "order_by" error) | `batch.ts` listNotes paging |
| 8 | A big PNG (4000 px) in a note | it is sent shrunk (<= 1024 px); no error | `image.ts` imaging API, `fs-extra` via `joplin.require` |
| 9 | Command palette > AI Alt Text: run search check (developer), with AI features + indexer on | a "Search check: ..." message and a .jsonl in the plugin data folder | `searchCheck.ts`, `fs-extra.outputFile` |
| 10 | Joplin 3.2-3.6, if at hand (the oldest you can get) | the plugin loads (app_min_version 3.2) and "Describe images in this note" works; the developer search check says "This Joplin (3.x.y) has no semantic search for plugins ... Nothing was saved"; on 3.2.0-3.3.4, Tab to a "Use" box in the preview and press Enter: nothing is saved and the dialog stays open | `manifest.json`, `preview.ts` SAVE id, `compat.ts` (every API the describe commands call is in Joplin's source since 3.1.18; toasts since 3.2.7; `ai.search` since 3.7.3) |
| 11 | With the search-check query note open: Command palette > AI Alt Text: export eval set (developer) | "Exported N image(s) ..." and an `eval-set-...` folder of .jpg files + set.jsonl in the plugin data folder; then `npm run eval -- --set <that folder> --models ./models.json --dry-run` lists every image; open one .jpg: it shows the picture (the bytes path is read in source, see above) | `evalSet.ts`, `fs-extra.outputFile` with binary data |
| 12 | Tools > Describe images in all notes on a profile with 50+ notes; also check 2 | before the dialog opens, a toast in a corner of the window: "checking N notes ...", then "checked 250 of N ..." on big profiles (at most one every 5 s); none once the dialog is open (v0.23.1: it says "Note i of N ... Describing" itself). Note whether the toast shows at all, how long it stays up and whether several stack or replace each other | `progress.ts`, `dialogs.showToast` with no duration |
| 13 | Optional, if a text-only model is already pulled (e.g. `llama3.2`): set it as the model, then Tools > Describe images in all notes | refused at once with "AI Alt Text: Ollama has the model ..., but it cannot read images (it lists: ...)", with no "checking N notes" toast before it; then set the vision model back | `batch.ts` modelRefusal (the check runs before the scan) |

Anything that fails: copy the exact message. Nothing here is a quality result; quality comes from
the blind-rated eval (`npm run eval`, eval.md). Once these checks pass, run both evals with
`docs/run-the-evals.md`.
