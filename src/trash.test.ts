// Notes deleted or moved to the trash while the plugin works (src/trash.ts): never described,
// never written, never fatal to a batch. The fake follows Joplin's data API: lists leave out
// trashed notes, one note by id is still read (and written) when trashed, and a note that is gone
// throws "Not Found".
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fakeJoplin, type FakeNote } from './fakeJoplin.ts';
import { isNoteGoneError, isTrashed, NOT_FOUND_MESSAGE } from './trash.ts';
import { runDescribeNote } from './command.ts';
import { runDescribeMany, scanNotes } from './batch.ts';
import { exportEvalSet } from './evalSet.ts';
import { NoteDeletedError, writeAltTexts } from './describe.ts';
import { findResourceImages } from './core/markdownImages.ts';
import { FORM, SAVE } from './preview.ts';
import type { Describer } from './describe.ts';

const id = (c: string) => c.repeat(32);
const [A, B, C] = ['a', 'b', 'c'].map(id);
const jpg = (rid: string) => ({ id: rid, title: `${rid.slice(0, 3)}.jpg`, mime: 'image/jpeg' });
const ready = { 'aiAltText.model': 'some-vision-model' };
const echo: Describer = async (_ctx, image) => `Photo ${image.resourceId.slice(0, 1)}`;
const save = { id: SAVE, formData: { [FORM]: { 'accept-0': 'on', 'alt-0': 'A lake' } } };
const DAY = 1_765_000_000_000;

const three = (): FakeNote[] => [
	{ id: 'n1', parent_id: 'f1', title: 'Lake', body: `![](:/${A})` },
	{ id: 'n2', parent_id: 'f1', title: 'Hills', body: `![](:/${B})` },
	{ id: 'n3', parent_id: 'f1', title: 'Coast', body: `![](:/${C})` },
];

function profile(extra: Record<string, unknown> = {}) {
	return fakeJoplin({
		settings: ready,
		notes: three(),
		folders: [{ id: 'f1', title: 'Trips' }],
		selectedFolder: { id: 'f1', title: 'Trips' },
		resources: { [A]: jpg(A), [B]: jpg(B), [C]: jpg(C) },
		...extra,
	});
}

test('isNoteGoneError matches only Joplin\'s exact "Not Found"; isTrashed reads deleted_time', () => {
	assert.equal(isNoteGoneError(new Error(NOT_FOUND_MESSAGE)), true);
	assert.equal(isNoteGoneError(new Error('Not Found ')), true);
	assert.equal(isNoteGoneError('Not Found'), true);
	// Lookalikes are real failures and must stay fatal: the vision client's 404 text, lower case,
	// a resource error, a locked-note refusal.
	for (const m of ['Not found', 'Not found at http://127.0.0.1:11434 (HTTP 404): check the endpoint URL and the model name.', 'Resource Not Found', 'The body of a locked note cannot be read through the API'])
		assert.equal(isNoteGoneError(new Error(m)), false, m);
	assert.equal(isNoteGoneError(undefined), false);
	assert.equal(isTrashed({ deleted_time: DAY }), true);
	assert.equal(isTrashed({ deleted_time: 0 }), false);
	assert.equal(isTrashed({}), false);
	assert.equal(isTrashed(null), false);
});

test('batch: a note deleted for good during the run is skipped and counted; the run goes on', async () => {
	const { api, state } = profile({ dialogResponses: [save, save] });
	// While n1's review is open, n2 is deleted for good (trash emptied, or by sync).
	let opened = 0;
	state.onDialogOpen = () => { if (opened++ === 0) state.notes.splice(1, 1); };
	const r = await runDescribeMany(api, undefined, { describer: echo });
	assert.equal(r.stoppedAt, undefined);
	assert.equal(r.deleted, 1);
	assert.equal(r.savedNotes, 2);
	assert.deepEqual(state.puts.map(p => p.path[1]), ['n1', 'n3']);
	assert.match(r.message, /1 note\(s\) deleted or moved to the trash during the run were left alone\. Done\.$/);
});

test('batch: a note moved to the trash during the run is never described or written', async () => {
	const { api, state } = profile({ dialogResponses: [save, save] });
	let described = 0;
	const counting: Describer = async (ctx, image) => { described++; return echo(ctx, image); };
	let opened = 0;
	state.onDialogOpen = () => { if (opened++ === 0) state.notes[1].deleted_time = DAY; };
	const r = await runDescribeMany(api, undefined, { describer: counting });
	assert.equal(r.deleted, 1);
	assert.equal(described, 2); // n1 and n3; n2's image never went to the model
	assert.deepEqual(state.puts.map(p => p.path[1]), ['n1', 'n3']);
	assert.equal(state.notes[1].body, `![](:/${B})`);
});

for (const how of ['trashed', 'deleted'] as const) {
	test(`batch: a note ${how} while its own review is open is not written, counted apart from conflicts`, async () => {
		const { api, state } = profile({ dialogResponses: [save, save, save] });
		let opened = 0;
		state.onDialogOpen = () => {
			if (opened++ !== 0) return;
			if (how === 'trashed') state.notes[0].deleted_time = DAY;
			else state.notes.splice(0, 1);
		};
		const r = await runDescribeMany(api, undefined, { describer: echo });
		assert.equal(r.deleted, 1);
		assert.equal(r.conflicts, 0);
		assert.equal(r.savedNotes, 2);
		assert.deepEqual(state.puts.map(p => p.path[1]), ['n2', 'n3']);
		assert.equal(r.stoppedAt, undefined);
	});
}

