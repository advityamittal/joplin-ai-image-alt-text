// The in-Joplin search check against the fake Joplin's toy index (word-overlap scoring, not
// embeddings): checks parsing, ranking by distinct note, the re-index guard and the saved file.
// Plumbing only; real findability is measured with Joplin 3.7's semantic search on a test profile.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fakeJoplin } from './fakeJoplin.ts';
import { hitsAtK, notReadyReason, notesMissingFromIndex, parseQueries, rankedNotes, runSearchCheck, runSearchCheckCommand } from './searchCheck.ts';
import { compareRuns, formatComparison, main as compareMain, notFinal, parseRunFile } from './eval/searchCompare.ts';

const id = (c: string) => c.repeat(32);
const [LAKE, WORK, CAT, IMG] = [id('1'), id('2'), id('3'), id('a')];

test('parseQueries: note links or bare ids, query text kept, bad lines reported', () => {
	const body = [
		'# Search check queries',
		`[Lake trip](:/${LAKE}) misty lake at dawn`,
		`${WORK} | whiteboard with the Q3 roadmap`,
		'',
		`- [Cat](:/${CAT}) cat asleep on a keyboard`,
		'just words, no link',
		`[Lake](:/${LAKE})`,
		`[a](:/${LAKE}) [b](:/${WORK}) two links`,
	].join('\n');
	const { items, problems } = parseQueries(body);
	assert.deepEqual(items.map(i => [i.line, i.noteId, i.query]), [
		[2, LAKE, 'misty lake at dawn'], [3, WORK, 'whiteboard with the Q3 roadmap'], [5, CAT, 'cat asleep on a keyboard'],
	]);
	assert.deepEqual(problems, [
		'line 6: needs exactly one note link or note id (found 0)', 'line 7: no query text next to the link',
		'line 8: needs exactly one note link or note id (found 2)',
	]);
});

test('rankedNotes: distinct notes, best chunk decides the place', () => {
	const r = (noteId: string, score: number, chunkIndex = 0) => ({ noteId, chunkIndex, chunkText: '', score });
	assert.deepEqual(rankedNotes([r(WORK, 0.5), r(LAKE, 0.9), r(WORK, 0.95, 1), r(CAT, 0.2)]), [WORK, LAKE, CAT]);
	assert.deepEqual(rankedNotes([]), []);
});

function profile(lakeBody: string, lakeChunk: string) {
	return fakeJoplin({
		notes: [
			{ id: LAKE, title: 'Lake trip', body: lakeBody },
			{ id: WORK, title: 'Planning', body: 'Q3 notes' },
		],
		searchIndex: [
			{ noteId: LAKE, chunkIndex: 0, chunkText: lakeChunk },
			{ noteId: WORK, chunkIndex: 0, chunkText: 'Planning. Q3 roadmap on the whiteboard, misty lake offsite in June, dawn start' },
		],
	});
}

test('before: target ranked below another note; after re-indexing with alt text: ranked first', async () => {
	const items = parseQueries(`[Lake](:/${LAKE}) misty lake at dawn`).items;
	const before = profile(`Day 1\n![](:/${IMG})`, 'Lake trip. Day 1');
	const b = await runSearchCheck(before.api, items, 'normal', 5, () => 'T0');
	assert.deepEqual(b.rows.map(r => [r.rank, r.returned, r.altTexts, r.indexed]), [[2, 2, 0, null]]);
	const after = profile(`Day 1\n![A misty lake at dawn below snowy peaks](:/${IMG})`, 'Lake trip. Day 1 A misty lake at dawn below snowy peaks');
	const a = await runSearchCheck(after.api, items, 'normal', 5, () => 'T1');
	assert.deepEqual(a.rows.map(r => [r.rank, r.altTexts, r.indexed]), [[1, 1, true]]);
	assert.equal(hitsAtK(a.rows, 1), 1);
	assert.deepEqual(after.state.searchCalls.at(-1), { query: { text: 'misty lake at dawn' }, relevance: 'normal' });
});

