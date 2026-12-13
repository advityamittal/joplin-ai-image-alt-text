// npm run search-compare -- before.jsonl after.jsonl
//
// Compares two runs of the in-Joplin search check (src/searchCheck.ts): for each query present
// in both (same target note and query text), did the target note move up, down or stay? Prints
// the top-k counts before and after, and refuses to call the comparison final while any target
// note in the "after" run was not yet re-indexed with its alt text, while any target note in
// either run was not in Joplin's index at all (rows' inIndex, since v0.13.0), or while either run
// was taken with Joplin's index not "ready" (meta.index.state; v0.13.0 refuses such runs, this
// guards older files). Runs made with different relevance, k or embedding model
// (meta.index.modelId, recorded since v0.12.0) are not comparable.

import { readFileSync } from 'node:fs';
import type { CheckRow, IndexInfo } from '../searchCheck.ts';

export interface RunFile {
	meta: { when: string; relevance: string; k: number; index?: IndexInfo | null };
	rows: CheckRow[];
}

/** The embedding model a run used, or null if the file doesn't say (older runs, older Joplin). */
const modelOf = (r: RunFile) => r.meta.index?.modelId ?? null;

export function parseRunFile(text: string): RunFile {
	const lines = text.split('\n').filter(l => l.trim());
	const head = JSON.parse(lines[0] ?? '{}');
	if (!head.meta) throw new Error('not a search-check file (first line has no "meta")');
	return { meta: head.meta, rows: lines.slice(1).map(l => JSON.parse(l)) };
}

const keyOf = (r: CheckRow) => `${r.noteId}\u0000${r.query}`;
/** Not returned counts as worse than any rank. */
const rankValue = (r: CheckRow) => (r.rank === null ? Number.POSITIVE_INFINITY : r.rank);

export interface Comparison {
	both: number;
	onlyBefore: number;
	onlyAfter: number;
	k: number;
	hitsBefore: number;
	hitsAfter: number;
	/** Targets returned at any rank (pairing item 7, decided 2026-12-10: report "returned at all"
	 * beside the top-k, since with "normal" many "before" targets are under the 0.83 cut). */
	returnedBefore: number;
	returnedAfter: number;
	better: number;
	worse: number;
	same: number;
	staleAfter: number;
	/** Rows (queries in both runs) whose target note had no chunk in Joplin's index. */
	missingBefore: number;
	missingAfter: number;
	/** The index state of a run taken while Joplin's index was not "ready", else null. */
	notReadyBefore: string | null;
	notReadyAfter: string | null;
	errors: number;
	settingsDiffer: boolean;
	modelDiffers: boolean;
}

export function compareRuns(before: RunFile, after: RunFile): Comparison {
	const a = new Map(after.rows.map(r => [keyOf(r), r]));
	const b = new Map(before.rows.map(r => [keyOf(r), r]));
	const k = before.meta.k;
	const notReady = (r: RunFile) => (r.meta.index && r.meta.index.state !== 'ready' ? r.meta.index.state : null);
	const c: Comparison = { both: 0, onlyBefore: 0, onlyAfter: 0, k, hitsBefore: 0, hitsAfter: 0, returnedBefore: 0, returnedAfter: 0, better: 0, worse: 0, same: 0, staleAfter: 0,
		missingBefore: 0, missingAfter: 0, notReadyBefore: notReady(before), notReadyAfter: notReady(after), errors: 0,
		settingsDiffer: before.meta.relevance !== after.meta.relevance || before.meta.k !== after.meta.k,
		modelDiffers: modelOf(before) !== null && modelOf(after) !== null && modelOf(before) !== modelOf(after) };
	for (const [key, rb] of b) {
		const ra = a.get(key);
		if (!ra) { c.onlyBefore++; continue; }
		c.both++;
		if (rb.error || ra.error) c.errors++;
		if (ra.indexed === false && ra.inIndex !== false) c.staleAfter++;
		if (rb.inIndex === false) c.missingBefore++;
		if (ra.inIndex === false) c.missingAfter++;
		if (rb.rank !== null) c.returnedBefore++;
		if (ra.rank !== null) c.returnedAfter++;
		if (rb.rank !== null && rb.rank <= k) c.hitsBefore++;
		if (ra.rank !== null && ra.rank <= k) c.hitsAfter++;
		const d = rankValue(ra) - rankValue(rb);
		if (d < 0 || (rankValue(rb) === Infinity && rankValue(ra) !== Infinity)) c.better++;
		else if (d > 0 || (rankValue(ra) === Infinity && rankValue(rb) !== Infinity)) c.worse++;
		else c.same++;
	}
	for (const key of a.keys()) if (!b.has(key)) c.onlyAfter++;
	return c;
}

