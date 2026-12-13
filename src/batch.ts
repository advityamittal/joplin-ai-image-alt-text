// "Describe images in this notebook" and "... in all notes": the single-note pipeline run over
// many notes. First a scan (read each note, find the images that still need alt text) so the
// user sees "Note 3 of 12"; then, note by note: shrink the images, ask the model, show the
// preview with Save and next / Skip this note / Stop, and save once per note.
//
// Resume comes for free: an image that got alt text no longer needs it, so a second run picks
// up where the first stopped. Images the user unticked or skipped are offered again next time.

import type { FolderEntity, JoplinApi, NoteEntity } from './joplin.d.ts';
import { loadResources, planNote, type Plan, type RunDeps } from './command.ts';
import { prepareImage, type PreparedImage } from './image.ts';
import { readSettings, settingsProblems, SETTING_KEYS, type Settings } from './settings.ts';
import { descriptionStepReady, modelDescriber, NoteChangedError, NoteDeletedError, NoteLockedError, proposeAltTexts, stopsTheRun, writeAltTexts, type Describer } from './describe.ts';
import { isLockedNote, isLockedNoteError } from './locked.ts';
import { isNoteGoneError, isTrashed } from './trash.ts';
import { reviewInBatch } from './preview.ts';
import { notify, scanReporter } from './progress.ts';
import { checkConnection, VisionError } from './vision.ts';

export const NOTEBOOK_COMMAND = 'aiAltText.describeImagesInNotebook';
export const ALL_NOTES_COMMAND = 'aiAltText.describeImagesInAllNotes';

/** Joplin's list endpoints return at most 100 items per page. */
export const PAGE_SIZE = 100;
/** Safety stop for the paging loop: 2,000 pages = 200,000 notes. */
const MAX_PAGES = 2000;

/** Every note in a notebook (its own notes, not sub-notebooks) or in the whole profile, id + title, oldest first. */
export async function listNotes(api: JoplinApi, folderId: string | null, pageSize = PAGE_SIZE): Promise<{ id: string; title: string }[]> {
	const path = folderId ? ['folders', folderId, 'notes'] : ['notes'];
	const out: { id: string; title: string }[] = [];
	for (let page = 1; page <= MAX_PAGES; page++) {
		const res = await api.data.get(path, { fields: ['id', 'title'], limit: pageSize, page, order_by: 'created_time', order_dir: 'ASC' });
		for (const item of res?.items ?? []) out.push({ id: item.id, title: item.title });
		if (!res?.has_more) break;
	}
	return out;
}

export interface NoteWork {
	note: NoteEntity;
	plan: Plan;
}

/** Reads each note and keeps those with at least one image that needs alt text. `onProgress`
 * hears, before each note, how many notes have been checked so far (0, 1, 2, ...). A note deleted
 * or moved to the trash since it was listed counts as `deleted`, not as unreadable. */
export async function scanNotes(api: JoplinApi, notes: { id: string }[], onProgress?: (done: number) => Promise<void> | void): Promise<{ work: NoteWork[]; unreadable: number; locked: number; deleted: number; images: number }> {
	const work: NoteWork[] = [];
	let unreadable = 0;
	let locked = 0;
	let deleted = 0;
	let images = 0;
	for (let i = 0; i < notes.length; i++) {
		await onProgress?.(i);
		const id = notes[i].id;
		let note: NoteEntity;
		try {
			note = await api.data.get(['notes', id], { fields: ['id', 'title', 'body', 'deleted_time'] });
		} catch (e) {
			if (isLockedNoteError(e)) locked++; // Joplin 3.7.16 with note lock on
			else if (isNoteGoneError(e)) deleted++; // deleted since it was listed
			else unreadable++;
			continue;
		}
		if (isLockedNote(note)) { // Joplin 3.8+: the placeholder body
			locked++;
			continue;
		}
		if (isTrashed(note)) { // moved to the trash since it was listed
			deleted++;
			continue;
		}
		if (!note?.body || !/:\/[a-f0-9]{32}/.test(note.body)) continue; // no resource links at all
		const plan = planNote(note.body, await loadResources(api, note.body));
		if (plan.candidates.length) {
			work.push({ note, plan });
			images += plan.candidates.length;
		}
	}
	return { work, unreadable, locked, deleted, images };
}

