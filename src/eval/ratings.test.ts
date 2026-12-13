// The rating-sheet scorer on hand-filled sheets: unblinding, aggregation, and refusal of anything
// not completely rated. Plumbing only; the ratings here are made up and measure nothing.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { blindSheet, csvCell, type EvalImage, type EvalProposal } from './run.ts';
import { main, parseCsv, report, scoreRatings, wilson } from './ratings.ts';

const images: EvalImage[] = ['a', 'b', 'c', 'd'].map(id => ({ id, file: `${id}.jpg`, noteTitle: `Note ${id}`, textAround: 'x, "quoted"\nnext line' }));
const proposals: EvalProposal[] = [
	...images.map(i => ({ id: i.id, model: 'good', alt: `A clear photo of ${i.id}, with a comma`, seconds: 1 })),
	...images.slice(0, 3).map(i => ({ id: i.id, model: 'weak', alt: `thing ${i.id}`, seconds: 1 })),
	{ id: 'd', model: 'weak', alt: '', error: 'timeout: no reply', seconds: 60 },
];
const setIds = images.map(i => i.id);

/** Fills the blind sheet the way a rater would: per row, via the key (the test can look; the rater can't). */
function filled(fill: (model: string, id: string) => string[] | null) {
	const { sheet, key } = blindSheet(images, proposals, 'seed');
	const keyRows = new Map(parseCsv(key).slice(1).map(r => [r[0], { id: r[1], model: r[2] }]));
	const rows = parseCsv(sheet);
	const out = [rows[0].map(csvCell).join(',')];
	for (const r of rows.slice(1)) {
		const k = keyRows.get(r[0])!;
		const marks = fill(k.model, k.id) ?? ['', '', '', '', ''];
		out.push([...r.slice(0, 5), ...marks].map(csvCell).join(','));
	}
	return { sheet: out.join('\r\n') + '\r\n', key };
}

const rateAll = (model: string, id: string) => (model === 'good' ? ['2', '2', id === 'a' ? '1' : '2', id === 'b' ? 'n' : 'Y', ''] : ['0', '1', '2', 'n', 'too vague']);

test('parseCsv handles quotes, commas and newlines inside quotes, CRLF and a byte-order mark', () => {
	assert.deepEqual(parseCsv('﻿a,b\r\n"x, ""y""","line1\nline2"\r\n\r\n'), [['a', 'b'], ['x, "y"', 'line1\nline2']]);
	assert.deepEqual(parseCsv('a,,c\n'), [['a', '', 'c']]);
	assert.deepEqual(parseCsv('a,b'), [['a', 'b']]);
});

test('wilson gives the textbook 95% interval', () => {
	const [lo, hi] = wilson(8, 10);
	assert.ok(Math.abs(lo - 0.4902) < 1e-3 && Math.abs(hi - 0.9433) < 1e-3);
	assert.deepEqual(wilson(0, 0), [0, 0]);
	assert.equal(wilson(0, 5)[0], 0);
	assert.equal(wilson(5, 5)[1], 1);
});

test('unblinds and aggregates per model: means, keep as is, coverage against the whole set', () => {
	const { sheet, key } = filled(rateAll);
	const r = scoreRatings(sheet, key, setIds);
	assert.deepEqual(r.problems, []);
	assert.equal(r.rows, 7);
	const good = r.scores!.find(s => s.model === 'good')!;
	const weak = r.scores!.find(s => s.model === 'weak')!;
	assert.equal(good.rated, 4);
	assert.deepEqual(good.means, { accurate_0_2: 2, useful_in_context_0_2: 2, concise_0_2: 1.75 });
	assert.equal(good.keep, 3);                      // "Y" counts as y; b was marked n
	assert.equal(weak.rated, 3);                     // its error on d is not a row: coverage 3/4
	assert.deepEqual(weak.means, { accurate_0_2: 0, useful_in_context_0_2: 1, concise_0_2: 2 });
	assert.equal(weak.keep, 0);
	const text = report(r.scores!, r.rows!, 'T');
	assert.match(text, /set: 4 images {2}sheet: 7 rows, all rated/);
	assert.match(text, /good: coverage 4\/4 \(100\.0%\) {2}accurate 2\.00 {2}useful 2\.00 {2}concise 1\.75 {2}keep as is 3\/4 = 75\.0% \[95% CI 30\.1%-95\.4%\] {2}kept, whole set 3\/4/);
	assert.match(text, /weak: coverage 3\/4 \(75\.0%\) .* keep as is 0\/3 = 0\.0% \[95% CI 0\.0%-56\.1%\]/);
	assert.match(text, /caveat: one rater/);
});

test('rows in any order and extra columns from a spreadsheet app still score the same', () => {
	const { sheet, key } = filled(rateAll);
	const rows = parseCsv(sheet);
	const shuffled = [[...rows[0], 'extra'], ...rows.slice(1).reverse().map(r => [...r, 'z'])];
	const r = scoreRatings(shuffled.map(r => r.map(csvCell).join(',')).join('\n'), key, setIds);
	assert.deepEqual(r.problems, []);
	assert.deepEqual(r.scores, scoreRatings(sheet, key, setIds).scores);
});

