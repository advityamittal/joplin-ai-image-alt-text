// Locked notes (Joplin's note lock): never described, never written, never fatal to a batch.
// The fake follows what Joplin's source does (src/locked.ts): '3.8' lists locked notes with a
// placeholder body, '3.7.16' leaves them out of lists and refuses to read their body; both refuse
// writes; workspace.selectedNote() returns the stored cipher body with is_locked = 1.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fakeJoplin, type FakeNote } from './fakeJoplin.ts';
import { isLockedNote, isLockedNoteError, LOCKED_BODY_PLACEHOLDER } from './locked.ts';
import { runDescribeNote } from './command.ts';
import { runDescribeMany, scanNotes } from './batch.ts';
import { exportEvalSet } from './evalSet.ts';
import { FORM, SAVE } from './preview.ts';
import type { Describer } from './describe.ts';

const id = (c: string) => c.repeat(32);
const [A, B] = ['a', 'b'].map(id);
const jpg = (rid: string) => ({ id: rid, title: `${rid.slice(0, 3)}.jpg`, mime: 'image/jpeg' });
const ready = { 'aiAltText.model': 'some-vision-model' };
const echo: Describer = async (_ctx, image) => `Photo ${image.resourceId.slice(0, 1)}`;
const save = { id: SAVE, formData: { [FORM]: { 'accept-0': 'on', 'alt-0': 'A lake' } } };
// What a locked note's stored body looks like: ciphertext, no image links.
const CIPHER = '{"iv":"0q3V5w==","ct":"hL0eX2b4yQ+/k9Zr8fQ=="}';

const notes = (): FakeNote[] => [
	{ id: 'n1', parent_id: 'f1', title: 'Diary', body: CIPHER, is_locked: 1 },
	{ id: 'n2', parent_id: 'f1', title: 'Lake', body: `![](:/${A})` },
];

function profile(extra: Record<string, unknown> = {}) {
	return fakeJoplin({
		settings: ready,
		notes: notes(),
		folders: [{ id: 'f1', title: 'Trips' }],
		selectedFolder: { id: 'f1', title: 'Trips' },
		resources: { [A]: jpg(A), [B]: jpg(B) },
		...extra,
	});
}

test('isLockedNote and isLockedNoteError recognise what Joplin returns and throws', () => {
	assert.equal(isLockedNote({ body: CIPHER, is_locked: 1 }), true);
	assert.equal(isLockedNote({ body: LOCKED_BODY_PLACEHOLDER }), true);
	assert.equal(isLockedNote({ body: `![](:/${A})`, is_locked: 0 }), false);
	assert.equal(isLockedNote({ body: 'The content of this note is locked, said the note' }), false);
	assert.equal(isLockedNote(null), false);
	for (const m of [
		'The body of a locked note cannot be read through the API',
		'The body of a locked note cannot be modified through the API',
		'The resources of a locked note cannot be listed through the API',
	]) assert.equal(isLockedNoteError(new Error(m)), true, m);
	assert.equal(isLockedNoteError(new Error('Not found')), false);
	assert.equal(isLockedNoteError('Forbidden'), false);
	assert.equal(isLockedNoteError(undefined), false);
});

test('the note command says a locked note is locked (not "no images") and sends nothing', async () => {
	// Even a stored body that happened to contain an image link is never described.
	const { api, state } = profile({ note: { id: 'n1', title: 'Diary', body: `![](:/${A})`, is_locked: 1 } });
	let asked = 0;
	const r = await runDescribeNote(api, { describer: async () => { asked++; return 'x'; } });
	assert.equal(r.message, '"Diary" is locked. AI Alt Text never reads or changes locked notes (Joplin keeps their content from plugins).');
	assert.equal(asked, 0);
	assert.equal(state.dialogs.created.length, 0);
	assert.equal(state.puts.length, 0);
});

test('the note command: a note locked during the review is not written, and says so', async () => {
	const { api, state } = profile({ note: { id: 'n2', title: 'Lake', body: `![](:/${A})` }, dialogResponse: save });
	state.onDialogOpen = () => { state.note!.is_locked = 1; };
	const r = await runDescribeNote(api, { describer: echo });
	assert.equal(r.saved, 0);
	assert.match(r.message, /^The note was locked while you were reviewing/);
	assert.equal(state.puts.length, 0);
});

