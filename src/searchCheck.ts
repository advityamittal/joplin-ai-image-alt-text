// The findability check (milestone 5): does writing alt text make images findable through
// Joplin 3.7's own semantic search? A developer command, run inside Joplin on a test profile:
//
// 1. Make a note (any title) listing one query per line, each with a link to the note that holds
//    the image it should find:   [Lake trip](:/0123...abcd) misty lake at dawn
//    (drag the target note into the editor to get the link; a bare 32-character note id works
//    too; empty lines and lines starting with # are ignored).
// 2. Open that note and run "AI Alt Text: run search check (developer)" BEFORE describing the
//    images, then again AFTER the alt text is saved and Joplin has re-indexed the notes.
// 3. `npm run search-compare -- before.jsonl after.jsonl` prints what changed.
//
// For each query it records where the target note ranks among the distinct notes returned by
// `joplin.ai.search` (rank 1 = best), and whether Joplin's index has caught up with the note's
// current alt text (once its first full scan is done, Joplin's indexer picks up edited notes
// every 3 minutes, up to 100 per pass, so an "after" run too soon measures the old text). It
// refuses to run while Joplin's index is not ready, and flags target notes not in the index. Every run is saved as JSON lines in the plugin's data
// folder, with the state of Joplin's index and the embedding model it used; nothing in any note
// is changed.
//
// Joplin 3.7's side, from @joplin/lib 3.7.4 (services/ai/SearchService.ts, chunker.ts): the
// indexer embeds each note's body with only the `(:/id)` part of images removed, so `![alt]`
// text is searchable; relevance "normal" returns at most 10 chunks with cosine >= 0.83 (strict:
// 5 / 0.86, loose: 20 / 0.74; tuned for multilingual-e5-small). So "not returned" means below
// 0.83 or outside the 10 best chunks, not "rank > 10".

import type { AiIndexStatus, AiSearchRelevance, AiSearchResult, JoplinApi } from './joplin.d.ts';
import { findResourceImages } from './core/markdownImages.ts';
import { AI_INDEX_SINCE, AI_SEARCH_SINCE, aiSearchProblem, isMissingApiError } from './compat.ts';
import { isLockedNote, isLockedNoteError } from './locked.ts';
import { isTrashed } from './trash.ts';

export const SEARCH_CHECK_COMMAND = 'aiAltText.searchCheck';
export const DEFAULT_K = 5;

export interface QueryItem {
	line: number;
	noteId: string;
	query: string;
}

/** Query lines from a note body: a note link or bare id, plus the query text. */
export function parseQueries(body: string): { items: QueryItem[]; problems: string[] } {
	const items: QueryItem[] = [];
	const problems: string[] = [];
	body.split('\n').forEach((raw, i) => {
		const line = raw.trim();
		if (!line || line.startsWith('#')) return;
		const ids = [...line.matchAll(/(?<![a-f0-9])[a-f0-9]{32}(?![a-f0-9])/g)].map(m => m[0]);
		if (ids.length !== 1) {
			problems.push(`line ${i + 1}: needs exactly one note link or note id (found ${ids.length})`);
			return;
		}
		const query = line.replace(/\[[^\]]*\]\(\s*:\/[a-f0-9]{32}\s*\)/g, ' ').replace(/(?::\/)?[a-f0-9]{32}/g, ' ')
			.replace(/^[-*|\s]+|[|\s]+$/g, '').replace(/\s*\|\s*/g, ' ').replace(/\s+/g, ' ').trim();
		if (!query) {
			problems.push(`line ${i + 1}: no query text next to the link`);
			return;
		}
		items.push({ line: i + 1, noteId: ids[0], query });
	});
	return { items, problems };
}

/** Distinct note ids in the order search ranks them (best chunk decides a note's place). */
export function rankedNotes(results: AiSearchResult[]): string[] {
	const out: string[] = [];
	for (const r of [...results].sort((a, b) => b.score - a.score)) if (!out.includes(r.noteId)) out.push(r.noteId);
	return out;
}

