// Notebook / all-notes batch with a stand-in describer and the in-memory Joplin (no model).
import { OLLAMA_HOWTO } from './vision.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fakeJoplin, type FakeNote } from './fakeJoplin.ts';
import { listNotes, runDescribeMany, scanNotes } from './batch.ts';
import { FORM, SAVE, SKIP, STOP } from './preview.ts';
import { VisionError } from './vision.ts';
import type { Describer } from './describe.ts';

const id = (c: string) => c.repeat(32);
const [A, B, C, D] = ['a', 'b', 'c', 'd'].map(id);
const jpg = (rid: string) => ({ id: rid, title: `${rid.slice(0, 3)}.jpg`, mime: 'image/jpeg' });
const ready = { 'aiAltText.model': 'some-vision-model' };
const echo: Describer = async (_ctx, image) => `Photo ${image.resourceId.slice(0, 1)}`;
const save = (fields: Record<string, string>) => ({ id: SAVE, formData: { [FORM]: fields } });
/** The previews the batch showed (the dialog also shows "Describing..." views and a summary, v0.20.1). */
const previews = (state: { dialogs: { html: string[] } }) => state.dialogs.html.filter(h => h.includes('class="ai-alt-row"'));

function notebook(notes: FakeNote[], extra: Record<string, unknown> = {}) {
	return fakeJoplin({
		settings: ready,
		notes,
		folders: [{ id: 'f1', title: 'Trips' }, { id: 'f2', title: 'Work' }],
		selectedFolder: { id: 'f1', title: 'Trips' },
		resources: { [A]: jpg(A), [B]: jpg(B), [C]: jpg(C), [D]: jpg(D) },
		...extra,
	});
}

const trips = (): FakeNote[] => [
	{ id: 'n1', parent_id: 'f1', title: 'Lake', body: `Day 1\n![](:/${A})` },
	{ id: 'n2', parent_id: 'f1', title: 'Plain text', body: 'no images here' },
	{ id: 'n3', parent_id: 'f1', title: 'Done already', body: `![A red canoe on the shore](:/${B})` },
	{ id: 'n4', parent_id: 'f1', title: 'Hills', body: `![](:/${C}) and ![IMG_4.jpg](:/${D})` },
	{ id: 'n5', parent_id: 'f2', title: 'Other notebook', body: `![](:/${A})` },
];

test('listNotes pages through a notebook or all notes', async () => {
	const many: FakeNote[] = Array.from({ length: 5 }, (_, i) => ({ id: `n${i}`, parent_id: 'f1', title: `t${i}`, body: '' }));
	const { api, state } = notebook([...many, { id: 'x', parent_id: 'f2', title: 'x', body: '' }]);
	assert.deepEqual((await listNotes(api, 'f1', 2)).map(n => n.id), ['n0', 'n1', 'n2', 'n3', 'n4']);
	assert.deepEqual(state.listCalls.map(c => c.page), [1, 2, 3]);
	assert.ok(state.listCalls.every(c => c.limit === 2 && c.path.join('/') === 'folders/f1/notes'));
	assert.equal((await listNotes(api, null)).length, 6);
});

test('scanNotes keeps only notes with images that need alt text', async () => {
	const { api } = notebook(trips());
	const { work, images, unreadable, deleted } = await scanNotes(api, [{ id: 'n1' }, { id: 'n2' }, { id: 'n3' }, { id: 'n4' }, { id: 'gone' }]);
	assert.deepEqual(work.map(w => w.note.id), ['n1', 'n4']);
	assert.equal(images, 3);
	// 'gone' answers Joplin's "Not Found": deleted since it was listed, not unreadable (src/trash.ts).
	assert.equal(deleted, 1);
	assert.equal(unreadable, 0);
});