export function formatComparison(before: RunFile, after: RunFile, c: Comparison): string {
	const lines = [
		`joplin-ai-alt-text search check: before ${before.meta.when} vs after ${after.meta.when}  (relevance ${before.meta.relevance}, top ${c.k})`,
		`embedding model: before ${modelOf(before) ?? 'not recorded'}, after ${modelOf(after) ?? 'not recorded'}`,
		`queries in both runs: ${c.both}  (only in before: ${c.onlyBefore}, only in after: ${c.onlyAfter})`,
		`target note returned at all (any rank): before ${c.returnedBefore}/${c.both}, after ${c.returnedAfter}/${c.both}`,
		`target note in the top ${c.k}: before ${c.hitsBefore}/${c.both}, after ${c.hitsAfter}/${c.both}`,
		`rank moved up: ${c.better}  down: ${c.worse}  unchanged: ${c.same}  (not returned counts as below every rank)`,
	];
	if (c.errors) lines.push(`queries with an error in either run: ${c.errors}`);
	if (c.settingsDiffer) lines.push('NOT COMPARABLE: the two runs used different relevance or k.');
	if (c.modelDiffers) lines.push('NOT COMPARABLE: the two runs used different embedding models.');
	const coverage = (r: RunFile) => (r.meta.index ? `${r.meta.index.notesIndexed} of ${r.meta.index.totalNotes}` : 'not recorded');
	if (before.meta.index || after.meta.index) lines.splice(2, 0, `notes in Joplin's index: before ${coverage(before)}, after ${coverage(after)}`);
	if (c.notReadyBefore) lines.push(`NOT FINAL: the "before" run was taken while Joplin's index was "${c.notReadyBefore}", so its results were incomplete.`);
	if (c.notReadyAfter) lines.push(`NOT FINAL: the "after" run was taken while Joplin's index was "${c.notReadyAfter}"; run the check again when it is ready.`);
	if (c.missingBefore) lines.push(`NOT FINAL: in the "before" run, the target note of ${c.missingBefore} quer${c.missingBefore === 1 ? 'y' : 'ies'} was not in Joplin's index at all, so it could not be found whatever its text.`);
	if (c.missingAfter) lines.push(`NOT FINAL: in the "after" run, the target note of ${c.missingAfter} quer${c.missingAfter === 1 ? 'y' : 'ies'} was not in Joplin's index at all; wait for the indexer and run the check again.`);
	if (c.staleAfter) lines.push(`NOT FINAL: ${c.staleAfter} target note(s) were not re-indexed with their alt text in the "after" run; wait for the indexer and run the check again.`);
	return lines.join('\n');
}

export function main(argv: string[], log: (line: string) => void, read = (p: string) => readFileSync(p, 'utf8')): number {
	if (argv.length !== 2) {
		log('usage: npm run search-compare -- before.jsonl after.jsonl');
		return 2;
	}
	let before: RunFile, after: RunFile;
	try {
		before = parseRunFile(read(argv[0]));
		after = parseRunFile(read(argv[1]));
	} catch (e) {
		log(`cannot read the runs: ${e instanceof Error ? e.message : String(e)}`);
		return 2;
	}
	const c = compareRuns(before, after);
	log(formatComparison(before, after, c));
	return notFinal(c) || c.settingsDiffer || c.modelDiffers ? 1 : 0;
}

/** True while the comparison can't be the result: an index that wasn't ready or hadn't caught up. */
export function notFinal(c: Comparison): boolean {
	return c.staleAfter > 0 || c.missingBefore > 0 || c.missingAfter > 0 || c.notReadyBefore !== null || c.notReadyAfter !== null;
}

if (import.meta.url === `file://${process.argv[1]}`) {
	process.exitCode = main(process.argv.slice(2), line => console.log(line));
}