test('alt text saved but not yet re-indexed is flagged, and the compare refuses to call it final', async () => {
	const items = parseQueries(`[Lake](:/${LAKE}) misty lake at dawn`).items;
	const stale = profile(`![A misty lake at dawn](:/${IMG})`, 'Lake trip. Day 1');
	const run = await runSearchCheck(stale.api, items);
	assert.equal(run.rows[0].indexed, false);
	const before = await runSearchCheck(profile(`![](:/${IMG})`, 'Lake trip. Day 1').api, items, 'normal', 5, () => 'T0');
	const toFile = (r: typeof run) => ({ meta: { when: r.when, relevance: r.relevance, k: r.k }, rows: r.rows });
	const c = compareRuns(toFile(before), toFile(run));
	assert.equal(c.staleAfter, 1);
	assert.match(formatComparison(toFile(before), toFile(run), c), /NOT FINAL: 1 target note/);
});

test('the command: queries from the open note, a JSON-lines file in the data folder, a summary', async () => {
	const { api, state } = profile(`![A misty lake at dawn](:/${IMG})`, 'Lake trip. A misty lake at dawn');
	state.note = { id: 'q', title: 'Search check', body: `[Lake](:/${LAKE}) misty lake at dawn\n${WORK} whiteboard roadmap\nno link here` };
	const r = await runSearchCheckCommand(api, () => '2026-12-09T20:00:00.000Z');
	assert.equal(r.path, '/plugin-data/search-check/search-check-2026-12-09T20-00-00-000Z.jsonl');
	assert.match(r.message, /^Search check: 2 queries, relevance "normal"\. Target note in the top 5: 2 of 2; not returned at all: 0\./);
	assert.match(r.message, /Lines skipped: line 3: needs exactly one note link/);
	const file = parseRunFile(new TextDecoder().decode(state.files.get(r.path!)!));
	assert.equal(file.meta.k, 5);
	assert.deepEqual(file.rows.map(x => x.rank), [1, 1]);
	assert.equal(state.puts.length, 0); // nothing in any note changed
});

test('the command explains what is missing', async () => {
	const old = fakeJoplin({ note: { id: 'q', title: 'Q', body: `${LAKE} lake` } });
	assert.match((await runSearchCheckCommand(old.api)).message, /needs Joplin 3\.7\.3 or later/);
	assert.match((await runSearchCheckCommand(fakeJoplin({ searchIndex: [] }).api)).message, /Open the note/);
	const empty = fakeJoplin({ searchIndex: [], note: { id: 'q', title: 'Q', body: 'nothing' } });
	assert.match((await runSearchCheckCommand(empty.api)).message, /No queries found in "Q"/);
});

test('search-compare: counts moves, top-k before and after, refuses mismatched settings', () => {
	const row = (noteId: string, query: string, rank: number | null, indexed: boolean | null = null) => ({ line: 1, noteId, query, rank, returned: 3, score: null, altTexts: 0, indexed });
	const meta = (when: string, relevance = 'normal') => ({ when, relevance, k: 5 });
	const before = { meta: meta('T0'), rows: [row(LAKE, 'lake', 7), row(WORK, 'board', 2), row(CAT, 'cat', null), row(LAKE, 'gone', 1)] };
	const after = { meta: meta('T1'), rows: [row(LAKE, 'lake', 1, true), row(WORK, 'board', 3, true), row(CAT, 'cat', 4, true), row(WORK, 'new', 1, true)] };
	const c = compareRuns(before, after);
	assert.deepEqual([c.both, c.onlyBefore, c.onlyAfter, c.hitsBefore, c.hitsAfter, c.better, c.worse, c.same, c.staleAfter], [3, 1, 1, 1, 3, 2, 1, 0, 0]);
	const lines: string[] = [];
	const text = (o: object) => JSON.stringify({ meta: (o as any).meta }) + '\n' + (o as any).rows.map((r: object) => JSON.stringify(r)).join('\n') + '\n';
	const files: Record<string, string> = { b: text(before), a: text(after), x: text({ meta: meta('T2', 'loose'), rows: after.rows }) };
	assert.equal(compareMain(['b', 'a'], l => lines.push(l), p => files[p]), 0);
	assert.equal(c.returnedBefore, 2); // cat was not returned before
	assert.equal(c.returnedAfter, 3);
	assert.match(lines.join('\n'), /target note returned at all \(any rank\): before 2\/3, after 3\/3\ntarget note in the top 5: before 1\/3, after 3\/3\nrank moved up: 2  down: 1  unchanged: 0/);
	assert.equal(compareMain(['b', 'x'], () => {}, p => files[p]), 1);
	assert.equal(compareMain(['b'], () => {}, p => files[p]), 2);
	assert.equal(compareMain(['b', 'nope'], () => {}, p => { if (!files[p]) throw new Error('ENOENT'); return files[p]; }), 2);
});