test('with the real description step and no model running, the batch is refused before the scan and changes nothing', async () => {
	const { api, state } = notebook(trips(), { settings: { ...ready, 'aiAltText.endpoint': 'http://127.0.0.1:9' } });
	const r = await runDescribeMany(api, undefined, { visionOptions: { retries: 0, timeoutMs: 2_000 } });
	assert.equal(r.message, `AI Alt Text: Could not reach Ollama at http://127.0.0.1:9. Is Ollama running? ${OLLAMA_HOWTO}`);
	assert.equal(r.stoppedAt, undefined);
	assert.equal(r.scanned, 0);
	assert.equal(state.listCalls.length, 0); // no note was listed or read
	assert.equal(state.dialogs.created.length, 0);
	assert.equal(state.puts.length, 0);
});

test('a model that cannot read images is refused once, before the scan; the describer is never asked', async () => {
	let described = 0;
	const counting: Describer = async (ctx, image) => { described++; return echo(ctx, image); };
	const asked: string[] = [];
	const textOnly = async (s: { model: string }) => {
		asked.push(s.model);
		throw new VisionError('model', `Ollama has the model "${s.model}", but it cannot read images (it lists: completion, tools). Choose a model whose "ollama show" lists vision under Capabilities.`);
	};
	for (const folder of ['f1', null] as const) {
		const { api, state } = notebook(trips());
		const r = await runDescribeMany(api, folder, { describer: counting, checkModel: textOnly });
		assert.match(r.message, /^AI Alt Text: Ollama has the model "some-vision-model", but it cannot read images \(it lists: completion, tools\)\./);
		assert.equal(state.listCalls.length, 0);
		assert.equal(state.dialogs.created.length, 0);
	}
	assert.deepEqual(asked, ['some-vision-model', 'some-vision-model']);
	assert.equal(described, 0);
});

test('the pre-scan check: a passing model runs as before; an odd answer from the check is not a refusal; OpenAI-compatible is not asked', async () => {
	let asked = 0;
	const fine = async () => { asked++; return 'Connected to Ollama ... installed and reads images.'; };
	const odd = async () => { asked++; throw new VisionError('http', 'Ollama answered HTTP 500.', 500); };
	for (const checkModel of [fine, odd]) {
		const { api, state } = notebook(trips(), { dialogResponses: [{ id: SKIP }, { id: SKIP }] });
		const r = await runDescribeMany(api, 'f1', { describer: echo, checkModel });
		assert.equal(r.notesWithWork, 2);
		assert.equal(previews(state).length, 2);
		assert.match(r.message, /Skipped 2 note\(s\)\. Done\./);
	}
	assert.equal(asked, 2);
	const remote = { ...ready, 'aiAltText.provider': 'openai', 'aiAltText.endpoint': 'http://localhost:8080/v1' };
	const { api } = notebook(trips(), { settings: remote, dialogResponses: [{ id: SKIP }, { id: SKIP }] });
	const r = await runDescribeMany(api, 'f1', { describer: echo, checkModel: async () => { asked++; throw new VisionError('model', 'should not be asked'); } });
	assert.equal(asked, 2);
	assert.equal(r.notesWithWork, 2);
});

test('a bug in the check itself (not a model answer) is reported, not swallowed', async () => {
	const { api } = notebook(trips());
	await assert.rejects(runDescribeMany(api, 'f1', { describer: echo, checkModel: async () => { throw new TypeError('boom'); } }), /boom/);
});