export interface BatchDeps extends RunDeps {
	/**
	 * The model check run once before the scan (default: `checkConnection`, the same check as the
	 * "Check AI Alt Text model connection" command). Like the eval: when `describer` is a stand-in
	 * and no `checkModel` is given, nothing is checked.
	 */
	checkModel?: (s: Settings) => Promise<string>;
}

/**
 * Before a big scan, asks Ollama once (metadata only, no image) whether the model is installed and
 * reads images, so a wrong model is refused before the user waits through the scan. Returns the
 * refusal, or null to go on. Only Ollama is asked (OpenAI-compatible servers do not say whether a
 * model reads images). Refuses on what would also stop or spoil the run (model missing or
 * text-only, Ollama unreachable, settings, key); an odd answer from the check itself (HTTP error,
 * not JSON) is not a refusal: the first image will show it, as before.
 */
export async function modelRefusal(settings: Settings, deps: BatchDeps): Promise<string | null> {
	if (settings.provider !== 'ollama') return null;
	const check = deps.checkModel ?? (deps.describer ? null : (s: Settings) => checkConnection(s, deps.visionOptions));
	if (!check) return null;
	try {
		await check(settings);
		return null;
	} catch (e) {
		if (e instanceof VisionError && ['model', 'config', 'network', 'timeout', 'auth'].includes(e.kind)) return `AI Alt Text: ${e.message}`;
		if (e instanceof VisionError) return null;
		throw e;
	}
}

export interface BatchResult {
	message: string;
	scanned: number;
	notesWithWork: number;
	imagesNeeding: number;
	reviewed: number;
	savedNotes: number;
	savedImages: number;
	skippedNotes: number;
	conflicts: number;
	/** Locked notes (Joplin's note lock) left alone: at the scan, or locked during the run. */
	locked: number;
	/** Notes deleted or moved to the trash after they were listed (by the user or by sync): left alone. */
	deleted: number;
	stoppedAt?: number;
}

/**
 * Runs the batch over one notebook (`folderId`, or the selected notebook when undefined) or over
 * every note (`folderId` null).
 */
