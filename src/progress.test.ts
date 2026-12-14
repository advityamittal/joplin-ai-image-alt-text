// Progress toasts with the in-memory Joplin and a fake clock (no model).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fakeJoplin, type FakeNote } from './fakeJoplin.ts';
import { notify, scanReporter, SCAN_TOAST_EVERY, SCAN_TOAST_GAP_MS, SCAN_TOAST_MIN } from './progress.ts';
import { runDescribeMany, scanNotes } from './batch.ts';
import { runDescribeNote } from './command.ts';
import type { Describer } from './describe.ts';

const A = 'a'.repeat(32);
const ready = { 'aiAltText.model': 'some-vision-model' };
const echo: Describer = async () => 'A photo';

test('notify: one info toast; silent when this Joplin has no toasts or the toast fails', async () => {
	const { api, state } = fakeJoplin();
	await notify(api, 'hello');
	assert.deepEqual(state.toasts, [{ message: 'hello', type: 'info' }]);
	delete (api.views.dialogs as { showToast?: unknown }).showToast;
	await notify(api, 'old Joplin');
	api.views.dialogs.showToast = async () => { throw new Error('no window'); };
	await notify(api, 'broken');
	assert.equal(state.toasts.length, 1);
});

test('scanReporter: nothing for small scans; start, then every N notes but not too often', async () => {
	const small = fakeJoplin();
	const r0 = scanReporter(small.api, 'all notes', SCAN_TOAST_MIN - 1, () => 0);
	for (let i = 0; i < SCAN_TOAST_MIN - 1; i++) await r0(i);
	assert.equal(small.state.toasts.length, 0);

	const run = async (msPerNote: number) => {
		const { api, state } = fakeJoplin();
		let t = 0;
		const report = scanReporter(api, 'notebook "Trips"', 1000, () => t);
		for (let i = 0; i < 1000; i++) {
			t += msPerNote;
			await report(i);
		}
		return state.toasts.map(x => x.message.replace(/ notes in notebook "Trips".*$/, ''));
	};
	// Slow scan (1 s per note): every SCAN_TOAST_EVERY notes.
	assert.equal(SCAN_TOAST_EVERY, 250);
	assert.deepEqual(await run(1000), [
		'AI Alt Text: checking 1000', 'AI Alt Text: checked 250 of 1000', 'AI Alt Text: checked 500 of 1000', 'AI Alt Text: checked 750 of 1000',
	]);
	// Fast scan (10 ms per note): the time gap thins them out.
	assert.equal(SCAN_TOAST_GAP_MS, 5000);
	assert.deepEqual(await run(10), ['AI Alt Text: checking 1000', 'AI Alt Text: checked 500 of 1000']);
});

test('scanNotes reports 0, 1, 2, ... before each note', async () => {
	const notes: FakeNote[] = Array.from({ length: 4 }, (_, i) => ({ id: `n${i}`, title: `t${i}`, body: '' }));
	const { api } = fakeJoplin({ notes });
	const seen: number[] = [];
	await scanNotes(api, notes, done => { seen.push(done); });
	assert.deepEqual(seen, [0, 1, 2, 3]);
});

test('v0.23.1: a notebook batch shows the scan toast (before any dialog) and no toast while its dialog is open', async () => {
	const notes: FakeNote[] = Array.from({ length: SCAN_TOAST_MIN }, (_, i) => ({ id: `n${i}`, parent_id: 'f1', title: `t${i}`, body: i === 3 ? `![](:/${A})` : 'text' }));
	const { api, state } = fakeJoplin({
		settings: ready, notes, folders: [{ id: 'f1', title: 'Trips' }],
		resources: { [A]: { id: A, title: 'IMG_1.jpg', mime: 'image/jpeg' } },
	});
	const r = await runDescribeMany(api, 'f1', { describer: echo, now: () => 0 });
	assert.match(r.message, /Saved alt text for 0 image\(s\)/); // the fake dialog answers Cancel = Stop
	assert.deepEqual(state.toasts.map(x => x.message), [
		`AI Alt Text: checking ${SCAN_TOAST_MIN} notes in notebook "Trips" for images that need alt text...`,
	]);
	// Joplin opens plugin dialogs with showModal(): a toast sent now would sit under the dialog's backdrop.
	assert.deepEqual(state.toastsUnderDialog, []);
});

test('v0.23.1: the one-note command shows no toast: its dialog opens at once and says "Describing..." itself', async () => {
	const { api, state } = fakeJoplin({
		settings: ready,
		note: { id: 'n', title: 'Lake', body: `![](:/${A})` },
		resources: { [A]: { id: A, title: 'IMG_1.jpg', mime: 'image/jpeg' } },
	});
	await runDescribeNote(api, { describer: echo });
	assert.deepEqual(state.toasts, []);
	assert.match(state.dialogs.html[0], /Describing 1 image/);
});
