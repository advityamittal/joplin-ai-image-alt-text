// Scores the filled blind rating sheet (milestone 5, description quality).
//
// // (Design decision, 2026-12-10.
// The rubric and the aggregation are pairing item 6 (ii); reasons in builds/joplin-ai-image-alt-text/
// design-notes.md.)
//
// npm run ratings -- --out ./eval-out --set ./eval-set [--models ./models.json]
//
// Reads <out>/rating-sheet.csv (filled in by the rater, blind), <out>/rating-key.csv (which model wrote
// each row; opened only here) and <set>/set.jsonl (how many images the set has). Refuses a sheet
// that is not completely and validly rated, listing every problem at once, so a half-filled sheet
// can never become a number. Nothing is written; the printed block is the result to paste back.
//
// Rubric (pre-registered in eval.md): accurate 0-2, useful in context 0-2, concise 0-2, keep as is y/n.
// Per model:
//   coverage    = images with a usable proposal (the model returned alt text) / images in the set
//   means       = mean of each 0-2 criterion over that model's rated rows
//   keep as is  = rows marked y / that model's rated rows, with a 95% Wilson interval (small sets
//                 give wide intervals; the interval says so instead of a bare percentage)
//   kept, whole set = rows marked y / images in the set (what a user would get without editing)

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { loadModels } from './run.ts';

export const SCORES = ['accurate_0_2', 'useful_in_context_0_2', 'concise_0_2'] as const;
export const KEEP = 'keep_as_is_y_n';

/** RFC 4180 CSV: quoted fields with "" escapes, commas and newlines inside quotes, CRLF or LF,
 * an optional byte-order mark (spreadsheet apps add one). */
export function parseCsv(text: string): string[][] {
	const s = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
	const rows: string[][] = [];
	let row: string[] = [];
	let field = '';
	let quoted = false;
	for (let i = 0; i < s.length; i++) {
		const c = s[i];
		if (quoted) {
			if (c === '"' && s[i + 1] === '"') { field += '"'; i++; }
			else if (c === '"') quoted = false;
			else field += c;
		} else if (c === '"') quoted = true;
		else if (c === ',') { row.push(field); field = ''; }
		else if (c === '\n' || c === '\r') {
			if (c === '\r' && s[i + 1] === '\n') i++;
			row.push(field); rows.push(row); row = []; field = '';
		} else field += c;
	}
	if (field || row.length) { row.push(field); rows.push(row); }
	return rows.filter(r => r.some(f => f.trim()));
}

export interface ModelScore {
	model: string;
	rated: number;          // rows rated for this model (= images it gave alt text for)
	setSize: number;
	means: Record<(typeof SCORES)[number], number>;
	keep: number;           // rows marked y
	keepLow: number;        // 95% Wilson interval for keep / rated
	keepHigh: number;
}

