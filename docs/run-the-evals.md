# Run the evals — one sitting at the Mac

> **macOS:** Joplin's settings are under **Joplin → Settings…** (⌘,), not Tools → Options; the sections are the same (found at the first real install, 2026-12-13).

Both evals in one go: **quality** (are the descriptions good? blind-rated) and **findability**
(do images become findable through Joplin's semantic search?). About 60-90 minutes, most of it
waiting on the model and on Joplin's indexer. Every command, menu name and file name below is
taken from the code; Joplin's own setting names, folders and search presets are taken from
Joplin's source (@joplin/lib 3.7.4); anything neither can confirm is marked UNCHECKED.

Only output printed on this computer counts as a result. Paste the printed blocks (and the
rating sheet's totals) into the issue or PR; nothing measured in the cloud is a result.

## 0. Before you start (once)
1. Node 22.18 or newer (`node --version`; the eval runs TypeScript directly).
2. Ollama running, and the models you want to compare pulled, e.g.
   `ollama pull qwen2.5vl:3b` and `ollama pull qwen2.5vl:7b` (decided 2026-12-10: a 3B and a 7B
   Ollama vision model; a paid API only if you give a key).
3. The plugin built and installed, and `docs/first-install.md` checks 1-2 passing, on Joplin
   desktop **3.7.16 or later** (the first stable 3.7; the search check needs `joplin.ai.search`, in
   Joplin since 3.7.3, and its index-ready guard needs `joplin.ai.getIndexStatus`, since 3.7.8).
4. A test profile (or a copy of your notes) with Joplin's AI search on. In Tools > Options > **AI**:
   - **Enable AI features (Beta)**: turn it on (off by default).
   - **Index notes for AI search**: leave it on (on by default; shown once AI features are on).
     The embedding model runs on this computer.
   - **Allow remote AI providers**: leave it off. Neither the index nor this plugin needs it
     (the plugin calls Ollama itself, with its own settings).
   - Joplin's own **Chat provider / Base URL / Model** are for Joplin's chat panel, not for this
     plugin; they can stay as they are.
   If AI search is off, the search check says so ("needs Joplin 3.7.3 or later on desktop, with AI
   features and the embeddings indexer turned on", or the index state "disabled").
5. **Plug the Mac in and turn Low Power Mode off** (System Settings > Battery) for the whole
   sitting. On the author's Mac (M3, 2026-12-13) a bare Ollama call took about 20-25 s per image
   on battery with Low Power Mode on, against about 8 s plugged in. Both `npm run eval` runs
   print a `power:` line (read with `pmset`; nothing is changed); if it says ON BATTERY or Low
   Power Mode ON, the speeds in that summary are not comparable with a plugged-in run. Quit other
   heavy jobs too (a training run, a big build).
6. In the repo folder, write `models.json` (no keys in it; a key goes in an environment variable
   named by `apiKeyEnv`):

       [
         {"label": "qwen-3b", "provider": "ollama", "model": "qwen2.5vl:3b"},
         {"label": "qwen-7b", "provider": "ollama", "model": "qwen2.5vl:7b"}
       ]

   Optional per model: `endpoint`, `maxChars` (default 250), `language` (default `en`); a model
   not on this computer also needs `"allowRemote": true`.

## 1. Write the query note FIRST (before any image has alt text)
In Joplin, make a note (any title). One line per query: a link to the note holding the image,
then the search a person would type to find that image. Drag the target note into the editor to
get the link:

    [Lake trip](:/0123...) misty lake at dawn
    [Planning](:/4567...) whiteboard with the Q3 roadmap

Lines starting with `#` and empty lines are ignored; a line needs exactly one note link (or a bare
32-character note id). You write the queries, before you look at any proposed alt text
(decided 2026-12-10: otherwise the queries learn from the answers). Aim for 60-100 images across
the linked notes; every image in a linked note that needs alt text goes into the set, and a note
with several images still counts once in the search check.

## 2. Export the image set
With the query note open: command palette > **AI Alt Text: export eval set (developer)**.
It writes `<plugin data folder>/eval-set-<time>/`: `img-001.jpg`, `img-002.jpg`, ... (every image
that still needs alt text in the linked notes, shrunk as the plugin shrinks them) and `set.jsonl`.
No note changes, no model is called. The message shows the folder's full path and ends with the
`npm run eval` command to use; copy the path from there. The folder holds your own images: don't
commit or share it.

Where that is, from Joplin's source: the plugin data folder is
`<profile folder>/plugin-data/io.github.advityamittal.ai-alt-text/`. The profile folder is
`~/.config/joplin-desktop` for the default profile and `~/.config/joplin-desktop/profile-<id>`
for any other profile, such as a test profile (the folder name `joplin-desktop` is the desktop
app's name; confirm it on first install). To see the profile folder in Joplin: Tools > Options >
General, which says "Notes and settings are stored in: ...". If you started Joplin with
`--profile <folder>` (a separate test profile), the profile folder is that folder.

## 3. Search check — BEFORE
Same note open: command palette > **AI Alt Text: run search check (developer)**. It records, per
query, where the target note ranks among the notes `joplin.ai.search` returns (relevance
"normal", top 5), and saves `<plugin data folder>/search-check/search-check-<time>.jsonl`. Note
that file's path from the message: it is `before.jsonl` below. The message also shows the state of
Joplin's index, how many notes it holds, and the embedding model.

This is the one run you can't redo once alt text is written, so the check guards it (from
Joplin's source, @joplin/lib 3.7.4):
- While Joplin's index is "indexing" (search works but results are incomplete), "preparing"
  (model downloading or loading), "disabled" or "unavailable", the check refuses and saves
  nothing; the message says what to do. Run it again a minute later.
- Joplin's first full scan indexes 100 notes per pass every 30 seconds and reads "ready" between
  passes. If the message says "Not every note is in Joplin's index yet", run the check again a
  minute later and compare the count: use a run taken once the count stops rising (empty notes
  are never indexed, so it may stay a little under the total).
- If the message says **THIS RUN DOES NOT COUNT**, a target note is not in the index at all yet:
  wait and run it again. `npm run search-compare` refuses such a run too (NOT FINAL).

What "normal" means in Joplin's source: at most the 10 best-matching chunks, each with a
similarity of at least 0.83 ("strict" is 5 chunks at 0.86, "loose" 20 at 0.74; tuned for the
bundled multilingual-e5-small model). So a target "not returned" was below 0.83 or outside the 10
best chunks; it does not mean "ranked 11th or lower". Decided 2026-12-10: keep "normal" and top 5,
and report both "returned at all" and "in the top 5" (search-compare prints both).

## 4. Quality eval
In the repo folder:

    npm run eval -- --set "<the eval-set folder>" --models ./models.json --dry-run

The dry run sends no image and writes nothing: it checks the set and every model and prints the
exact prompt each image would be sent with. For each Ollama model it also asks Ollama (metadata
only) whether the model is pulled and reads images, and prints a `check:` line under the model.
It exits 1 if a model can't run: `CANNOT RUN` with the fix (`ollama pull <model>`, a model that
reads images, or `models.json`). Ollama must be running for this.
Then the real run:

    npm run eval -- --set "<the eval-set folder>" --models ./models.json --out ./eval-out

(add `--max-side N` if the export message did; `--only qwen-3b` runs one model). It writes
`eval-out/proposals-<label>.jsonl` as it goes (stop and re-run to resume), then
`eval-out/rating-sheet.csv` (shuffled, no model names) and `eval-out/rating-key.csv`, and prints a
summary (coverage, errors, speed, and the `power:` line read at the start and the end of the run).
**Copy that printed block.**

**Rate before you describe anything in Joplin.** Fill in `rating-sheet.csv` without opening
`rating-key.csv`. Doing it now keeps it blind: once you have seen the plugin's previews in step 5
you would recognise one model's sentences. The rubric (pre-registered in eval.md, decided
2026-12-10):
- `accurate_0_2`: 2 = everything it says is in the image; 1 = a small error or a guess stated as
  fact; 0 = wrong about the main subject.
- `useful_in_context_0_2`: 2 = says what this image is for in this note (what a screen-reader
  user or a search would need); 1 = correct but generic; 0 = misses the point of the image.
- `concise_0_2`: 2 = nothing to cut; 1 = some padding ("image of", repeats the note); 0 = far too
  long or rambling.
- `keep_as_is_y_n`: y = you would save it unedited; n = you would edit or reject it.
- `notes`: free text, optional.
Every row needs all four marks (0, 1 or 2; y or n). Save as CSV with commas (UTF-8). Then:

    npm run ratings -- --out ./eval-out --set "<the eval-set folder>" --models ./models.json

It refuses a sheet with any row not fully rated (and lists every such row), unblinds with the key,
and prints per model: coverage (images it gave alt text for / images in the set), the mean of each
0-2 score, keep as is (with a 95% interval) and how many of the whole set it would have kept.
Nothing is written. **Copy that printed block.**

## 5. Describe in Joplin
Tools > Options > AI Alt Text: set Model to the model you will use (decided 2026-12-10: the
best-rated one from step 4; the plugin ships with no model chosen). Then, for the notes the query note links to:
right-click their notebook > **Describe images in this notebook (AI alt text)** (or Tools >
**Describe images in all notes (AI alt text)**). Each note shows a preview; **Save and next**
writes it. Decided 2026-12-10: save proposals exactly as proposed (this measures the model, not
model + you); untick a bad one rather than editing it, and write down how many you unticked.

## 6. Search check — AFTER
Joplin picks up edited notes every 3 minutes, up to 100 per pass, so wait a few minutes, then run **AI Alt Text: run search
check (developer)** again with the query note open. If the message says target notes "are not
re-indexed with their current alt text yet", wait and run it again. That file is `after.jsonl`.

    npm run search-compare -- "<before.jsonl>" "<after.jsonl>"

It prints the embedding model of each run, how many targets were returned at all and how many
were in the top 5, before and after, and how many targets moved up or down. It says **NOT FINAL** (exit 1) while any target's index is stale, and
**NOT COMPARABLE** if the two runs used different settings or a different embedding model. The
"stale" check reads each target note's indexed text straight from Joplin's index, so it only says
NOT FINAL while the indexer really hasn't caught up. **Copy the printed block.**

## 7. What to paste back
1. The `npm run eval` summary block (with its `power:` line) and the `npm run ratings` block (step 4).
2. The `npm run search-compare` block (step 6), only once it no longer says NOT FINAL.
3. How many proposals you unticked or edited in step 5, and the model you used there.
4. Anything that failed: the exact message.