export interface CheckRow {
	line: number;
	noteId: string;
	query: string;
	/** 1-based rank of the target among distinct notes; null = not returned at all. */
	rank: number | null;
	returned: number;
	/** The target's best chunk score, when it was returned. */
	score: number | null;
	/** Alt texts the target note holds now (non-empty only). */
	altTexts: number;
	/** true: an indexed chunk of the note contains each current alt text; false: at least one is
	 * missing (index not caught up); null: the note has no alt text, nothing to check. */
	indexed: boolean | null;
	/** true: the target note has at least one chunk in Joplin's index; false: none yet, so no query
	 * can find it and the run doesn't count; null: this Joplin can't list chunks. Since v0.13.0. */
	inIndex?: boolean | null;
	error?: string;
}

const norm = (s: string) => s.toLowerCase().replace(/\s+/g, ' ').trim();

/** Joplin's index when the run started (null: this Joplin can't say). */
export type IndexInfo = Pick<AiIndexStatus, 'state' | 'modelId' | 'notesIndexed' | 'totalNotes'>;

export interface CheckRun {
	when: string;
	relevance: AiSearchRelevance;
	k: number;
	index: IndexInfo | null;
	rows: CheckRow[];
}

/**
 * Why a search check must not run now, or null when it may. From @joplin/lib 3.7.4
 * (services/plugins/api/types.ts, AiIndexState): "indexing" = "search works but results are
 * incomplete"; "preparing" = the embedding model is downloading or loading; "disabled" = AI or
 * the index is off in settings; "unavailable" = no vector search on this platform. A run taken in
 * any of these would rank targets against a partial index (or none), and a BEFORE run can't be
 * redone once the alt text is written, so the check refuses instead of saving it.
 * "ready" only means no indexing pass is running right now: during the first full scan Joplin
 * indexes 100 notes per pass every 30 seconds and reads "ready" between passes, which is why the
 * message also compares notesIndexed with totalNotes and each row records `inIndex`.
 */
export function notReadyReason(index: IndexInfo | null): string | null {
	if (!index) return null;
	switch (index.state) {
		case 'unavailable':
			return 'Joplin\'s semantic search is not available on this computer (index state "unavailable"), so the search check cannot run.';
		case 'disabled':
			return 'Joplin\'s AI index is turned off. In Tools > Options > AI, turn on "Enable AI features (Beta)" and "Index notes for AI search", wait for it to index your notes, then run the check again.';
		case 'preparing':
			return 'Joplin\'s AI index is still preparing (its embedding model is downloading or loading). Nothing was saved; run the check again in a few minutes.';
		case 'indexing':
			return `Joplin's AI index is indexing right now (${index.notesIndexed} of ${index.totalNotes} notes), and search results are incomplete until the pass finishes. Nothing was saved; run the check again in a minute.`;
		default:
			return null;
	}
}

async function indexInfo(api: JoplinApi): Promise<IndexInfo | null> {
	if (!api.ai?.getIndexStatus) return null;
	try {
		const s = await api.ai.getIndexStatus();
		return { state: s.state, modelId: s.modelId, notesIndexed: s.notesIndexed, totalNotes: s.totalNotes };
	} catch {
		return null;
	}
}

export async function runSearchCheck(api: JoplinApi, items: QueryItem[], relevance: AiSearchRelevance = 'normal', k = DEFAULT_K, now = () => new Date().toISOString()): Promise<CheckRun> {
	// Through Joplin's API proxy `api.ai.search` always looks present (see compat.ts): ask for
	// the version, and treat Joplin's "does not exist" error as the same answer.
	const problem = await aiSearchProblem(api);
	if (problem) throw new Error(problem);
	const index = await indexInfo(api);
	const notReady = notReadyReason(index);
	if (notReady) throw new Error(notReady);
	const rows: CheckRow[] = [];
	const indexedCache = new Map<string, NoteIndexState>();
	for (const item of items) {
		let state = indexedCache.get(item.noteId);
		if (!state) {
			try {
				state = await indexState(api, item.noteId);
			} catch (e) {
				throw isMissingApiError(e) ? new Error(noSearchMessage()) : e;
			}
			indexedCache.set(item.noteId, state);
		}
		try {
			const results = await api.ai!.search({ query: { text: item.query }, relevance });
			const notes = rankedNotes(results);
			const at = notes.indexOf(item.noteId);
			const best = results.filter(r => r.noteId === item.noteId).reduce<number | null>((m, r) => (m === null || r.score > m ? r.score : m), null);
			rows.push({ ...item, rank: at < 0 ? null : at + 1, returned: notes.length, score: best, altTexts: state.altTexts, indexed: state.indexed, inIndex: state.inIndex, ...(state.error ? { error: state.error } : {}) });
		} catch (e) {
			if (isMissingApiError(e)) throw new Error(noSearchMessage());
			rows.push({ ...item, rank: null, returned: 0, score: null, altTexts: state.altTexts, indexed: state.indexed, inIndex: state.inIndex, error: e instanceof Error ? e.message : String(e) });
		}
	}
	return { when: now(), relevance, k, index, rows };
}