// Added in v0.12.0: the re-index check reads the note's indexed chunks (joplin.ai.getEmbeddings)
// instead of searching for the alt text, and every run records Joplin's index state and model.

const longChunk = (alt: string) => `Lake trip. ${'Notes about the drive, the weather and lunch. '.repeat(30)}![${alt}]`;

test('re-index check: a chunk the note-scoped search would drop still counts as indexed', async () => {
	const items = parseQueries(`[Lake](:/${LAKE}) misty lake at dawn`).items;
	const alt = 'A misty lake at dawn';
	const make = (withEmbeddings: boolean) => {
		const p = fakeJoplin({
			notes: [{ id: LAKE, title: 'Lake trip', body: `![${alt}](:/${IMG})` }],
			searchIndex: [{ noteId: LAKE, chunkIndex: 0, chunkText: longChunk(alt) }],
			withEmbeddings,
		});
		// Stand-in for Joplin's score cut-off: a long chunk scores too low for a note-scoped
		// search on the short alt text, so that search returns nothing.
		const search = p.api.ai!.search;
		p.api.ai!.search = async o => (o.scope?.type === 'note' ? [] : search(o));
		return p;
	};
	const withChunks = make(true);
	const run = await runSearchCheck(withChunks.api, items);
	assert.equal(run.rows[0].indexed, true);
	assert.deepEqual(withChunks.state.embeddingCalls, [{ noteIds: [LAKE], limit: 5000 }]);
	// Without getEmbeddings the old method is used, and it shows the false "not re-indexed".
	const old = make(false);
	assert.equal((await runSearchCheck(old.api, items)).rows[0].indexed, false);
	assert.equal(old.state.embeddingCalls.length, 0);
});

test('re-index check: follows the cursor across pages, and a missing alt text is still stale', async () => {
	const items = parseQueries(`[Lake](:/${LAKE}) misty lake`).items;
	const chunks = (last: string) => [0, 1, 2].map(i => ({ noteId: LAKE, chunkIndex: i, chunkText: i === 2 ? last : `part ${i}` }));
	const body = `![A misty lake](:/${IMG}) ![Two kayaks](:/${id('b')})`;
	const paged = fakeJoplin({ notes: [{ id: LAKE, title: 'Lake', body }], searchIndex: chunks('![A misty lake] ![Two kayaks]'), embeddingsPageMax: 1 });
	assert.equal((await runSearchCheck(paged.api, items)).rows[0].indexed, true);
	assert.deepEqual(paged.state.embeddingCalls.map(c => (c as { cursor?: string }).cursor), [undefined, '1', '2']);
	const half = fakeJoplin({ notes: [{ id: LAKE, title: 'Lake', body }], searchIndex: chunks('![A misty lake]'), embeddingsPageMax: 1 });
	assert.equal((await runSearchCheck(half.api, items)).rows[0].indexed, false);
	// A note not indexed yet has no chunks: stale, not an error.
	const none = fakeJoplin({ notes: [{ id: LAKE, title: 'Lake', body }], searchIndex: [] });
	assert.deepEqual((await runSearchCheck(none.api, items)).rows.map(r => [r.indexed, r.error]), [[false, undefined]]);
});

