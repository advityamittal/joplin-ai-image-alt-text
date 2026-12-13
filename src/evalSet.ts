// One image set for both evals (milestone 5): the images the search check is about are the
// images the description-quality eval rates. A developer command, run inside Joplin:
//
// 1. Open the search-check query note (one line per query: a link to the note holding the image,
//    then the query; see searchCheck.ts).
// 2. Run "AI Alt Text: export eval set (developer)" BEFORE describing any image.
// 3. It writes <plugin data folder>/eval-set-<time>/ with one img-NNN.jpg per image that still
//    needs alt text in the linked notes, shrunk like the plugin shrinks images before sending
//    them, and set.jsonl in the format `npm run eval -- --set <folder>` reads.
//
// Rules: notes are taken in the order of their first query line; a note named on several lines
// gets the query of its FIRST line (the other lines are counted, and still count in the search
// check). Inside a note, images go in reading order; an image used twice (in one note or in two
// notes) is exported once, with the context of its first place. Images that already have useful
// alt text are skipped, which is why the export comes before any description. Nothing in any
// note changes, and no model is called. The folder holds the user's own images: it stays on
// this computer.

import type { JoplinApi, NoteEntity } from './joplin.d.ts';
import { loadResources, planNote } from './command.ts';
import { prepareImage } from './image.ts';
import { textAround } from './describe.ts';
import { readSettings, SETTING_KEYS } from './settings.ts';
import { parseQueries } from './searchCheck.ts';
import { isLockedNote, isLockedNoteError } from './locked.ts';
import { isTrashed } from './trash.ts';

export const EXPORT_EVAL_SET_COMMAND = 'aiAltText.exportEvalSet';

/** One line of set.jsonl (the fields src/eval/run.ts reads, plus the note it came from). */
export interface EvalSetRow {
	id: string;
	file: string;
	noteTitle: string;
	textAround: string;
	query: string;
	noteId: string;
}

export interface EvalSetExport {
	dir: string;
	rows: EvalSetRow[];
	notes: number;
	/** Query lines whose note was already in the set (first line's query is used). */
	extraQueries: number;
	skipped: { noteId: string; reason: string }[];
	problems: string[];
	maxImageSide: number;
}

export type Writer = (path: string, data: string | Uint8Array) => Promise<void>;

export const imageId = (n: number) => `img-${String(n).padStart(3, '0')}`;

/** Builds the set from a query-note body and writes it with `write` (fs-extra in the plugin). */
export async function exportEvalSet(api: JoplinApi, queryBody: string, dir: string, write: Writer): Promise<EvalSetExport> {
	const settings = readSettings(await api.settings.values(SETTING_KEYS));
	const { items, problems } = parseQueries(queryBody);
	const queryOf = new Map<string, string>();
	let extraQueries = 0;
	for (const item of items) {
		if (queryOf.has(item.noteId)) extraQueries++;
		else queryOf.set(item.noteId, item.query);
	}
	const out: EvalSetExport = { dir, rows: [], notes: 0, extraQueries, skipped: [], problems, maxImageSide: settings.maxImageSide };
	const done = new Set<string>();
	const images: { row: EvalSetRow; jpeg: Uint8Array }[] = [];
	for (const [noteId, query] of queryOf) {
		let note: NoteEntity;
		try {
			note = await api.data.get(['notes', noteId], { fields: ['id', 'title', 'body', 'deleted_time'] });
		} catch (e) {
			out.skipped.push({ noteId, reason: isLockedNoteError(e) ? 'target note is locked' : 'target note not found' });
			continue;
		}
		if (isLockedNote(note)) {
			out.skipped.push({ noteId, reason: 'target note is locked' });
			continue;
		}
		if (isTrashed(note)) { // a search can't fairly be asked to find a note the user threw away
			out.skipped.push({ noteId, reason: 'target note is in the trash' });
			continue;
		}
		const plan = planNote(note.body, await loadResources(api, note.body));
		for (const s of plan.skipped) out.skipped.push({ noteId, reason: s.reason });
		let fromThisNote = 0;
		for (const c of plan.candidates) {
			if (done.has(c.resource.id)) {
				out.skipped.push({ noteId, reason: 'same image already in the set' });
				continue;
			}
			done.add(c.resource.id);
			let base64: string;
			try {
				base64 = (await prepareImage(api, c.resource, settings.maxImageSide)).base64Jpeg;
			} catch {
				out.skipped.push({ noteId, reason: 'could not be prepared' });
				continue;
			}
			const id = imageId(images.length + 1);
			images.push({
				row: { id, file: `${id}.jpg`, noteTitle: note.title, textAround: textAround(note.body, c.ref), query, noteId },
				jpeg: Buffer.from(base64, 'base64'),
			});
			fromThisNote++;
		}
		if (fromThisNote) out.notes++;
	}
	if (!images.length) return out;
	for (const { row, jpeg } of images) await write(`${dir}/${row.file}`, jpeg);
	await write(`${dir}/set.jsonl`, images.map(i => JSON.stringify(i.row)).join('\n') + '\n');
	out.rows = images.map(i => i.row);
	return out;
}

/** The message the command shows. */
export function exportMessage(r: EvalSetExport): string {
	const skips = new Map<string, number>();
	for (const s of r.skipped) skips.set(s.reason, (skips.get(s.reason) ?? 0) + 1);
	const skipText = [...skips].map(([reason, n]) => `${n} ${reason}`).join(', ');
	if (!r.rows.length) {
		return `No images to export: none of the notes linked from this note has an image that still needs alt text` +
			(skipText ? ` (skipped: ${skipText})` : '') + '. Export the set before describing the images.' +
			(r.problems.length ? `\nLines skipped: ${r.problems.join('; ')}.` : '');
	}
	const parts = [`Exported ${r.rows.length} image(s) from ${r.notes} note(s) to ${r.dir}`];
	if (skipText) parts.push(`Skipped: ${skipText}.`);
	if (r.extraQueries) parts.push(`${r.extraQueries} more query line(s) name a note already in the set: each note keeps the query of its first line.`);
	if (r.problems.length) parts.push(`Lines skipped: ${r.problems.join('; ')}.`);
	parts.push('The folder holds your own images: it stays on this computer. Do not commit or share it.');
	parts.push(`Next: npm run eval -- --set "${r.dir}" --models ./models.json --dry-run` +
		(r.maxImageSide > 1024 ? ` --max-side ${r.maxImageSide}` : ''));
	return parts.join('\n');
}

/** The command: queries from the open note, the set to a new folder in the plugin's data folder. */
export async function runExportEvalSetCommand(api: JoplinApi, now = () => new Date().toISOString()): Promise<{ message: string; result?: EvalSetExport }> {
	const note = await api.workspace.selectedNote();
	if (!note) return { message: 'Open the note that lists the search-check queries first.' };
	if (!parseQueries(note.body).items.length) {
		return { message: `No queries found in "${note.title}". One per line: a link to the target note, then the query.` };
	}
	const dir = `${await api.plugins.dataDir()}/eval-set-${now().replace(/[:.]/g, '-')}`;
	const fs = api.require('fs-extra');
	const result = await exportEvalSet(api, note.body, dir, (path, data) => fs.outputFile(path, data));
	return { message: exportMessage(result), result };
}
