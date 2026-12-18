// The describe -> preview -> save pipeline with a stand-in describer (no model; the real
// description step, core/altText.ts, runs end to end against a mock Ollama in vision.test.ts).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fakeJoplin } from './fakeJoplin.ts';
import { runDescribeNote } from './command.ts';
import { descriptionStepReady, proposeAltTexts, textAround, writeAltTexts, NoteChangedError, type Describer } from './describe.ts';
import { changesFromForm, escapeHtml, FORM, previewHtml, SAVE } from './preview.ts';
import { findResourceImages } from './core/markdownImages.ts';
import { readSettings } from './settings.ts';
import { VisionError } from './vision.ts';

const A = 'a'.repeat(32), B = 'b'.repeat(32), C = 'c'.repeat(32);
const jpg = (id: string, title = `${id.slice(0, 3)}.jpg`) => ({ id, title, mime: 'image/jpeg' });
const ready = { 'aiAltText.model': 'some-vision-model', 'aiAltText.maxChars': 120 };
const settings = readSettings(ready);

function setup(body: string, extra: Record<string, unknown> = {}) {
	return fakeJoplin({
		settings: ready,
		note: { id: 'n1', title: 'Trip <notes>', body },
		resources: { [A]: jpg(A), [B]: jpg(B), [C]: jpg(C) },
		...extra,
	});
}

const calls: { ctx: any; resourceId: string }[] = [];
const echo: Describer = async (ctx, image) => {
	calls.push({ ctx, resourceId: image.resourceId });
	return `Photo ${image.resourceId.slice(0, 1)} near "${ctx.textAround.slice(0, 12)}"`;
};

test('the description step is written: the real command asks the model (none running here: a clear error, nothing changed)', async () => {
	assert.equal(descriptionStepReady(), true);
	const { api, state } = setup(`![](:/${A})`, { settings: { ...ready, 'aiAltText.endpoint': 'http://127.0.0.1:9' } });
	const r = await runDescribeNote(api, { visionOptions: { retries: 0, timeoutMs: 2_000 } });
	assert.match(r.message, /^No alt text was proposed for "Trip <notes>", so nothing changed\.\n- Could not reach Ollama at http:\/\/127\.0\.0\.1:9\. Is Ollama running\? Open the Ollama app \(or run "ollama serve" in a terminal\), then try again\. Not installed\? Get it at ollama\.com\./);
	// v0.20.0: the dialog opened at once ("Describing..."), then showed the reason with a Close button,
	// so the command doesn't repeat it in a message box.
	assert.equal(r.shown, true);
	assert.match(state.dialogs.html[0], /Describing 1 image\(s\) with <b>llava:7b<\/b>|Describing 1 image\(s\) with <b>/);
	assert.match(state.dialogs.html[1], /Is Ollama running\?/);
	assert.deepEqual(state.dialogs.buttons[1], [{ id: 'cancel', title: 'Close' }]);
	assert.equal(state.puts.length, 0);
});

test('textAround: words on both sides, other images and markup removed, cut at word ends', () => {
	const body = `# Day 1\nWe **hiked** up to the lake ![](:/${B}) at dawn.\n\n![](:/${A})\n\nThen we swam <b>across</b> it and back.`;
	const ref = findResourceImages(body).find(r => r.resourceId === A)!;
	assert.equal(textAround(body, ref), 'Day 1 We hiked up to the lake at dawn. Then we swam across it and back.');
	const short = textAround(body, ref, 20);
	assert.equal(short, 'at dawn. Then we');
	assert.ok(short.length <= 20);
});

test('proposeAltTexts: one call per image, one proposal per place, context passed in', async () => {
	calls.length = 0;
	const body = `Lake trip.\n![](:/${A})\n![IMG_1.jpg](:/${A})\n![](:/${B})`;
	const { api } = setup(body);
	const r = await runDescribeNote(api, { describer: echo });
	assert.deepEqual(calls.map(c => c.resourceId), [A, B]);
	assert.equal(calls[0].ctx.noteTitle, 'Trip <notes>');
	assert.equal(calls[0].ctx.maxChars, 120);
	assert.equal(calls[0].ctx.language, 'en');
	assert.equal(r.proposals!.length, 3);
	assert.equal(r.proposals![0].alt, r.proposals![1].alt);
	assert.ok(r.proposals![0].thumbnailBase64Jpeg);
});