test('each run records Joplin\'s index state and model, or null when this Joplin cannot say', async () => {
	const { api, state } = profile(`![A misty lake at dawn](:/${IMG})`, 'Lake trip. A misty lake at dawn');
	state.indexStatus = { ready: true, state: 'ready', modelId: 'multilingual-e5-small', notesIndexed: 2, totalNotes: 2 };
	state.note = { id: 'q', title: 'Search check', body: `[Lake](:/${LAKE}) misty lake at dawn` };
	const r = await runSearchCheckCommand(api, () => 'T');
	assert.deepEqual(r.run!.index, { state: 'ready', modelId: 'multilingual-e5-small', notesIndexed: 2, totalNotes: 2 });
	assert.match(r.message, /Joplin's index: ready, 2 of 2 notes, model multilingual-e5-small\./);
	assert.doesNotMatch(r.message, /Not every note|DOES NOT COUNT/);
	assert.deepEqual(parseRunFile(new TextDecoder().decode(state.files.get(r.path!)!)).meta.index, r.run!.index);
	const old = fakeJoplin({ notes: [{ id: LAKE, title: 'Lake', body: '' }], searchIndex: [], indexStatus: null });
	assert.equal((await runSearchCheck(old.api, [])).index, null);
	const broken = fakeJoplin({ notes: [], searchIndex: [] });
	broken.api.ai!.getIndexStatus = async () => { throw new Error('AI features are disabled'); };
	assert.equal((await runSearchCheck(broken.api, [])).index, null);
});

test('search-compare: runs with different embedding models are not comparable; old files still compare', () => {
	const row = { line: 1, noteId: LAKE, query: 'lake', rank: 3, returned: 3, score: null, altTexts: 1, indexed: true };
	const meta = (when: string, modelId?: string | null) => ({ when, relevance: 'normal', k: 5, ...(modelId === undefined ? {} : { index: modelId === null ? null : { state: 'ready' as const, modelId, notesIndexed: 3, totalNotes: 3 } }) });
	const file = (m: object) => JSON.stringify({ meta: m }) + '\n' + JSON.stringify(row) + '\n';
	const files: Record<string, string> = {
		e5: file(meta('T0', 'multilingual-e5-small')), e5b: file(meta('T1', 'multilingual-e5-small')),
		other: file(meta('T2', 'bge-small')), old: file(meta('T3')), nul: file(meta('T4', null)),
	};
	const out: string[] = [];
	assert.equal(compareMain(['e5', 'e5b'], l => out.push(l), p => files[p]), 0);
	assert.match(out.join('\n'), /embedding model: before multilingual-e5-small, after multilingual-e5-small/);
	out.length = 0;
	assert.equal(compareMain(['e5', 'other'], l => out.push(l), p => files[p]), 1);
	assert.match(out.join('\n'), /NOT COMPARABLE: the two runs used different embedding models\./);
	out.length = 0;
	assert.equal(compareMain(['old', 'e5'], l => out.push(l), p => files[p]), 0);
	assert.match(out.join('\n'), /embedding model: before not recorded, after multilingual-e5-small/);
	assert.equal(compareRuns(parseRunFile(files.nul), parseRunFile(files.other)).modelDiffers, false);
});

// Added in v0.13.0: the check refuses to run while Joplin's index is not ready (@joplin/lib 3.7.4:
// "indexing" = "search works but results are incomplete"), and flags target notes with no chunk
// in the index at all.

test('the command refuses, and saves nothing, while Joplin\'s index is not ready', async () => {
	const cases: [string, RegExp][] = [
		['indexing', /indexing right now \(1 of 2 notes\).*Nothing was saved/],
		['preparing', /still preparing .*downloading or loading/],
		['disabled', /turned off\. In Tools > Options > AI, turn on "Enable AI features \(Beta\)" and "Index notes for AI search"/],
		['unavailable', /not available on this computer/],
	];
	for (const [st, message] of cases) {
		const { api, state } = profile(`![](:/${IMG})`, 'Lake trip. Day 1');
		state.indexStatus = { ready: false, state: st as 'indexing', modelId: 'multilingual-e5-small', notesIndexed: 1, totalNotes: 2 };
		state.note = { id: 'q', title: 'Search check', body: `[Lake](:/${LAKE}) misty lake at dawn` };
		const r = await runSearchCheckCommand(api, () => 'T');
		assert.match(r.message, /^AI Alt Text: /, st);
		assert.match(r.message, message, st);
		assert.equal(r.path, undefined, st);
		assert.equal(state.files.size, 0, st);
		assert.equal(state.searchCalls.length, 0, st);
	}
	assert.equal(notReadyReason(null), null); // a Joplin without getIndexStatus: the run goes ahead
	assert.equal(notReadyReason({ state: 'ready', modelId: 'm', notesIndexed: 0, totalNotes: 0 }), null);
});

test('a target note with no chunk in the index: flagged per row, and the run says it does not count', async () => {
	const { api, state } = fakeJoplin({
		notes: [{ id: LAKE, title: 'Lake trip', body: `![A misty lake](:/${IMG})` }, { id: WORK, title: 'Planning', body: 'Q3 notes' }],
		searchIndex: [{ noteId: WORK, chunkIndex: 0, chunkText: 'Planning. Q3 roadmap on the whiteboard' }],
	});
	state.note = { id: 'q', title: 'Search check', body: `[Lake](:/${LAKE}) misty lake\n[Planning](:/${WORK}) Q3 roadmap\n${LAKE} lake again` };
	const r = await runSearchCheckCommand(api, () => 'T');
	assert.deepEqual(r.run!.rows.map(x => [x.noteId, x.inIndex, x.indexed]), [[LAKE, false, false], [WORK, true, null], [LAKE, false, false]]);
	assert.equal(notesMissingFromIndex(r.run!.rows), 1);
	assert.match(r.message, /THIS RUN DOES NOT COUNT: 1 target note\(s\) are not in Joplin's index at all yet/);
	// not also reported as "not re-indexed": the note isn't in the index at all
	assert.doesNotMatch(r.message, /not re-indexed/);
	// the index holds 1 of 2 notes: the message says to wait for the first scan
	assert.match(r.message, /Joplin's index: ready, 1 of 2 notes[\s\S]*Not every note is in Joplin's index yet[\s\S]*100 notes every 30 seconds/);
});

test('if the embedding model changes between pages of chunks, the partial list is discarded', async () => {
	const items = parseQueries(`[Lake](:/${LAKE}) misty lake`).items;
	const { api } = fakeJoplin({
		notes: [{ id: LAKE, title: 'Lake', body: `![A misty lake](:/${IMG})` }],
		searchIndex: [0, 1].map(i => ({ noteId: LAKE, chunkIndex: i, chunkText: i ? 'Lake ![A misty lake]' : 'Lake' })),
		embeddingsPageMax: 1,
	});
	const page = api.ai!.getEmbeddings!;
	let n = 0;
	api.ai!.getEmbeddings = async o => ({ ...(await page(o)), modelId: ++n === 1 ? 'model-a' : 'model-b' });
	const [row] = (await runSearchCheck(api, items)).rows;
	// chunks unknown: whether the note is indexed is unknown, and the alt text check falls back to search
	assert.equal(row.inIndex, null);
	assert.equal(row.indexed, true);
});

test('search-compare: not final while a target was missing from the index or a run was taken mid-indexing', () => {
	const row = (inIndex: boolean | null | undefined, indexed: boolean | null = null) => ({ line: 1, noteId: LAKE, query: 'lake', rank: null, returned: 2, score: null, altTexts: 0, indexed, ...(inIndex === undefined ? {} : { inIndex }) });
	const idx = (state: string, notesIndexed = 3) => ({ state: state as 'ready', modelId: 'e5', notesIndexed, totalNotes: 3 });
	const file = (meta: object, r: object) => JSON.stringify({ meta: { relevance: 'normal', k: 5, ...meta } }) + '\n' + JSON.stringify(r) + '\n';
	const files: Record<string, string> = {
		missing: file({ when: 'T0', index: idx('ready', 2) }, row(false)),
		ok: file({ when: 'T1', index: idx('ready') }, row(true, true)),
		okBefore: file({ when: 'T0', index: idx('ready') }, row(true)),
		midIndex: file({ when: 'T2', index: idx('indexing') }, row(true, true)),
		missingAfter: file({ when: 'T3', index: idx('ready') }, row(false, false)),
		old: file({ when: 'T4' }, row(undefined)),
		oldAfter: file({ when: 'T5' }, row(undefined, true)),
	};
	const run = (b: string, a: string) => {
		const out: string[] = [];
		const code = compareMain([b, a], l => out.push(l), p => files[p]);
		return { code, text: out.join('\n') };
	};
	let r = run('missing', 'ok');
	assert.equal(r.code, 1);
	assert.match(r.text, /notes in Joplin's index: before 2 of 3, after 3 of 3/);
	assert.match(r.text, /NOT FINAL: in the "before" run, the target note of 1 query was not in Joplin's index at all/);
	r = run('okBefore', 'midIndex');
	assert.equal(r.code, 1);
	assert.match(r.text, /NOT FINAL: the "after" run was taken while Joplin's index was "indexing"/);
	r = run('okBefore', 'missingAfter');
	assert.equal(r.code, 1);
	assert.match(r.text, /in the "after" run, the target note of 1 query was not in Joplin's index at all/);
	assert.doesNotMatch(r.text, /not re-indexed/);
	r = run('okBefore', 'ok');
	assert.equal(r.code, 0);
	assert.doesNotMatch(r.text, /NOT FINAL/);
	// files from before v0.12/v0.13 (no index, no inIndex) still compare
	r = run('old', 'oldAfter');
	assert.equal(r.code, 0);
	assert.doesNotMatch(r.text, /notes in Joplin's index/);
	assert.equal(notFinal(compareRuns(parseRunFile(files.old), parseRunFile(files.oldAfter))), false);
});