test('refuses a half-filled sheet and lists every unrated row at once', () => {
	let n = 0;
	const { sheet, key } = filled((model, id) => {
		n++;
		if (n === 1) return null;                         // untouched row
		if (n === 2) return ['3', '1', '1', 'y', ''];     // out of range
		if (n === 3) return ['1', '1', '1', 'maybe', '']; // keep must be y or n
		if (n === 4) return ['1.5', '1', '', 'y', ''];    // two problems in one row
		return rateAll(model, id);
	});
	const r = scoreRatings(sheet, key, setIds);
	assert.equal(r.scores, undefined);
	assert.equal(r.problems[0], '4 of 7 rows are not fully rated:');
	const body = r.problems.slice(1).join('\n');
	assert.match(body, /accurate \(0, 1 or 2\), useful_in_context \(0, 1 or 2\), concise \(0, 1 or 2\), keep_as_is \(y or n\)/);
	assert.match(body, /: accurate \(0, 1 or 2\)$/m);
	assert.match(body, /: keep_as_is \(y or n\)$/m);
	assert.match(body, /: accurate \(0, 1 or 2\), concise \(0, 1 or 2\)$/m);
});

test('refuses deleted, added or doubled rows, a key from another set, and a changed header', () => {
	const { sheet, key } = filled(rateAll);
	const lines = sheet.trimEnd().split('\r\n');
	assert.match(scoreRatings(lines.slice(0, -1).join('\n'), key, setIds).problems.join('\n'), /is missing from the sheet/);
	assert.match(scoreRatings([...lines, lines[1].replace(/^r\d+/, 'r999')].join('\n'), key, setIds).problems.join('\n'), /r999 is not in rating-key\.csv/);
	assert.match(scoreRatings([...lines, lines[1]].join('\n'), key, setIds).problems.join('\n'), /appears twice/);
	assert.match(scoreRatings(sheet, key, ['a', 'b']).problems.join('\n'), /image c is not in set\.jsonl/);
	assert.match(scoreRatings(sheet.replace('concise_0_2', 'concise'), key, setIds).problems[0], /no column concise_0_2/);
	assert.match(scoreRatings(sheet, 'row,model\n', setIds).problems[0], /row,id,model/);
	assert.match(scoreRatings('row;image;alt_text\n', key, setIds).problems[0], /";" between columns/);
});

test('a model from models.json with no alt text at all is reported with coverage 0', () => {
	const { sheet, key } = filled(rateAll);
	const r = scoreRatings(sheet, key, setIds, ['silent', 'good']);
	assert.deepEqual(r.scores!.map(s => s.model), ['silent', 'good', 'weak']);
	assert.match(report(r.scores!, r.rows!, 'T'), /silent: coverage 0\/4 \(0\.0%\) {2}accurate - {2}useful - {2}concise - {2}keep as is - {2}kept, whole set 0\/4/);
});

test('CLI: scores the files from an eval folder, refuses a half-filled sheet with exit 1, writes nothing', () => {
	const dir = mkdtempSync(join(tmpdir(), 'ratings-'));
	const set = join(dir, 'set');
	const out = join(dir, 'out');
	for (const d of [set, out]) mkdirSync(d, { recursive: true });
	writeFileSync(join(set, 'set.jsonl'), images.map(i => JSON.stringify({ id: i.id, file: i.file })).join('\n') + '\n');
	const models = join(dir, 'models.json');
	writeFileSync(models, JSON.stringify([{ label: 'good', model: 'm1' }, { label: 'weak', model: 'm2' }]));
	const full = filled(rateAll);
	writeFileSync(join(out, 'rating-sheet.csv'), full.sheet);
	writeFileSync(join(out, 'rating-key.csv'), full.key);
	const log: string[] = [];
	const io = { log: (l: string) => log.push(l), now: () => '2026-12-10T19:30' };
	assert.equal(main(['--out', out, '--set', set, '--models', models], io), 0);
	assert.match(log.join('\n'), /^joplin-ai-alt-text ratings {2}2026-12-10T19:30/);
	assert.match(log.join('\n'), /good: coverage 4\/4/);

	const half = filled((m, id) => (id === 'a' ? null : rateAll(m, id)));
	writeFileSync(join(out, 'rating-sheet.csv'), half.sheet);
	log.length = 0;
	assert.equal(main(['--out', out, '--set', set], io), 1);
	assert.match(log[0], /^NOT SCORED - fix the sheet first[\s\S]*2 of 7 rows are not fully rated/);

	log.length = 0;
	assert.equal(main(['--out', out], io), 2);
	assert.match(log[0], /usage: npm run ratings/);
	assert.equal(main(['--out', join(dir, 'nope'), '--set', set], io), 2);
	assert.match(log[1], /not found: .*rating-sheet\.csv/);
});
