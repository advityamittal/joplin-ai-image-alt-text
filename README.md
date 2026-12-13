# AI Alt Text for Joplin

A Joplin plugin (in development): a vision model writes alt text for the images in your notes,
so screen readers can describe them and Joplin's semantic search can find them by meaning. Based
on the Joplin team's own idea "Automatically label images using AI" (GSoC 2026 ideas list).

Status: v0.19.1 — the plugin builds and installs: settings (provider, endpoint, model, remote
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
saves, also on Joplin 3.2.0-3.3.4, where Enter in a dialog presses its "OK"-type button. While it works, small notices in a corner of the window (Joplin
toasts) say what is happening: "checked 500 of 2000 notes" during a big scan, "describing 3
image(s) with <model>" before each wait on the model. Clients for Ollama and OpenAI-compatible vision APIs (timeouts, one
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
runs that count. Tested so far only against a stand-in for Joplin's API, not a real install.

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

Install the .jpl in Joplin desktop: Tools > Options > Plugins > gear icon > Install from file.

## Layout
- `src/index.ts` — plugin entry: settings, commands, menu items.
- `src/command.ts` — the one-note command: check settings, plan the note, prepare images, describe, preview, save.
- `src/batch.ts` — the notebook / all-notes commands: the model check (Ollama), page through the notes, scan, then the one-note steps note by note.
- `src/trash.ts` — notes deleted or moved to the trash while the plugin works: how Joplin's data API answers, and how the commands leave them alone.
- `src/locked.ts` — locked notes (Joplin's note lock): how Joplin hands them to plugins, and how the commands recognise them and leave them alone.
- `src/describe.ts` — one call per image, proposals per place, text around each image for context, the single conflict-checked save.
- `src/preview.ts` — the preview dialog (HTML, buttons; batch buttons) and reading back what the user confirmed.
- `src/progress.ts` — progress toasts: scan progress for big notebooks, a notice before each wait on the model.
- `src/settings.ts` — settings, defaults, and the local-only check.
- `src/image.ts` — read a resource and shrink it to a JPEG through Joplin's imaging API.
- `src/vision.ts` — Ollama and OpenAI-compatible clients: one image + prompt in, the model's text out; connection check.
- `src/core/markdownImages.ts` — find images, judge their alt text, write alt text back.
- `src/core/altText.ts` — the prompt sent with each image and the clean-up of the model's reply (pair-coded).
- `src/joplin.d.ts` — the parts of Joplin's plugin API this plugin uses.
- `src/compat.ts` — which Joplin version each API came in, and how to tell at run time (Joplin's API proxy makes every method look present).
- `src/searchCheck.ts` — the developer search-check command: ranks from `joplin.ai.search`, re-index check, saved runs.
- `src/evalSet.ts` — the developer export command: the eval image set (JPEGs + set.jsonl) from the search-check query note.
- `src/eval/run.ts`, `src/eval/cli.ts` — the description-quality eval runner (not part of the plugin bundle).
- `src/eval/ratings.ts` — scores the filled blind rating sheet per model (not part of the plugin bundle).
- `src/eval/searchCompare.ts` — compares two search-check runs (not part of the plugin bundle).
- `scripts/build.mjs` — esbuild bundle + tar into the .jpl.
- `docs/first-install.md` — checklist for the first install on a real Joplin with a real model.
- `docs/run-the-evals.md` — both evals in one sitting, step by step, and what to paste back.

## Licence
MIT