test('one preview per note with progress; Save writes, Skip does not; summary counts', async () => {
	const { api, state } = notebook(trips(), { dialogResponses: [save({ 'accept-0': 'on', 'alt-0': 'A misty lake' }), { id: SKIP }] });
	const r = await runDescribeMany(api, undefined, { describer: echo });
	const shown = previews(state);
	assert.equal(shown.length, 2);
	assert.match(shown[0], /Note 1 of 2 in notebook &quot;Trips&quot;/);
	assert.match(shown[1], /Note 2 of 2/);
	// v0.20.1: one dialog for the batch: "Describing..." (Stop) -> preview -> "Describing..." -> preview. The last
	// button press closed it, so the summary goes to index.ts's message box as before (shown is not set).
	assert.deepEqual(state.dialogs.buttons.map(b => b.map(x => x.title).join('/')),
		['Stop', 'Save and next/Skip this note/Stop', 'Stop', 'Save and next/Skip this note/Stop']);
	assert.match(state.dialogs.html[0], /Note 1 of 2 in notebook &quot;Trips&quot;.*Describing 1 image\(s\) with <b>some-vision-model<\/b>/s);
	assert.match(state.dialogs.html[2], /Note 2 of 2.*Describing 2 image\(s\)/s);
	assert.notEqual(r.shown, true);
	assert.deepEqual(state.dialogs.created, ['aiAltTextPreview']);
	assert.equal(state.puts.length, 1);
	assert.equal(state.notes[0].body, `Day 1\n![A misty lake](:/${A})`);
	assert.equal(state.notes[3].body, `![](:/${C}) and ![IMG_4.jpg](:/${D})`);
	assert.deepEqual([r.scanned, r.notesWithWork, r.imagesNeeding, r.reviewed, r.savedNotes, r.savedImages, r.skippedNotes], [4, 2, 3, 2, 1, 1, 1]);
	assert.equal(r.message, 'Saved alt text for 1 image(s) in 1 note(s) of notebook "Trips". Skipped 1 note(s). Done.');
});

test('Escape stops the batch: Stop is the one dismiss button and no button is a submit button; Stop writes nothing even with form data', async () => {
	// Joplin's dismiss and submit ids (UserWebviewDialog.tsx findDismissButton / findSubmitButton, v3.2.1 to dev 90c2641);
	// no submit id, because Enter presses that button on Joplin 3.2.0-3.3.4 (see SAVE in preview.ts);
	// Joplin sends formData with every button, so Stop arrives with the ticked rows too.
	const { api, state } = notebook(trips(), { dialogResponses: [{ id: STOP, formData: { [FORM]: { 'accept-0': 'on', 'alt-0': 'A misty lake' } } }] });
	const r = await runDescribeMany(api, undefined, { describer: echo });
	const ids = state.dialogs.buttons.find(b => b.length === 3)!.map(b => b.id);
	assert.deepEqual(ids.filter(id => ['cancel', 'no', 'reject'].includes(id)), [STOP]);
	assert.deepEqual(ids.filter(id => ['ok', 'yes', 'confirm', 'submit'].includes(id)), []);
	assert.ok(ids.includes(SAVE));
	// v0.20.1: the "Describing..." view's only button is Stop, so Escape stops there too
	assert.deepEqual(state.dialogs.buttons[0], [{ id: STOP, title: 'Stop' }]);
	assert.equal(state.puts.length, 0);
	assert.equal(r.stoppedAt, 1);
});

test('Stop ends the batch, and a second run resumes with what is left', async () => {
	const { api, state } = notebook(trips(), { dialogResponses: [save({ 'accept-0': 'on', 'alt-0': 'A misty lake' }), { id: STOP }] });
	const first = await runDescribeMany(api, 'f1', { describer: echo });
	assert.equal(first.stoppedAt, 2);
	assert.match(first.message, /Stopped at note 2 of 2; run it again to continue\./);
	state.dialogResponses = [save({ 'accept-0': 'on', 'alt-0': 'Green hills', 'accept-1': 'on', 'alt-1': 'A stone bridge' })];
	const second = await runDescribeMany(api, 'f1', { describer: echo });
	assert.equal(second.notesWithWork, 1);
	assert.equal(second.savedImages, 2);
	assert.equal(state.notes[3].body, `![Green hills](:/${C}) and ![A stone bridge](:/${D})`);
	const third = await runDescribeMany(api, 'f1', { describer: echo });
	assert.match(third.message, /^No images in notebook "Trips" need alt text \(4 note\(s\) checked\)\./);
});