test('a model that cannot be reached stops the run after the first image', async () => {
	let n = 0;
	const down: Describer = async () => { n++; throw new VisionError('network', 'Could not reach Ollama at http://localhost:11434. Is Ollama running?'); };
	const { api, state } = setup(`![](:/${A}) ![](:/${B}) ![](:/${C})`);
	const r = await runDescribeNote(api, { describer: down });
	assert.equal(n, 1);
	assert.match(r.message, /No alt text was proposed/);
	assert.match(r.message, /Is Ollama running/);
	assert.match(r.proposals![2].error!, /^Not tried: /);
	assert.equal(r.shown, true);
	assert.equal(state.puts.length, 0);
});

test('other errors stay on their image; empty replies become "no usable description"', async () => {
	const mixed: Describer = async (_ctx, image) => {
		if (image.resourceId === A) throw new Error('model said no');
		if (image.resourceId === B) return '   ';
		return 'A red canoe';
	};
	const note = { id: 'n', title: 't', body: `![](:/${A}) ![](:/${B}) ![](:/${C})` };
	const refs = findResourceImages(note.body);
	const plan = { candidates: refs.map(ref => ({ ref, resource: jpg(ref.resourceId) })), skipped: [] };
	const prepared = refs.map(r => ({ resourceId: r.resourceId, base64Jpeg: 'eA==', width: 1, height: 1 }));
	const p = await proposeAltTexts(note, plan, prepared, settings, mixed);
	assert.deepEqual(p.map(x => [x.alt, x.error]), [['', 'model said no'], ['', 'The model gave no usable description.'], ['A red canoe', undefined]]);
});

test('previewHtml escapes everything the note or model controls', () => {
	const refs = findResourceImages(`![<b>](:/${A})`);
	const html = previewHtml('<script>x</script>', [
		{ ref: refs[0], resourceId: A, resourceTitle: 'a"b.jpg', oldAlt: '<b>', alt: 'A "quoted" </textarea><script>', thumbnailBase64Jpeg: 'eA==' },
	], 120);
	assert.ok(!html.includes('<script>'));
	assert.ok(html.includes('&lt;/textarea&gt;&lt;script&gt;'));
	assert.ok(html.includes('name="accept-0" checked') && html.includes('maxlength="120"'));
	assert.equal(escapeHtml(`<&>"'`), '&lt;&amp;&gt;&quot;&#39;');
});

test('changesFromForm: ticked rows with text, edits kept, empty and unticked rows dropped', () => {
	const refs = findResourceImages(`![](:/${A}) ![](:/${B}) ![](:/${C})`);
	const proposals = refs.map((ref, i) => ({ ref, resourceId: ref.resourceId, resourceTitle: '', oldAlt: '', alt: i === 2 ? '' : `alt ${i}` }));
	const form = { [FORM]: { 'accept-0': 'on', 'alt-0': '  Edited\n text ', 'alt-1': 'unticked', 'accept-2': 'on' } };
	assert.deepEqual(changesFromForm(proposals, form).map(c => [c.ref.resourceId, c.alt]), [[A, 'Edited text']]);
	assert.deepEqual(changesFromForm(proposals, undefined), []);
});

test('Save writes the confirmed alt text in one save; the rest of the note is untouched', async () => {
	const body = `Intro\n![](:/${A})\ntext <img src=":/${B}" width="20">\nend`;
	const { api, state } = setup(body, { dialogResponse: { id: SAVE, formData: { [FORM]: { 'accept-0': 'on', 'alt-0': 'A misty lake at dawn', 'accept-1': 'on', 'alt-1': 'Two "kayaks"' } } } });
	const r = await runDescribeNote(api, { describer: echo });
	assert.equal(r.saved, 2);
	assert.match(r.message, /Saved alt text for 2 image\(s\) in "Trip <notes>"/);
	assert.equal(state.puts.length, 1);
	assert.equal(state.note!.body, `Intro\n![A misty lake at dawn](:/${A})\ntext <img alt="Two &quot;kayaks&quot;" src=":/${B}" width="20">\nend`);
	// v0.20.0: the dialog opens on "Describing..." (Cancel only), then the same dialog becomes the preview.
	assert.deepEqual(state.dialogs.buttons[0], [{ id: 'cancel', title: 'Cancel' }]);
	assert.match(state.dialogs.html[0], /Describing 2 image\(s\)/);
	assert.deepEqual(state.dialogs.buttons[1].map(b => b.id), [SAVE, 'cancel']);
	// A second run reuses the dialog instead of creating it again.
	await runDescribeNote(api, { describer: echo });
	assert.deepEqual(state.dialogs.created, ['aiAltTextPreview']);
});