export async function runDescribeMany(api: JoplinApi, folderId: string | null | undefined, deps: BatchDeps = {}): Promise<BatchResult> {
	const empty = { scanned: 0, notesWithWork: 0, imagesNeeding: 0, reviewed: 0, savedNotes: 0, savedImages: 0, skippedNotes: 0, conflicts: 0, locked: 0, deleted: 0 };
	const settings = readSettings(await api.settings.values(SETTING_KEYS));
	const problems = settingsProblems(settings);
	if (problems.length) return { ...empty, message: `AI Alt Text can't run yet:\n- ${problems.join('\n- ')}` };

	let where = 'all notes';
	if (folderId === undefined) {
		const folder: FolderEntity | null = await api.workspace.selectedFolder();
		if (!folder) return { ...empty, message: 'Select a notebook first.' };
		folderId = folder.id;
		where = `notebook "${folder.title}"`;
	} else if (folderId) {
		const folder = await api.data.get(['folders', folderId], { fields: ['id', 'title'] }).catch(() => null);
		where = folder?.title ? `notebook "${folder.title}"` : 'this notebook';
	}

	const refusal = await modelRefusal(settings, deps);
	if (refusal) return { ...empty, message: refusal };

	const notes = await listNotes(api, folderId);
	const { work, unreadable, locked, deleted, images } = await scanNotes(api, notes, scanReporter(api, where, notes.length, deps.now));
	const counts = { ...empty, scanned: notes.length, notesWithWork: work.length, imagesNeeding: images, locked, deleted };
	const unread = unreadable ? ` ${unreadable} note(s) could not be read.` : '';
	if (!work.length) return { ...counts, message: `No images in ${where} need alt text (${notes.length} note(s) checked).${lockedText(locked)}${deletedText(deleted)}${unread}` };
	if (!deps.describer && !descriptionStepReady()) {
		return { ...counts, message: `${images} image(s) in ${work.length} of ${notes.length} note(s) in ${where} need alt text. The description step (src/core/altText.ts) failed its self-check, so no image was sent.${unread}` };
	}

	let fatal: unknown = null;
	const inner: Describer = deps.describer ?? modelDescriber(settings, deps.visionOptions);
	const describer: Describer = async (ctx, image) => {
		try {
			return await inner(ctx, image);
		} catch (e) {
			if (stopsTheRun(e)) fatal = e;
			throw e;
		}
	};

	const r: Omit<BatchResult, 'message'> = { ...counts };
	for (let i = 0; i < work.length; i++) {
		// Re-read: the note may have changed since the scan (the user keeps working meanwhile).
		let note: NoteEntity;
		try {
			note = await api.data.get(['notes', work[i].note.id], { fields: ['id', 'title', 'body', 'deleted_time'] });
		} catch (e) {
			if (isLockedNoteError(e)) r.locked++; // locked since the scan (Joplin 3.7.16)
			else if (isNoteGoneError(e)) r.deleted++; // deleted since the scan (trash emptied, sync)
			else throw e;
			continue;
		}
		if (isLockedNote(note)) { // locked since the scan (Joplin 3.8+)
			r.locked++;
			continue;
		}
		if (isTrashed(note)) { // moved to the trash since the scan: read-only in Joplin, left alone
			r.deleted++;
			continue;
		}
		const plan = note.body === work[i].note.body ? work[i].plan : planNote(note.body, await loadResources(api, note.body));
		if (!plan.candidates.length) continue;
		const prepared: PreparedImage[] = [];
		for (const resource of new Map(plan.candidates.map(c => [c.resource.id, c.resource])).values()) {
			try {
				prepared.push(await prepareImage(api, resource, settings.maxImageSide));
			} catch { /* shown as "could not be prepared" in the preview */ }
		}
		if (prepared.length) await notify(api, `AI Alt Text: note ${i + 1} of ${work.length}, describing ${prepared.length} image(s) with ${settings.model}...`);
		const proposals = await proposeAltTexts(note, plan, prepared, settings, describer);
		if (fatal) {
			r.stoppedAt = i + 1;
			const why = fatal instanceof Error ? fatal.message : String(fatal);
			return { ...r, message: summary(where, r, `Stopped at note ${i + 1} of ${work.length}: ${why}`) + unread };
		}
		if (!proposals.some(p => p.alt)) continue;
		r.reviewed++;
		const review = await reviewInBatch(api, note.title, proposals, settings.maxChars, `Note ${i + 1} of ${work.length} in ${where}`);
		if (review.action === 'stop') {
			r.stoppedAt = i + 1;
			return { ...r, message: summary(where, r, `Stopped at note ${i + 1} of ${work.length}; run it again to continue.`) + unread };
		}
		if (review.action === 'skip' || !review.changes.length) {
			r.skippedNotes++;
			continue;
		}
		try {
			r.savedImages += await writeAltTexts(api, note.id, note.body, review.changes);
			r.savedNotes++;
		} catch (e) {
			if (e instanceof NoteLockedError) r.locked++;
			else if (e instanceof NoteDeletedError) r.deleted++;
			else if (e instanceof NoteChangedError) r.conflicts++;
			else throw e;
		}
	}
	return { ...r, message: summary(where, r, 'Done.') + unread };
}

function summary(where: string, r: BatchResult | Omit<BatchResult, 'message'>, end: string): string {
	const parts = [`Saved alt text for ${r.savedImages} image(s) in ${r.savedNotes} note(s) of ${where}.`];
	if (r.skippedNotes) parts.push(`Skipped ${r.skippedNotes} note(s).`);
	if (r.conflicts) parts.push(`${r.conflicts} note(s) changed while you were reviewing and were not saved.`);
	if (r.locked) parts.push(lockedText(r.locked).trim());
	if (r.deleted) parts.push(deletedText(r.deleted).trim());
	parts.push(end);
	return parts.join(' ');
}

function lockedText(n: number): string {
	return n ? ` ${n} locked note(s) left alone (AI Alt Text never reads or changes locked notes).` : '';
}

function deletedText(n: number): string {
	return n ? ` ${n} note(s) deleted or moved to the trash during the run were left alone.` : '';
}
