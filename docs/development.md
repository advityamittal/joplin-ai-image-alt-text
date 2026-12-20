# AI Alt Text for Joplin — development notes

(The user-facing README is ../README.md. This page is the developer view: status, layout, design notes, tests.)

A Joplin plugin (in development): a vision model writes alt text for the images in your notes,
so screen readers can describe them and Joplin's semantic search can find them by meaning. Based
on the Joplin team's own idea "Automatically label images using AI" (GSoC 2026 ideas list).

Status: v0.26.4 (v0.26.4: CI: every pull request and every push to main runs `npm ci`, the tests, the typecheck, the build and the offline pre-publish check on GitHub Actions; v0.26.3: the .jpl is reproducible: the same code builds the same bytes, so a published .jpl can be checked against a build of its tag; the build tools use tar 8 (dev only); v0.26.2: the preview scrolls itself when it's taller than the dialog: Joplin's dialog page sets `html { overflow: hidden }`, so with two or more images the later text boxes were cut off and couldn't be scrolled to with the mouse; v0.26.1: README only; v0.26.0: `npm run prepublish-check`, run by `npm publish` itself before anything is uploaded: store rules, the publish/ files of this version, the npm name and the store catalogue; v0.25.0: a test that the package passes the checks Joplin's plugin store runs on an npm package, src/storeRules.ts; v0.24.0: the eval prints whether the Mac is plugged in and whether Low Power Mode is on, beside its speeds; v0.23.2: comments and the lock file only, after reading how Joplin 3.7.24 re-renders an open dialog; v0.23.1: no toast while a dialog is open; v0.22.0: an actionable "Ollama isn't answering" message, a pre-check when the start-up load had failed, compact dialogs except the preview; v0.23.0: the same in the notebook dialog, and store packaging: not private, user-facing README) — first real install done on Joplin 3.7.24 (macOS, qwen2.5vl:3b, 2026-12-13): the plugin
loads, reaches Ollama without CORS trouble and writes the alt text. Two UX bugs it found are fixed:
the preview is stacked with a full-width text box in a big dialog (90vw x 90vh on 3.7.24) (v0.20.0; the proposal
was cut off before), and the dialog says "Describing..." at once, for one note (v0.20.0) and for a
whole notebook (v0.20.1). The model loads when Joplin starts (v0.21.0, Ollama only, a setting,
on by default): a cold load took ~33 s on a MacBook Air M3, a loaded qwen2.5vl:3b ~8 s per image,
so the first description no longer waits for the load. The model then holds its memory (about
3 GB for a 3B model) for "Keep the model loaded" minutes after use (default 30; every request
sends Ollama's keep_alive). The "Describing..." dialog shows a running clock and "Usually about
N s per image on this computer" (v0.21.0 for one note, v0.21.1 for a batch). No quality or search numbers yet. The plugin builds and installs: settings (provider, endpoint, model, remote
opt-in, length, language, image size); "Describe images in this note" (Tools and Note menus) and
"Describe images in this notebook" / "... in all notes" (Tools menu, notebook right-click menu).
Each finds the images lacking useful alt text, shrinks them, asks the vision model once per
image, and shows a preview (thumbnail, current alt text, proposed alt text you can edit or
untick) before writing anything; one save per note, refused if the note changed while you were
reviewing. Locked notes (Joplin's note lock, 3.7.16+ behind a hidden setting) are never read,
described or changed: the note command says the note is locked, and a batch leaves locked notes
alone and counts them, even when a note is locked halfway through the run. Notes in the trash
(read-only in Joplin) are never described or changed either, and a note deleted or moved to the
trash during a batch is skipped and counted instead of stopping the run. The notebook / all-notes commands go note by note ("Note 3 of 12") with Save and
next / Skip this note / Stop, and simply pick up where they stopped next time (described images
no longer need alt text). Only a click on Save writes: Escape is Cancel / Stop, and Enter never
saves, also on Joplin 3.2.0-3.3.4, where Enter in a dialog presses its "OK"-type button. While the model works, the dialog itself says so ("Describing 3 image(s)
with <model>...", with Cancel or Stop; v0.20.0 for one note, v0.20.1 for a batch), and small
notices in a corner of the window (Joplin toasts) report scan progress on big notebooks ("checked
500 of 2000 notes") before the dialog opens. At the first real install the toasts were not seen
(cause unchecked), which is why the dialog now carries the status; since v0.23.1 no toast is sent while
a dialog is open, because Joplin shows plugin dialogs as modal (showModal) and a toast would sit under
the backdrop (read in Joplin's source; details in `src/progress.ts`). Clients for Ollama and OpenAI-compatible vision APIs (timeouts, one
retry, clear errors, local-only unless you opt in) and "Check AI Alt Text model connection" (for
Ollama it also asks whether the model can read images, from the model's metadata, and refuses a
text-only model; Ollama 0.6.4 or later reports this). The notebook / all-notes commands run the
same check once before their scan, so a model that isn't pulled, can't read images, or an Ollama
that isn't running is refused at once instead of after the user has waited through a big scan.
The description step (`src/core/altText.ts`, pair-coded) is in: the prompt follows
the W3C WAI alt-text guidance (what the image is for in this note, quote text when the text is
the point, no "Image of", one or two sentences within the length limit, in the chosen language)
and fences the note's own text as data, not instructions, against prompt injection; the reply is
cleaned (labels, Markdown, quotes and filler removed, refusals dropped, cut at a sentence end)
before it is ever proposed. Not yet tried against a real vision model: that is the next step.

Principles: nothing in a note changes without a preview the user confirms; images go only to a
model the user chose.

Needs Joplin desktop 3.2 or later (every plugin API the describe commands call has been in Joplin
since 3.1.18, toasts since 3.2.7; `src/compat.ts` lists each one with the version it came in). The
developer search check needs 3.7.3 or later (`joplin.ai.search`); use 3.7.16+ (first stable 3.7) for
runs that count. Installed for real once (Joplin 3.7.24, macOS, 2026-12-13); the rest is tested against a stand-in for Joplin's API.

## Eval (description quality)
To run both evals in one sitting (query note, export, search check before, quality eval and
blind rating, describe, search check after), follow `docs/run-the-evals.md`.

Step 0, one image set for both evals: open the search-check query note (see "Search check"
below) and run **AI Alt Text: export eval set (developer)** from the command palette, before
describing any image. It writes `eval-set-<time>/` in the plugin's data folder: every image that
still needs alt text in the notes the query note links to, shrunk as the plugin shrinks images
before sending them, as `img-001.jpg`, `img-002.jpg`, ..., plus `set.jsonl` with each image's note
title, the text around it and the query of the first line that names its note. Images already
described are left out (so export first); an image used twice is exported once. Nothing in any
note changes and no model is called. The folder holds your own images: it stays on your computer,
so don't commit or share it. The message ends with the `npm run eval` command for that folder.

`npm run eval` runs the plugin's own describer (prompt, model, clean-up) over a folder of real
images outside Joplin, for one or more models, and writes a blind rating sheet:

    npm run eval -- --set ./eval-set --models ./models.json --out ./eval-out

- `eval-set/set.jsonl`: one line per image — `{"id", "file", "noteTitle", "textAround", "query"}`;
  the images are JPEGs already shrunk to at most 1024 px (`sips -Z 1024 *.jpg` on a Mac).
- `models.json`: `[{"label": "qwen-3b", "provider": "ollama", "model": "qwen2.5vl:3b"}, ...]`;
  API keys come from an environment variable named in `apiKeyEnv`, never from the file, and a
  model that is not on this computer needs `"allowRemote": true`, as in the plugin.
- `--dry-run` first: it checks the set and the models and prints the exact prompt each image
  would be sent with (the system prompt once per length limit + language, then every image's
  note context), without sending any image or writing any file.
- Model check, in the dry run and at the start of every real run: each Ollama model's server is
  asked for its metadata only (`/api/tags`, `/api/show`; no image, no generation): is the model
  pulled, and does it list `vision` among its capabilities? A model that fails gets a
  `CANNOT RUN` line in the dry run (exit 1) and is skipped in a real run before any image is sent
  to it, with the reason in the summary; the other models still run. OpenAI-compatible servers
  don't say whether a model reads images, so they are not checked.
- Output: `proposals-<label>.jsonl` (saved as it goes; re-running resumes), `rating-sheet.csv`
  (shuffled, no model names) and `rating-key.csv` (which model wrote each row), plus a short
  printed summary (coverage, errors, speed). Quality is whatever the blind ratings say.
- Scoring the ratings: `npm run ratings -- --out ./eval-out --set ./eval-set [--models ./models.json]`
  refuses a sheet with any row not fully rated (listing every such row), unblinds it with the key,
  and prints per model: coverage (images given alt text / images in the set), mean accurate,
  useful-in-context and concise (0-2), keep as is with a 95% Wilson interval, and how many of the
  whole set it would have kept. Nothing is written.

## Search check (findability)
Does the alt text make images findable through Joplin 3.7's own semantic search? On a test
profile with AI features and the embeddings indexer on:

1. Make a note listing one query per line, each next to a link to the note holding the image it
   should find (drag the note into the editor to get the link):
   `[Lake trip](:/0123...) misty lake at dawn`
2. With that note open, run **AI Alt Text: run search check (developer)** from the command
   palette before describing the images, and again after the alt text is saved and Joplin has
   re-indexed (Joplin picks up edited notes every 3 minutes, up to 100 per pass). Each run is saved as JSON lines in the plugin's
   data folder; no note is changed.
   Each run also records the state of Joplin's index and its embedding model. The check refuses
   to run while Joplin's index is still indexing (or preparing, or off), and says a run does not
   count when a target note is not in the index at all yet.
3. Compare: `npm run search-compare -- before.jsonl after.jsonl` — how many targets were
   returned at all and how many were in the top 5, before and after, and how many targets moved up or down. It says NOT FINAL while any target note's index
   doesn't yet contain its alt text (read straight from Joplin's index with
   `joplin.ai.getEmbeddings`) or a target note was not in the index at all, and NOT COMPARABLE if the runs used different settings or a
   different embedding model.

Relevance "normal" in Joplin 3.7 means at most the 10 best chunks with similarity >= 0.83
(@joplin/lib 3.7.4, services/ai/SearchService.ts), so "not returned" is not the same as "rank > 10".

## Run the tests and build
Needs Node 22.18 or newer (runs TypeScript directly).

    npm install
    npm test
    npm run typecheck
    npm run dist        # -> publish/io.github.advityamittal.ai-alt-text.jpl

Every pull request and every push to main runs the same steps on GitHub Actions (since v0.26.4,
`.github/workflows/ci.yml`: Node 22 on Ubuntu, `npm ci`, `npm test`, `npm run typecheck`,
`npm run dist`, then `node src/prepublish.ts --offline`, the pre-publish check without its two
network reads). A red check on a pull request means one of those failed.

Before publishing to npm (and so to Joplin's plugin store), since v0.26.0:

    npm run prepublish-check            # add -- --offline to skip the two network reads

`npm publish` runs it by itself (the "prepublishOnly" script: tests, typecheck, a fresh `npm run dist`,
then this check) and stops on any problem, before anything is uploaded. It checks: the store's rules
(src/storeRules.ts); that publish/ holds exactly one .jpl and one .json, both of this version, with the
.json's `_publish_hash` equal to the .jpl's sha256 and the version inside the .jpl's own manifest
right (the store reads only the first .jpl and .json it finds); that npm doesn't already have this
version and that the npm name is free or points at this repository; that the store catalogue
(github.com/joplin/plugins, manifests.json) doesn't give our plugin id to another package. It also
prints how many other catalogue plugins mention alt text, captions or image descriptions. It reads
the network only; it writes nothing. A dry run (`npm publish --dry-run`, 2026-12-14, v0.26.0) ran
all four steps, printed READY, and listed the 5-file, 23.6 kB package; nothing was published.

Install the .jpl in Joplin desktop: Tools > Options > Plugins > gear icon > Install from file
(on macOS: Joplin > Settings... > Plugins).

## Layout
- `src/index.ts` — plugin entry: settings, commands, menu items.
- `src/command.ts` — the one-note command: check settings, plan the note, prepare images, describe, preview, save.
- `src/batch.ts` — the notebook / all-notes commands: the model check (Ollama), page through the notes, scan, then the one-note steps note by note.
- `src/trash.ts` — notes deleted or moved to the trash while the plugin works: how Joplin's data API answers, and how the commands leave them alone.
- `src/locked.ts` — locked notes (Joplin's note lock): how Joplin hands them to plugins, and how the commands recognise them and leave them alone.
- `src/describe.ts` — one call per image, proposals per place, text around each image for context, the single conflict-checked save.
- `src/preview.ts` — the preview dialog (stacked HTML, buttons, the "Describing..." view for one note and for a batch) and reading back what the user confirmed.
- `src/warmup.ts` — the start-up model load (Ollama) and the per-image time the dialog quotes.
- `src/progress.ts` — progress toasts: scan progress for big notebooks, only while no dialog is open (v0.23.1).
- `src/settings.ts` — settings, defaults, and the local-only check.
- `src/image.ts` — read a resource and shrink it to a JPEG through Joplin's imaging API.
- `src/vision.ts` — Ollama and OpenAI-compatible clients: one image + prompt in, the model's text out; connection check.
- `src/core/markdownImages.ts` — find images, judge their alt text, write alt text back.
- `src/core/altText.ts` — the prompt sent with each image and the clean-up of the model's reply (pair-coded).
- `src/joplin.d.ts` — the parts of Joplin's plugin API this plugin uses.
- `src/compat.ts` — which Joplin version each API came in, and how to tell at run time (Joplin's API proxy makes every method look present).
- `src/prepublish.ts` — `npm run prepublish-check` (v0.26.0): the store rules, publish/ for this version, npm and the store catalogue, before `npm publish` uploads anything (not part of the plugin bundle).
- `src/storeRules.ts` — the checks Joplin's plugin store runs when it picks the package up from npm (name, keyword, publish/ files, manifest id/version/categories, repository URL, versions in step); tested against the real package.json, package-lock.json and manifest (not part of the plugin bundle).
- `src/searchCheck.ts` — the developer search-check command: ranks from `joplin.ai.search`, re-index check, saved runs.
- `src/evalSet.ts` — the developer export command: the eval image set (JPEGs + set.jsonl) from the search-check query note.
- `src/eval/run.ts`, `src/eval/cli.ts` — the description-quality eval runner (not part of the plugin bundle).
- `src/eval/power.ts` — whether the Mac is plugged in and in Low Power Mode, printed beside eval speeds (not part of the plugin bundle).
- `src/eval/ratings.ts` — scores the filled blind rating sheet per model (not part of the plugin bundle).
- `src/eval/searchCompare.ts` — compares two search-check runs (not part of the plugin bundle).
- `scripts/build.mjs` — esbuild bundle + tar into the .jpl (tar 8 since v0.26.3). `packJpl` in `src/prepublish.ts` packs it (since v0.26.3: sorted names, mode 0644, every entry dated 2000-01-01, so two builds of the same code give the same `_publish_hash`) and `jplManifest` reads it back.
- `.github/workflows/ci.yml` — CI on GitHub Actions: tests, typecheck, build and the offline pre-publish check on every pull request and push to main (v0.26.4).
- `docs/first-install.md` — checklist for the first install on a real Joplin with a real model.
- `docs/run-the-evals.md` — both evals in one sitting, step by step, and what to paste back.

## Licence
MIT