test('a model that cannot be reached stops the whole batch at the first note, and says so in the open dialog', async () => {
	let calls = 0;
	const down: Describer = async () => { calls++; throw new VisionError('network', 'Could not reach Ollama at http://localhost:11434. Is Ollama running?'); };
	const { api, state } = notebook(trips());
	const r = await runDescribeMany(api, null, { describer: down });
	assert.equal(calls, 1);
	assert.equal(r.stoppedAt, 1);
	assert.match(r.message, /Stopped at note 1 of 3: Could not reach Ollama/);
	// v0.20.1: the dialog was open on "Describing..."; it now shows why the run stopped (Close), no preview
	assert.equal(previews(state).length, 0);
	assert.match(state.dialogs.html[state.dialogs.html.length - 1], /Stopped at note 1 of 3: Could not reach Ollama/);
	assert.equal(r.shown, true);
	assert.equal(state.puts.length, 0);
});

test('a note edited during its review is counted, not overwritten, and the batch goes on', async () => {
	const notes = trips();
	const { api, state } = notebook(notes, { dialogResponses: [save({ 'accept-0': 'on', 'alt-0': 'Lake' }), save({ 'accept-0': 'on', 'alt-0': 'Hills' })] });
	let opened = 0;
	state.onDialogOpen = () => { if (++opened === 1) state.notes[0].body += '\nedited on the phone'; };
	const r = await runDescribeMany(api, 'f1', { describer: echo });
	assert.equal(r.conflicts, 1);
	assert.equal(r.savedNotes, 1);
	assert.equal(state.notes[0].body, `Day 1\n![](:/${A})\nedited on the phone`);
	assert.match(r.message, /1 note\(s\) changed while you were reviewing and were not saved\. Done\./);
});

test('settings problems and no selected notebook are reported first', async () => {
	assert.match((await runDescribeMany(fakeJoplin().api, null)).message, /can't run yet/);
	assert.equal((await runDescribeMany(fakeJoplin({ settings: ready }).api, undefined)).message, 'Select a notebook first.');
});

test('v0.20.1: Stop while the model works ends the batch, writes nothing, and no preview follows', async () => {
	const { api, state } = notebook(trips(), { cancelWhileWorking: true, dialogResponses: [save({ 'accept-0': 'on', 'alt-0': 'Lake' })] });
	const r = await runDescribeMany(api, 'f1', { describer: echo });
	assert.equal(r.stoppedAt, 1);
	assert.match(r.message, /Stopped at note 1 of 2; run it again to continue\./);
	assert.equal(state.puts.length, 0);
	assert.equal(previews(state).length, 0);
	assert.notEqual(r.shown, true); // the dialog is closed, so index.ts shows the message box
});

test('v0.20.1: a note that gets no proposal moves straight on to the next "Describing..." view', async () => {
	const firstFails: Describer = async (ctx, image) => {
		if (image.resourceId === A) throw new VisionError('model', 'The model answered with nothing.');
		return echo(ctx, image);
	};
	const { api, state } = notebook(trips(), { dialogResponses: [{ id: SKIP }] });
	const r = await runDescribeMany(api, 'f1', { describer: firstFails });
	assert.deepEqual(state.dialogs.buttons.map(b => b.map(x => x.title).join('/')), ['Stop', 'Stop', 'Save and next/Skip this note/Stop']);
	assert.equal(previews(state).length, 1);
	assert.equal(r.reviewed, 1);
});

test('v0.20.1: when the last notes get no proposal, the summary is shown in the still-open dialog (Close)', async () => {
	const lastFails: Describer = async (ctx, image) => {
		if (image.resourceId !== A) throw new VisionError('model', 'The model answered with nothing.');
		return echo(ctx, image);
	};
	const { api, state } = notebook(trips(), { dialogResponses: [{ id: SKIP }, { id: 'cancel' }] });
	const r = await runDescribeMany(api, 'f1', { describer: lastFails });
	assert.deepEqual(state.dialogs.buttons.map(b => b.map(x => x.title).join('/')), ['Stop', 'Save and next/Skip this note/Stop', 'Stop', 'Close']);
	assert.match(state.dialogs.html[3], /Skipped 1 note\(s\)\. Done\./);
	assert.equal(r.shown, true);
});
