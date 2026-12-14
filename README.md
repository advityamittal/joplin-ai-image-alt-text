# AI Alt Text for Joplin

Images in your notes are invisible to screen readers and to search. A pasted screenshot gets its file name as alt text ("Screenshot 2025-08-11 at 4.12.20 PM.png") and nothing else. This plugin has a vision model describe each image in one short sentence, shows you the proposal, and writes it into the note as alt text when you press Save. Screen readers can then read the image, and Joplin's search (including its AI semantic search) can find the note by what's in the picture.

It implements an idea from Joplin's own GSoC 2026 ideas list ("Automatically label images using AI").

## What it does
- **Tools → Describe images in this note**: describes every image that has no real alt text yet (a file name doesn't count).
- **Describe images in this notebook / in all notes**: goes note by note, with Save and next / Skip / Stop. Run it again later and it continues where you stopped.
- **You review everything.** Each proposal appears in an editable box with a "Use" tick. Nothing in a note changes until you press Save, and a note you edited while the preview was open is never overwritten.
- **Context-aware.** The model sees the note's title and the text around the image, so it can say what the image is *for*, following W3C guidance on alt text ("no 'Image of…'", quote text when the text is the point).
- **Tools → Check AI Alt Text model connection** confirms the model is installed and can read images.

## Private by default
Images go only to a model you choose. The default is **Ollama on your own computer**, so nothing leaves your machine. A model on another computer (an OpenAI-compatible API) is refused unless you explicitly turn on "Allow sending images to a model that is not on this computer". Locked notes and notes in the trash are never read.

## Setup (about 5 minutes)
1. Install [Ollama](https://ollama.com) and pull a vision model, e.g. `ollama pull qwen2.5vl:3b` (about 3 GB).
2. Install this plugin from Joplin's plugin store (Settings → Plugins) and restart Joplin.
3. **Settings → AI Alt Text** (on macOS: Joplin → Settings): set **Model** to `qwen2.5vl:3b`.
4. **Tools → Check AI Alt Text model connection**, then open a note with an image and run **Tools → Describe images in this note**.

If Ollama isn't running, the plugin says so at once and how to start it; nothing is sent or changed.

## Speed
The plugin loads the model as soon as Joplin starts and keeps it loaded for 30 minutes after use (both are settings), so the first description doesn't wait for a load. With the model loaded, `qwen2.5vl:3b` took about **8 s per image** on a MacBook Air M3 (plugged in). Low Power Mode or battery saving can make it about 3× slower. While it works, the dialog shows a running clock and how long images usually take on your computer.

## Requirements
Joplin desktop 3.2 or later. Ollama (0.6.4 or later reports whether a model reads images), or any OpenAI-compatible vision API.

## Development
TypeScript; `npm ci`, `npm test` (160 tests against a stand-in for Joplin's API and a mock model server), `npm run dist` builds `publish/*.jpl`. Development notes ([`docs/development.md`](docs/development.md)), the first-install checklist and the evaluation method (blind-rated quality + a before/after semantic-search check) are in [`docs/`](docs/). Changes are made through pull requests, one per release.

MIT licence.