interface NoteIndexState {
	altTexts: number;
	indexed: boolean | null;
	inIndex: boolean | null;
	error?: string;
}

/** What Joplin's index holds for one target note: whether it is in the index at all, and whether
 * every non-empty alt text it holds now appears in one of its indexed chunks. The chunks are read
 * directly with getEmbeddings where Joplin has it; otherwise (or if it fails) the alt text check
 * uses a note-scoped search, which can miss a long chunk scoring under the "loose" cut-off (0.74)
 * and so wrongly say "not re-indexed", and whether the note is in the index stays unknown. */
async function indexState(api: JoplinApi, noteId: string): Promise<NoteIndexState> {
	let body: string;
	let trashed = false;
	try {
		const note = await api.data.get(['notes', noteId], { fields: ['id', 'body', 'deleted_time'] });
		body = note?.body ?? '';
		trashed = isTrashed(note);
	} catch (e) {
		return { altTexts: 0, indexed: null, inIndex: null, error: isLockedNoteError(e) ? 'target note is locked' : 'target note not found' };
	}
	if (isLockedNote({ body })) return { altTexts: 0, indexed: null, inIndex: null, error: 'target note is locked' };
	if (trashed) return { altTexts: 0, indexed: null, inIndex: null, error: 'target note is in the trash' };
	const alts = [...new Set(findResourceImages(body).map(r => r.alt.trim()).filter(Boolean))];
	const chunks = await indexedChunks(api, noteId);
	const inIndex = chunks ? chunks.length > 0 : null;
	if (!alts.length) return { altTexts: 0, indexed: null, inIndex };
	if (chunks) {
		const texts = chunks.map(norm);
		return { altTexts: alts.length, indexed: alts.every(alt => texts.some(t => t.includes(norm(alt)))), inIndex };
	}
	for (const alt of alts) {
		const found = await api.ai!.search({ query: { text: alt }, scope: { type: 'note', noteId }, relevance: 'loose' });
		if (!found.some(c => norm(c.chunkText).includes(norm(alt)))) return { altTexts: alts.length, indexed: false, inIndex };
	}
	return { altTexts: alts.length, indexed: true, inIndex };
}

/** Every indexed chunk text of one note, or null if this Joplin can't list them. Also null if the
 * embedding model changes between pages: Joplin then wipes the index, and its docs say to discard
 * the partial result (types.ts, AiEmbeddingsPage.nextCursor). */
async function indexedChunks(api: JoplinApi, noteId: string): Promise<string[] | null> {
	if (!api.ai?.getEmbeddings) return null;
	const out: string[] = [];
	try {
		let cursor: string | undefined;
		let modelId: string | undefined;
		for (let page = 0; page < 1000; page++) {
			const res = await api.ai.getEmbeddings({ noteIds: [noteId], limit: 5000, ...(cursor ? { cursor } : {}) });
			if (modelId !== undefined && res.modelId !== modelId) return null;
			modelId = res.modelId;
			for (const c of res.chunks) if (c.noteId === noteId) out.push(c.chunkText);
			cursor = res.nextCursor;
			if (!cursor) return out;
		}
		return out;
	} catch {
		return null;
	}
}

