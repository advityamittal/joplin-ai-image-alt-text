// v0.21.0: start-up model load, keep_alive, and what the "Describing..." dialog says to expect.
// v0.21.1: the same clock and expectation line in the notebook / all-notes dialog.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readSettings } from './settings.ts';
import { buildRequest, warmUp } from './vision.ts';
import { expectationLine, recordImageSeconds, resetWarmUpForTests, shouldPreload, startWarmUp, typicalImageSeconds, warmState } from './warmup.ts';
import { BatchDialog, workingHtml } from './preview.ts';
import { fakeJoplin } from './fakeJoplin.ts';

const ollama = readSettings({ 'aiAltText.model': 'qwen2.5vl:3b' });

test('every Ollama request asks to keep the model loaded for the setting (default 30 min)', () => {
	const body = JSON.parse(buildRequest(ollama, { system: 's', user: 'u', imageBase64Jpeg: 'eA==' }).body!);
	assert.equal(body.keep_alive, '30m');
	const five = readSettings({ 'aiAltText.model': 'm', 'aiAltText.keepLoadedMinutes': 5 });
	assert.equal(JSON.parse(buildRequest(five, { system: 's', user: 'u', imageBase64Jpeg: 'eA==' }).body!).keep_alive, '5m');
});

test('warmUp loads the model with an empty /api/generate (no prompt, no image) and keep_alive', async () => {
	const calls: { url: string; body: any }[] = [];
	const fetch = (async (url: string, init: any) => { calls.push({ url, body: JSON.parse(init.body) }); return new Response('{"done":true}', { status: 200 }); }) as typeof globalThis.fetch;
	await warmUp(ollama, { fetch });
	assert.deepEqual(calls, [{ url: 'http://localhost:11434/api/generate', body: { model: 'qwen2.5vl:3b', keep_alive: '30m' } }]);
});

test('start-up load: only for Ollama, a chosen model, an allowed endpoint, the setting on, keep time > 0', () => {
	assert.equal(shouldPreload(ollama), true);
	assert.equal(shouldPreload(readSettings({})), false);
	assert.equal(shouldPreload(readSettings({ 'aiAltText.model': 'm', 'aiAltText.preloadOnStart': false })), false);
	assert.equal(shouldPreload(readSettings({ 'aiAltText.model': 'm', 'aiAltText.keepLoadedMinutes': 0 })), false);
	assert.equal(shouldPreload(readSettings({ 'aiAltText.model': 'm', 'aiAltText.provider': 'openai', 'aiAltText.allowRemote': true })), false);
	assert.equal(shouldPreload(readSettings({ 'aiAltText.model': 'm', 'aiAltText.endpoint': 'http://10.0.0.5:11434' })), false);
});

test('startWarmUp never throws: a down Ollama leaves "failed", and nothing is loaded without a model', async () => {
	resetWarmUpForTests();
	const none = await startWarmUp(fakeJoplin({ settings: {} }).api);
	assert.equal(none.status, 'idle');
	const down = (async () => { throw new TypeError('fetch failed'); }) as typeof globalThis.fetch;
	const r = await startWarmUp(fakeJoplin({ settings: { 'aiAltText.model': 'qwen2.5vl:3b' } }).api, { fetch: down });
	assert.equal(r.status, 'failed');
	assert.match(r.error!, /Is Ollama running/);
	const up = (async () => new Response('{}', { status: 200 })) as typeof globalThis.fetch;
	assert.equal((await startWarmUp(fakeJoplin({ settings: { 'aiAltText.model': 'qwen2.5vl:3b' } }).api, { fetch: up })).status, 'ready');
	assert.equal(warmState().model, 'qwen2.5vl:3b');
});

test('the dialog says what to expect: loading, then this computer\'s typical seconds per image', async () => {
	resetWarmUpForTests();
	assert.match(expectationLine('m', 1), /several seconds per image; the first one can take longer/);
	let release!: () => void;
	const slow = (async () => { await new Promise<void>(r => { release = r; }); return new Response('{}', { status: 200 }); }) as typeof globalThis.fetch;
	const p = startWarmUp(fakeJoplin({ settings: { 'aiAltText.model': 'm' } }).api, { fetch: slow });
	await new Promise(r => setTimeout(r, 0));
	assert.match(expectationLine('m', 1), /still loading \(it started when Joplin opened\)/);
	release();
	await p;
	for (const s of [8.2, 7.6, 30]) recordImageSeconds(s);
	assert.equal(typicalImageSeconds(), 8.2);
	assert.equal(expectationLine('m', 1), 'Usually about 8 s per image on this computer.');
	assert.equal(expectationLine('m', 3), 'Usually about 8 s per image on this computer (about 25 s for these 3).');
	const html = workingHtml('T', 1, 'm', 12.4, expectationLine('m', 1));
	assert.match(html, /Describing 1 image\(s\) with <b>m<\/b>\.\.\. <span[^>]*>12 s<\/span>/);
	assert.match(html, /about 8 s per image/);
	resetWarmUpForTests();
});