test('no key press can save the preview: Escape is Cancel, and Enter presses nothing even on Joplin 3.2.0-3.3.4', async () => {
	// Joplin desktop's key rules for plugin dialogs, v3.2.1 (UserWebviewDialog.tsx findSubmitButton / findDismissButton,
	// hooks/useSubmitHandler.ts): Escape -> first 'cancel'/'no'/'reject' button; Enter outside a textarea -> first
	// 'ok'/'yes'/'confirm'/'submit' button. 3.3.5+ only takes Enter from one-line text inputs, which the preview lacks.
	const pressed = (buttons: { id: string }[], ids: string[]) => buttons.find(b => ids.includes(b.id))?.id;
	const body = `![](:/${A})`;
	const { api, state } = setup(body, { dialogResponse: { id: 'cancel', formData: { [FORM]: { 'accept-0': 'on', 'alt-0': 'A lake' } } } });
	const r = await runDescribeNote(api, { describer: echo });
	// v0.20.1: every view the dialog shows (v0.20.0's "Describing..." view, then the preview) is checked.
	assert.equal(state.dialogs.buttons.length, 2);
	for (const buttons of state.dialogs.buttons) {
		assert.equal(pressed(buttons, ['cancel', 'no', 'reject']), 'cancel');
		assert.equal(pressed(buttons, ['ok', 'yes', 'confirm', 'submit']), undefined);
	}
	assert.equal(r.saved, 0);
	assert.equal(state.puts.length, 0);
});

test('Cancel, or nothing ticked, changes nothing', async () => {
	const body = `![](:/${A})`;
	const cancelled = setup(body);
	assert.match((await runDescribeNote(cancelled.api, { describer: echo })).message, /Cancelled/);
	assert.equal(cancelled.state.puts.length, 0);
	const unticked = setup(body, { dialogResponse: { id: SAVE, formData: { [FORM]: { 'alt-0': 'x' } } } });
	assert.match((await runDescribeNote(unticked.api, { describer: echo })).message, /No image was ticked/);
	assert.equal(unticked.state.puts.length, 0);
});

test('if the note changes during the review, nothing is saved', async () => {
	const body = `![](:/${A})`;
	const { api, state } = setup(body, { dialogResponse: { id: SAVE, formData: { [FORM]: { 'accept-0': 'on', 'alt-0': 'Lake' } } } });
	state.onDialogOpen = () => { state.note!.body = `${body}\nadded on another device`; };
	const r = await runDescribeNote(api, { describer: echo });
	assert.match(r.message, /note changed while you were reviewing/);
	assert.equal(state.puts.length, 0);
	await assert.rejects(writeAltTexts(api, 'n1', body, [{ ref: findResourceImages(body)[0], alt: 'x' }]), NoteChangedError);
	assert.equal(await writeAltTexts(api, 'n1', body, []), 0);
});

test('v0.20.0: the preview stacks each image so the proposal box is always visible, full width', () => {
	const refs = findResourceImages(`![](:/${A}) ![](:/${B})`);
	const proposals = refs.map((ref, i) => ({ ref, resourceId: ref.resourceId, resourceTitle: `img${i}.png`, oldAlt: `img${i}.png`, alt: `alt ${i}`, thumbnailBase64Jpeg: 'eA==' }));
	const html = previewHtml('T', proposals, 120);
	assert.ok(!html.includes('<table') && !html.includes('cols="48"'), 'no side-by-side table columns');
	for (const i of [0, 1]) {
		assert.match(html, new RegExp(`<input type="checkbox" name="accept-${i}" checked> Use this alt text</label><textarea name="alt-${i}" rows="3" maxlength="120" style="width:100%`));
	}
	assert.equal((html.match(/class="ai-alt-row"/g) ?? []).length, 2);
});