for (const mode of ['3.8', '3.7.16'] as const) {
	test(`batch (${mode} API): locked notes are left alone, the others are described and saved`, async () => {
		const { api, state } = profile({ noteLockApi: mode, dialogResponses: [save] });
		const r = await runDescribeMany(api, undefined, { describer: echo });
		assert.equal(r.savedNotes, 1);
		assert.deepEqual(state.puts.map(p => p.path[1]), ['n2']);
		assert.equal(state.notes[0].body, CIPHER);
		// 3.8 lists the locked note (placeholder body) and the batch counts it; 3.7.16 never lists it.
		assert.equal(r.locked, mode === '3.8' ? 1 : 0);
		assert.equal(r.scanned, mode === '3.8' ? 2 : 1);
		if (mode === '3.8') assert.match(r.message, /1 locked note\(s\) left alone/);
		else assert.doesNotMatch(r.message, /locked/);
	});

	test(`batch (${mode} API): a note locked during the run is skipped, and the run goes on`, async () => {
		const both: FakeNote[] = [
			{ id: 'n2', parent_id: 'f1', title: 'Lake', body: `![](:/${A})` },
			{ id: 'n3', parent_id: 'f1', title: 'Hills', body: `![](:/${B})` },
		];
		const { api, state } = profile({ noteLockApi: mode, notes: both, dialogResponses: [save, save] });
		// Locked while the first note's review is open: n2 can't be written, n3 can't be re-read.
		let opened = 0;
		state.onDialogOpen = () => { if (opened++ === 0) for (const n of state.notes) n.is_locked = 1; };
		const r = await runDescribeMany(api, undefined, { describer: echo });
		assert.equal(r.locked, 2);
		assert.equal(r.savedNotes, 0);
		assert.equal(r.conflicts, 0);
		assert.equal(r.stoppedAt, undefined);
		assert.equal(state.puts.length, 0);
		assert.match(r.message, /2 locked note\(s\) left alone .* Done\.$/);
	});
}

test('scanNotes counts a locked note on 3.7.16 (body refused) as locked, not unreadable', async () => {
	const { api } = profile({ noteLockApi: '3.7.16' });
	const r = await scanNotes(api, [{ id: 'n1' }, { id: 'n2' }, { id: 'gone' }]);
	assert.deepEqual(r.work.map(w => w.note.id), ['n2']);
	assert.equal(r.locked, 1);
	assert.equal(r.deleted, 1); // 'gone': Joplin's "Not Found" (src/trash.ts), since v0.19.0
	assert.equal(r.unreadable, 0);
});

for (const mode of ['3.8', '3.7.16'] as const) {
	test(`eval-set export (${mode} API) skips a locked target note with its own reason`, async () => {
		const { api } = profile({ noteLockApi: mode, notes: [{ id: id('1'), title: 'Diary', body: CIPHER, is_locked: 1 }] });
		const r = await exportEvalSet(api, `[Diary](:/${id('1')}) a quiet morning`, '/out/set', async () => {});
		assert.deepEqual(r.skipped, [{ noteId: id('1'), reason: 'target note is locked' }]);
		assert.equal(r.rows.length, 0);
	});
}

for (const mode of ['3.8', '3.7.16'] as const) {
	test(`search check (${mode} API) marks a locked target note instead of reading its alt text`, async () => {
		const { runSearchCheck, parseQueries } = await import('./searchCheck.ts');
		const DIARY = id('1');
		const { api } = fakeJoplin({ noteLockApi: mode, notes: [{ id: DIARY, title: 'Diary', body: CIPHER, is_locked: 1 }], searchIndex: [] });
		const run = await runSearchCheck(api, parseQueries(`[Diary](:/${DIARY}) a quiet morning`).items);
		assert.equal(run.rows[0].error, 'target note is locked');
		assert.equal(run.rows[0].altTexts, 0);
	});
}