test('scan: a note trashed or deleted after the listing counts as deleted; other read errors stay "unreadable"', async () => {
	const { api, state } = profile();
	state.notes[0].deleted_time = DAY; // trashed after listNotes ran
	const get = api.data.get;
	api.data.get = async (path, query) => {
		if (path[1] === 'n3') throw new Error('SQLITE_BUSY: database is locked');
		return get(path, query);
	};
	const r = await scanNotes(api, [{ id: 'n1' }, { id: 'n2' }, { id: 'n3' }, { id: 'gone' }]);
	assert.deepEqual(r.work.map(w => w.note.id), ['n2']);
	assert.equal(r.deleted, 2);
	assert.equal(r.unreadable, 1);
});

test('batch: trashed notes are never listed, so never counted or described', async () => {
	const notes = three();
	notes[2].deleted_time = DAY;
	const { api, state } = profile({ notes, dialogResponses: [save, save] });
	const r = await runDescribeMany(api, undefined, { describer: echo });
	assert.equal(r.scanned, 2);
	assert.equal(r.deleted, 0);
	assert.deepEqual(state.puts.map(p => p.path[1]), ['n1', 'n2']);
	assert.doesNotMatch(r.message, /trash/);
});

test('any other error re-reading a note still stops the batch (it is not taken for a deletion)', async () => {
	const { api, state } = profile({ dialogResponses: [save, save] });
	const get = api.data.get;
	let reads = 0;
	api.data.get = async (path, query) => {
		if (path[0] === 'notes' && path[1] === 'n2' && ++reads === 2) throw new Error('Not found'); // not Joplin's text
		return get(path, query);
	};
	await assert.rejects(runDescribeMany(api, undefined, { describer: echo }), /^Error: Not found$/);
	assert.deepEqual(state.puts.map(p => p.path[1]), ['n1']);
});

test('the note command refuses a note opened from the trash and sends nothing', async () => {
	const { api, state } = profile({ note: { id: 'n9', title: 'Old trip', body: `![](:/${A})`, deleted_time: DAY } });
	let asked = 0;
	const r = await runDescribeNote(api, { describer: async () => { asked++; return 'x'; } });
	assert.equal(r.message, '"Old trip" is in the trash. AI Alt Text never changes notes in the trash (Joplin keeps them read-only); restore it first.');
	assert.equal(asked, 0);
	assert.equal(state.dialogs.created.length, 0);
	assert.equal(state.puts.length, 0);
});

for (const how of ['trashed', 'deleted'] as const) {
	test(`the note command: a note ${how} during the review is not written, and says so`, async () => {
		const { api, state } = profile({ note: { id: 'n9', title: 'Lake', body: `![](:/${A})` }, dialogResponse: save });
		state.onDialogOpen = () => {
			if (how === 'trashed') state.note!.deleted_time = DAY;
			else state.note = null;
		};
		const r = await runDescribeNote(api, { describer: echo });
		assert.equal(r.saved, 0);
		assert.equal(r.message, 'The note was deleted or moved to the trash while you were reviewing the alt text, so nothing was saved.');
		assert.equal(state.puts.length, 0);
	});
}

test('writeAltTexts: a note deleted between its re-read and the save throws NoteDeletedError', async () => {
	const body = `![](:/${A})`;
	const { api, state } = profile({ notes: [{ id: 'n1', title: 'Lake', body }] });
	const get = api.data.get;
	api.data.get = async (path, query) => {
		const r = await get(path, query);
		state.notes.length = 0; // gone right after the check read
		return r;
	};
	const [ref] = findResourceImages(body);
	await assert.rejects(writeAltTexts(api, 'n1', body, [{ ref, alt: 'A lake' }]), NoteDeletedError);
	assert.equal(state.puts.length, 0);
});

test('eval-set export skips a target note in the trash with its own reason', async () => {
	const { api } = profile({ notes: [{ id: id('1'), title: 'Old trip', body: `![](:/${A})`, deleted_time: DAY }] });
	const r = await exportEvalSet(api, `[Old trip](:/${id('1')}) a lake at dawn`, '/out/set', async () => {});
	assert.deepEqual(r.skipped, [{ noteId: id('1'), reason: 'target note is in the trash' }]);
	assert.equal(r.rows.length, 0);
});

test('search check marks a target note in the trash instead of reading its alt text', async () => {
	const { runSearchCheck, parseQueries } = await import('./searchCheck.ts');
	const OLD = id('1');
	const { api } = fakeJoplin({ notes: [{ id: OLD, title: 'Old trip', body: `![A lake](:/${A})`, deleted_time: DAY }], searchIndex: [] });
	const run = await runSearchCheck(api, parseQueries(`[Old trip](:/${OLD}) a lake at dawn`).items);
	assert.equal(run.rows[0].error, 'target note is in the trash');
	assert.equal(run.rows[0].altTexts, 0);
});
