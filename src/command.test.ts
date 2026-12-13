import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fakeJoplin } from './fakeJoplin.ts';
import { CHECK_COMMAND, COMMAND, planNote, runDescribeNote } from './command.ts';
import { isSupportedImage, planResize, prepareImage } from './image.ts';
import { ALL_NOTES_COMMAND, NOTEBOOK_COMMAND } from './batch.ts';
import { SEARCH_CHECK_COMMAND } from './searchCheck.ts';
import { EXPORT_EVAL_SET_COMMAND } from './evalSet.ts';
import { FORM, SAVE } from './preview.ts';

const A = 'a'.repeat(32), B = 'b'.repeat(32), C = 'c'.repeat(32), D = 'd'.repeat(32);
const res = (id: string, title: string, mime = 'image/png') => ({ id, title, mime });
const ready = { 'aiAltText.model': 'some-vision-model' };

test('planResize keeps aspect ratio and leaves small images alone', () => {
	assert.deepEqual(planResize(4000, 3000, 1024), { width: 1024, height: 768 });
	assert.deepEqual(planResize(1000, 3000, 1024), { width: 341, height: 1024 });
	assert.equal(planResize(800, 600, 1024), null);
	assert.equal(planResize(0, 600, 1024), null);
});

test('isSupportedImage', () => {
	assert.equal(isSupportedImage('image/JPEG'), true);
	assert.equal(isSupportedImage('image/svg+xml'), false);
	assert.equal(isSupportedImage('application/pdf'), false);
});

test('planNote: candidates and skip reasons', () => {
	const body = `![](:/${A}) ![A dog on a beach](:/${B}) ![x.png](:/${C}) ![](:/${D})`;
	const plan = planNote(body, new Map([
		[A, res(A, 'IMG_1.png')], [B, res(B, 'dog.png')], [C, res(C, 'x.svg', 'image/svg+xml')], [D, null],
	]));
	assert.deepEqual(plan.candidates.map(c => c.resource.id), [A]);
	assert.deepEqual(plan.skipped.map(s => s.reason), ['has alt text', 'not a supported image', 'missing resource']);
});

test('prepareImage shrinks big images, frees handles, removes the temp file', async () => {
	const { api, state } = fakeJoplin({ imageSize: { [A]: { width: 4000, height: 2000 } } });
	const p = await prepareImage(api, res(A, 'big.png'), 1024);
	assert.deepEqual(state.resized, [{ width: 1024 }]);
	assert.equal(Buffer.from(p.base64Jpeg, 'base64').toString(), 'JPEG 1024x512');
	assert.deepEqual([p.width, p.height], [1024, 512]);
	assert.deepEqual(state.freed, ['h1', 'h2']);
	assert.equal(state.files.size, 0);
});

test('runDescribeNote stops on settings problems before reading the note', async () => {
	const { api } = fakeJoplin({ note: { id: 'n', title: 'T', body: `![](:/${A})` } });
	const r = await runDescribeNote(api);
	assert.match(r.message, /can't run yet/);
	assert.equal(r.note, undefined);
});

test('runDescribeNote prepares and describes each resource once and reports skips', async () => {
	const { api } = fakeJoplin({
		settings: ready,
		note: { id: 'n', title: 'Trip', body: `![](:/${A})\n![IMG_2.jpg](:/${A})\n![A lake](:/${B})` },
		resources: { [A]: res(A, 'IMG_2.jpg', 'image/jpeg'), [B]: res(B, 'lake.jpg', 'image/jpeg') },
		dialogResponse: { id: SAVE, formData: { [FORM]: { 'accept-0': 'on', 'alt-0': 'A lake', 'accept-1': 'on', 'alt-1': 'A lake' } } },
	});
	let calls = 0;
	const r = await runDescribeNote(api, { describer: async () => { calls++; return 'A lake'; } });
	assert.equal(r.plan!.candidates.length, 2);
	assert.equal(r.prepared!.length, 1);
	assert.equal(calls, 1);
	assert.match(r.message, /^Saved alt text for 2 image\(s\) in "Trip"\. Skipped: 1 has alt text\.$/);
});

test('runDescribeNote with nothing to do', async () => {
	const { api } = fakeJoplin({ settings: ready, note: { id: 'n', title: 'Plain', body: 'no images' } });
	assert.match((await runDescribeNote(api)).message, /No images in "Plain" need alt text \(no images found\)/);
});

test('the plugin registers its settings, command and menus, and the command reports back', async () => {
	const { api, state } = fakeJoplin({ settings: ready, note: { id: 'n', title: 'Plain', body: '' } });
	(globalThis as any).joplin = api;
	await import('./index.ts');
	await state.onStart!();
	assert.deepEqual(state.registered.sections, ['aiAltText']);
	assert.equal(state.registered.settings.length, 10); // v0.21.0: + preloadOnStart, keepLoadedMinutes
	assert.deepEqual(state.registered.menuItems.map(m => [m[1], m[2]]), [
		[COMMAND, 'tools'], [NOTEBOOK_COMMAND, 'tools'], [ALL_NOTES_COMMAND, 'tools'], [CHECK_COMMAND, 'tools'], [COMMAND, 'note'], [NOTEBOOK_COMMAND, 'folderContextMenu'],
	]);
	assert.deepEqual(Object.keys(state.registered.commands), [COMMAND, NOTEBOOK_COMMAND, ALL_NOTES_COMMAND, CHECK_COMMAND, SEARCH_CHECK_COMMAND, EXPORT_EVAL_SET_COMMAND]);
	await state.registered.commands[COMMAND]();
	assert.match(state.messages[0], /No images in "Plain"/);
});