/** 95% Wilson score interval for k successes in n trials. */
export function wilson(k: number, n: number, z = 1.959964): [number, number] {
	if (n === 0) return [0, 0];
	const p = k / n;
	const d = 1 + (z * z) / n;
	const centre = (p + (z * z) / (2 * n)) / d;
	const half = (z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / d;
	return [Math.max(0, centre - half), Math.min(1, centre + half)];
}

/** One 0-2 score, or null if the cell is not exactly 0, 1 or 2. */
function score(cell: string): number | null {
	const t = cell.trim();
	return /^[012]$/.test(t) ? Number(t) : null;
}

function keepCell(cell: string): boolean | null {
	const t = cell.trim().toLowerCase();
	return t === 'y' ? true : t === 'n' ? false : null;
}

/**
 * Unblinds and scores. `setIds` = every image id in set.jsonl; `models` = labels to report even if
 * they produced no rows (from models.json; coverage 0). Returns every problem found, or the scores.
 */
export function scoreRatings(sheetText: string, keyText: string, setIds: string[], models: string[] = []):
	{ problems: string[]; scores?: ModelScore[]; rows?: number } {
	const problems: string[] = [];
	const sheet = parseCsv(sheetText);
	const key = parseCsv(keyText);
	if (!sheet.length) return { problems: ['rating-sheet.csv is empty'] };
	if (!key.length) return { problems: ['rating-key.csv is empty'] };
	const head = sheet[0].map(h => h.trim());
	if (head.length === 1 && head[0].includes(';')) {
		return { problems: ['rating-sheet.csv uses ";" between columns; save it again as CSV with commas (UTF-8)'] };
	}
	const col = (name: string) => head.indexOf(name);
	const missing = ['row', ...SCORES, KEEP].filter(n => col(n) < 0);
	if (missing.length) return { problems: [`rating-sheet.csv has no column ${missing.join(', ')} (was the header row changed?)`] };
	const kh = key[0].map(h => h.trim());
	if (kh.join(',') !== 'row,id,model') return { problems: ['rating-key.csv must start with the header row,id,model'] };

	const keyRows = new Map<string, { id: string; model: string }>();
	for (const r of key.slice(1)) keyRows.set(r[0].trim(), { id: (r[1] ?? '').trim(), model: (r[2] ?? '').trim() });
	const inSet = new Set(setIds);
	for (const [row, { id }] of keyRows) if (!inSet.has(id)) problems.push(`key ${row}: image ${id} is not in set.jsonl (wrong --set?)`);

	type Rated = { model: string; scores: number[]; keep: boolean };
	const rated: Rated[] = [];
	const seen = new Set<string>();
	const unrated: string[] = [];
	for (const r of sheet.slice(1)) {
		const row = (r[col('row')] ?? '').trim();
		if (seen.has(row)) { problems.push(`row ${row} appears twice in the sheet`); continue; }
		seen.add(row);
		const k = keyRows.get(row);
		if (!k) { problems.push(`row ${row} is not in rating-key.csv (rows added, or a sheet from another run?)`); continue; }
		const scores = SCORES.map(n => score(r[col(n)] ?? ''));
		const keep = keepCell(r[col(KEEP)] ?? '');
		const bad = [...SCORES.filter((_, i) => scores[i] === null).map(n => `${n.replace(/_0_2$/, '')} (0, 1 or 2)`),
			...(keep === null ? ['keep_as_is (y or n)'] : [])];
		if (bad.length) { unrated.push(`${row}: ${bad.join(', ')}`); continue; }
		rated.push({ model: k.model, scores: scores as number[], keep: keep as boolean });
	}
	for (const row of keyRows.keys()) if (!seen.has(row)) problems.push(`row ${row} is missing from the sheet (deleted?)`);
	if (unrated.length) {
		problems.push(`${unrated.length} of ${keyRows.size} rows are not fully rated:`, ...unrated.map(u => `  ${u}`));
	}
	if (problems.length) return { problems };

	const labels = [...new Set([...models, ...[...keyRows.values()].map(k => k.model)])];
	const scores = labels.map(model => {
		const mine = rated.filter(r => r.model === model);
		const mean = (i: number) => mine.length ? mine.reduce((a, r) => a + r.scores[i], 0) / mine.length : NaN;
		const keep = mine.filter(r => r.keep).length;
		const [keepLow, keepHigh] = wilson(keep, mine.length);
		return {
			model, rated: mine.length, setSize: setIds.length, keep, keepLow, keepHigh,
			means: { accurate_0_2: mean(0), useful_in_context_0_2: mean(1), concise_0_2: mean(2) },
		};
	});
	return { problems: [], scores, rows: rated.length };
}

const pct = (x: number) => `${(100 * x).toFixed(1)}%`;
const two = (x: number) => (Number.isNaN(x) ? '-' : x.toFixed(2));

/** The block to paste back (what counts as the quality result). */
export function report(scores: ModelScore[], rows: number, when: string): string {
	const n = scores[0]?.setSize ?? 0;
	const lines = [
		`joplin-ai-alt-text ratings  ${when}`,
		`set: ${n} images  sheet: ${rows} rows, all rated  rater: one person, blind (models unblinded only here)`,
		'scores: 0-2 per criterion, mean over the rows rated for that model; keep = marked y without edits',
	];
	for (const s of scores) {
		lines.push(`${s.model}: coverage ${s.rated}/${n} (${n ? pct(s.rated / n) : '-'})  ` +
			`accurate ${two(s.means.accurate_0_2)}  useful ${two(s.means.useful_in_context_0_2)}  concise ${two(s.means.concise_0_2)}  ` +
			(s.rated ? `keep as is ${s.keep}/${s.rated} = ${pct(s.keep / s.rated)} [95% CI ${pct(s.keepLow)}-${pct(s.keepHigh)}]` : 'keep as is -') +
			`  kept, whole set ${s.keep}/${n}`);
	}
	lines.push('caveat: one rater, one set of his own notes; intervals are for keep-as-is only; no model is called better unless its interval clears the other');
	return lines.join('\n');
}

export interface Io {
	log(line: string): void;
	now?(): string;
}

export function main(argv: string[], io: Io): number {
	let values;
	try {
		({ values } = parseArgs({ args: argv, options: { out: { type: 'string', default: 'eval-out' }, set: { type: 'string' }, models: { type: 'string' } } }));
	} catch (e) {
		io.log(e instanceof Error ? e.message : String(e));
		return 2;
	}
	if (!values.set) {
		io.log('usage: npm run ratings -- --out ./eval-out --set ./eval-set [--models ./models.json]');
		return 2;
	}
	const files = { sheet: join(values.out!, 'rating-sheet.csv'), key: join(values.out!, 'rating-key.csv'), set: join(values.set, 'set.jsonl') };
	const absent = Object.values(files).filter(f => !existsSync(f));
	if (absent.length) {
		io.log(`not found: ${absent.join(', ')}`);
		return 2;
	}
	const setIds: string[] = [];
	for (const line of readFileSync(files.set, 'utf8').split('\n')) {
		if (!line.trim()) continue;
		try {
			const id = JSON.parse(line)?.id;
			if (typeof id === 'string') setIds.push(id);
		} catch { /* the eval run already refused a set with bad lines */ }
	}
	let labels: string[] = [];
	if (values.models) {
		const m = loadModels(readFileSync(values.models, 'utf8'));
		if (m.problems.length) {
			io.log(`fix these first:\n- ${m.problems.join('\n- ')}`);
			return 2;
		}
		labels = m.models.map(x => x.label);
	}
	const r = scoreRatings(readFileSync(files.sheet, 'utf8'), readFileSync(files.key, 'utf8'), [...new Set(setIds)], labels);
	if (r.problems.length) {
		io.log(`NOT SCORED - fix the sheet first (nothing is counted until every row is rated):\n- ${r.problems.join('\n- ')}`);
		return 1;
	}
	io.log(report(r.scores!, r.rows!, io.now ? io.now() : new Date().toISOString()));
	return 0;
}

if (import.meta.url === `file://${process.argv[1]}`) {
	process.exitCode = main(process.argv.slice(2), { log: line => console.log(line) });
}