test('v0.20.0: Cancel while the model is still working writes nothing and shows no preview', async () => {
	const { api, state } = setup(`![](:/${A})`, { cancelWhileWorking: true, dialogResponse: { id: SAVE, formData: { [FORM]: { 'accept-0': 'on', 'alt-0': 'x' } } } });
	const r = await runDescribeNote(api, { describer: echo });
	assert.match(r.message, /^Cancelled/);
	assert.equal(state.puts.length, 0);
	assert.equal(state.dialogs.html.length, 1);
	assert.match(state.dialogs.html[0], /Describing 1 image/);
});

test('v0.26.2: a big preview scrolls itself (Joplin\'s dialog page has html { overflow: hidden }); a fit-to-content one is unchanged', async () => {
	const refs = findResourceImages(`![](:/${A}) ![](:/${B}) ![](:/${C})`);
	const proposals = refs.map((ref, i) => ({ ref, resourceId: ref.resourceId, resourceTitle: `img${i}.png`, oldAlt: '', alt: `alt ${i}` }));
	const scroll = 'height:100vh;overflow-y:auto;box-sizing:border-box;';
	assert.match(previewHtml('T', proposals, 120, 'Note 1 of 2', true), /^<form name="aiAltText" style="height:100vh;overflow-y:auto;box-sizing:border-box;min-width:min\(560px,85vw\)">/);
	assert.match(previewHtml('T', proposals, 120), /^<form name="aiAltText" style="min-width:min\(560px,85vw\)">/);
	const save = { dialogResponse: { id: SAVE, formData: { [FORM]: { 'accept-0': 'on', 'alt-0': 'x' } } } };
	// Joplin with setFitToContent: the preview is big, so it scrolls.
	const big = setup(`![](:/${A}) ![](:/${B})`, save);
	(big.api.views.dialogs as any).setFitToContent = async (_h: string, v: boolean) => v;
	await runDescribeNote(big.api, { describer: echo });
	assert.ok(big.state.dialogs.html.at(-1)!.includes(scroll));
	assert.ok(!big.state.dialogs.html[0].includes('overflow'), 'the working view stays as it was');
	// Without setFitToContent, or when it throws, Joplin sizes the dialog from the content: no 100vh form.
	for (const fit of [undefined, async () => { throw new Error('Not supported'); }]) {
		const small = setup(`![](:/${A}) ![](:/${B})`, save);
		if (fit) (small.api.views.dialogs as any).setFitToContent = fit;
		await runDescribeNote(small.api, { describer: echo });
		assert.match(small.state.dialogs.html.at(-1)!, /Alt text for/);
		assert.ok(!small.state.dialogs.html.at(-1)!.includes('overflow'));
	}
	// The notebook batch's preview too.
	const { BatchDialog } = await import('./preview.ts');
	const b = setup('', { dialogResponse: { id: 'skip' } });
	(b.api.views.dialogs as any).setFitToContent = async (_h: string, v: boolean) => v;
	await (await BatchDialog.create(b.api)).review('T', proposals, 120, 'Note 1 of 2');
	assert.ok(b.state.dialogs.html.at(-1)!.includes(scroll));
});

test('v0.22.0: the dialog fits its content while working, and is big only for the preview; works without setFitToContent', async () => {
	const calls: unknown[] = [];
	const { api } = setup(`![](:/${A})`, { dialogResponse: { id: SAVE, formData: { [FORM]: { 'accept-0': 'on', 'alt-0': 'x' } } } });
	(api.views.dialogs as any).setFitToContent = async (h: string, v: boolean) => { calls.push([h, v]); return v; };
	await runDescribeNote(api, { describer: echo });
	assert.deepEqual(calls, [['dialog:aiAltTextPreview', true], ['dialog:aiAltTextPreview', false]]);
	const other = setup(`![](:/${A})`).api;
	(other.views.dialogs as any).setFitToContent = async () => { throw new Error('Not supported'); };
	assert.match((await runDescribeNote(other, { describer: echo })).message, /Cancelled/);
});