/** Distinct target notes with no chunk in Joplin's index (inIndex false). */
export function notesMissingFromIndex(rows: Pick<CheckRow, 'noteId' | 'inIndex'>[]): number {
	return new Set(rows.filter(r => r.inIndex === false).map(r => r.noteId)).size;
}

export function hitsAtK(rows: CheckRow[], k: number): number {
	return rows.filter(r => r.rank !== null && r.rank <= k).length;
}

/** The message the command shows after a run. */
export function runMessage(run: CheckRun, path: string, problems: string[]): string {
	const { rows, k } = run;
	const missing = notesMissingFromIndex(rows);
	const stale = rows.filter(r => r.indexed === false && r.inIndex !== false).length;
	const errors = rows.filter(r => r.error).length;
	const parts = [`Search check: ${rows.length} quer${rows.length === 1 ? 'y' : 'ies'}, relevance "${run.relevance}". ` +
		`Target note in the top ${k}: ${hitsAtK(rows, k)} of ${rows.length}; not returned at all: ${rows.filter(r => r.rank === null).length}.`];
	if (run.index) {
		const { state, notesIndexed, totalNotes, modelId } = run.index;
		parts.push(`Joplin's index: ${state}, ${notesIndexed} of ${totalNotes} notes, model ${modelId ?? 'none'}.`);
		if (notesIndexed < totalNotes) {
			parts.push(`Not every note is in Joplin's index yet. Empty notes are never indexed, but if this count still rises between runs, Joplin's first full scan is still going (100 notes every 30 seconds): wait until it stops rising, so every note competes in the ranking.`);
		}
		} else {
		parts.push(`Joplin's index status: unknown (this Joplin has no joplin.ai.getIndexStatus, which came in ${AI_INDEX_SINCE}), so the check could not make sure the index was ready. Use Joplin ${AI_INDEX_SINCE} or later for runs that count.`);
	}
	if (missing) parts.push(`THIS RUN DOES NOT COUNT: ${missing} target note(s) are not in Joplin's index at all yet, so no query can find them. Wait for the indexer and run the check again.`);
	if (stale) parts.push(`${stale} target note(s) are not re-indexed with their current alt text yet: wait for Joplin's indexer and run the check again before comparing.`);
	if (errors) parts.push(`${errors} quer${errors === 1 ? 'y' : 'ies'} had an error (see the file).`);
	if (problems.length) parts.push(`Lines skipped: ${problems.join('; ')}.`);
	parts.push(`Saved: ${path}`);
	return parts.join('\n');
}

export function toJsonl(run: CheckRun): string {
	return JSON.stringify({ meta: { when: run.when, relevance: run.relevance, k: run.k, index: run.index } }) + '\n' + run.rows.map(r => JSON.stringify(r)).join('\n') + '\n';
}

/** The command: queries from the open note, results to the plugin's data folder. */
export async function runSearchCheckCommand(api: JoplinApi, now = () => new Date().toISOString()): Promise<{ message: string; path?: string; run?: CheckRun }> {
	const note = await api.workspace.selectedNote();
	if (!note) return { message: 'Open the note that lists the search-check queries first.' };
	const { items, problems } = parseQueries(note.body);
	if (!items.length) return { message: `No queries found in "${note.title}". One per line: a link to the target note, then the query.${problems.length ? ` (${problems.join('; ')})` : ''}` };
	let run: CheckRun;
	try {
		run = await runSearchCheck(api, items, 'normal', DEFAULT_K, now);
	} catch (e) {
		return { message: `AI Alt Text: ${e instanceof Error ? e.message : String(e)}` };
	}
	const path = `${await api.plugins.dataDir()}/search-check/search-check-${run.when.replace(/[:.]/g, '-')}.jsonl`;
	await api.require('fs-extra').outputFile(path, toJsonl(run));
	return { message: runMessage(run, path, problems), path, run };
}

function noSearchMessage(): string {
	return `This Joplin has no semantic search for plugins (needs Joplin ${AI_SEARCH_SINCE} or later on desktop, with AI features and the embeddings indexer turned on). Nothing was saved.`;
}