test('v0.21.1: the batch dialog\'s working view shows the expectation and a running clock, and the clock stops at the preview', async () => {
	const { api, state } = fakeJoplin({ settings: {} });
	const dlg = await BatchDialog.create(api);
	await dlg.working('Note 1 of 2 in Trips', 'Lake', 2, 'qwen2.5vl:3b', 'Usually about 8 s per image on this computer (about 16 s for these 2).');
	assert.match(state.dialogs.html[0], /^<p><small>Note 1 of 2 in Trips<\/small><\/p>/);
	assert.match(state.dialogs.html[0], /about 16 s for these 2/);
	await new Promise(r => setTimeout(r, 1100));
	const ticked = state.dialogs.html.slice(1);
	assert.ok(ticked.length >= 1, 'the clock re-rendered the working view');
	assert.match(ticked[0], /Describing 2 image\(s\) with <b>qwen2\.5vl:3b<\/b>\.\.\. <span[^>]*>1 s<\/span>/);
	assert.match(ticked[0], /^<p><small>Note 1 of 2 in Trips<\/small><\/p>/);
	// The next note's working view replaces the first one's clock (no stale "Note 1" re-renders).
	await dlg.working('Note 2 of 2 in Trips', 'Hike', 1, 'qwen2.5vl:3b');
	const from = state.dialogs.html.length;
	await new Promise(r => setTimeout(r, 1100));
	const later = state.dialogs.html.slice(from);
	assert.ok(later.length >= 1);
	assert.ok(later.every(h => h.includes('Note 2 of 2')), 'only the current note\'s clock runs');
	await dlg.finish('done');
	const n = state.dialogs.html.length;
	await new Promise(r => setTimeout(r, 1100));
	assert.equal(state.dialogs.html.length, n, 'no clock updates after the working view was replaced');
});

test('v0.22.0: when the start-up load found Ollama down, the command checks first and says so at once (no dialog)', async () => {
	const { runDescribeNote } = await import('./command.ts');
	const A = 'a'.repeat(32);
	const init = {
		settings: { 'aiAltText.model': 'qwen2.5vl:3b' },
		note: { id: 'n1', title: 'T', body: `![](:/${A})` },
		resources: { [A]: { id: A, title: 'IMG_1.jpg', mime: 'image/jpeg' } },
	};
	resetWarmUpForTests();
	const down = (async () => { throw new TypeError('fetch failed'); }) as typeof globalThis.fetch;
	await startWarmUp(fakeJoplin(init).api, { fetch: down });
	assert.equal(warmState().status, 'failed');
	const { api, state } = fakeJoplin(init);
	const r = await runDescribeNote(api, { visionOptions: { fetch: down, retries: 0 } });
	assert.match(r.message, /^AI Alt Text: Ollama isn't answering at http:\/\/localhost:11434, so nothing was sent and nothing changed\.\n\nOpen the Ollama app/);
	assert.equal(state.dialogs.created.length, 0);
	// Ollama came back: the check passes, loading starts again, and the run goes on to the dialog.
	const seen: string[] = [];
	const up = (async (url: string) => { seen.push(url); return new Response(url.endsWith('/api/chat') ? '{"message":{"content":"A lake."}}' : '{}', { status: 200 }); }) as typeof globalThis.fetch;
	const again = fakeJoplin(init);
	const r2 = await runDescribeNote(again.api, { visionOptions: { fetch: up, retries: 0 } });
	assert.equal(seen[0], 'http://localhost:11434/api/version');
	assert.ok(seen.includes('http://localhost:11434/api/generate'));
	assert.match(r2.message, /Cancelled/);
	assert.match(again.state.dialogs.html[0], /Describing 1 image/);
	resetWarmUpForTests();
});

test('v0.23.0: the batch dialog is compact while working and on the summary, big only for a preview', async () => {
	const calls: boolean[] = [];
	const { api } = fakeJoplin({ settings: {}, dialogResponse: { id: 'skip' } });
	(api.views.dialogs as any).setFitToContent = async (_h: string, v: boolean) => { calls.push(v); return v; };
	const d = await BatchDialog.create(api);
	await d.working('Note 1 of 2', 'T', 1, 'm');
	assert.deepEqual(calls, [true]);
	const { findResourceImages } = await import('./core/markdownImages.ts');
	const ref = findResourceImages(`![](:/${'b'.repeat(32)})`)[0];
	const p = { ref, resourceId: ref.resourceId, resourceTitle: 'x.jpg', oldAlt: '', alt: 'A lake.' } as any;
	await d.review('T', [p], 250, 'Note 1 of 2');
	assert.deepEqual(calls, [true, false]);
});
