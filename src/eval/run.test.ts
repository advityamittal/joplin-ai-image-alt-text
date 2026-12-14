// The eval runner on a hand-made set (tiny fake JPEG headers, stand-in describers): checks the
// plumbing — set checks, resume, stop rules, the blind sheet — never quality.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { blindSheet, checkModels, csvCell, dryRun, jpegSize, loadModels, loadSet, modelSettings, proposalsFile, readProposals, runModel, seededShuffle, summary } from './run.ts';
import { main } from './cli.ts';
import { VisionError } from '../vision.ts';
import type { Describer } from '../describe.ts';

/** SOI, an APP0 segment, a baseline frame header with the given size, EOI. */
function fakeJpeg(width: number, height: number): Buffer {
	const app0 = [0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00];
	const sof = [0xff, 0xc0, 0x00, 0x11, 0x08, height >> 8, height & 0xff, width >> 8, width & 0xff, 0x03, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1];
	return Buffer.from([0xff, 0xd8, ...app0, ...sof, 0xff, 0xd9]);
}

function makeSet(rows: object[], files: Record<string, Buffer> = {}): string {
	const dir = mkdtempSync(join(tmpdir(), 'alt-eval-'));
	for (const [name, bytes] of Object.entries(files)) writeFileSync(join(dir, name), bytes);
	writeFileSync(join(dir, 'set.jsonl'), rows.map(r => JSON.stringify(r)).join('\n') + '\n');
	return dir;
}

const three = () => makeSet([
	{ id: 'img-1', file: 'a.jpg', noteTitle: 'Trip', textAround: 'We hiked to the lake.', query: 'lake at dawn' },
	{ id: 'img-2', file: 'b.jpg', noteTitle: 'Work', textAround: 'Q3 plan, "draft", v2' },
	{ id: 'img-3', file: 'c.jpg', noteTitle: 'Recipes', textAround: '' },
], { 'a.jpg': fakeJpeg(800, 600), 'b.jpg': fakeJpeg(1024, 300), 'c.jpg': fakeJpeg(10, 10) });

const local = { label: 'small', model: 'qwen2.5vl:3b' };
const echo: Describer = async (ctx, image) => `Photo ${image.resourceId} (${ctx.noteTitle})`;

test('jpegSize reads the frame header and refuses other bytes', () => {
	assert.deepEqual(jpegSize(fakeJpeg(1024, 768)), { width: 1024, height: 768 });
	assert.equal(jpegSize(Buffer.from('\x89PNG\r\n\x1a\n')), null);
	assert.equal(jpegSize(Buffer.from([0xff, 0xd8, 0x00, 0x00, 0, 0, 0, 0, 0, 0, 0, 0])), null);
});

test('loadSet lists every problem at once', () => {
	const dir = makeSet([
		{ id: 'ok', file: 'ok.jpg', noteTitle: 'T', textAround: 'x' },
		{ id: 'ok', file: 'ok.jpg' },
		{ id: 'big', file: 'big.jpg' },
		{ id: 'png', file: 'p.png' },
		{ id: 'gone', file: 'nope.jpg' },
		{ id: 'up', file: '../x.jpg' },
		{ id: 'bad id!', file: 'ok.jpg' },
	], { 'ok.jpg': fakeJpeg(100, 50), 'big.jpg': fakeJpeg(3000, 2000), 'p.png': Buffer.from('\x89PNG\r\n') });
	const { images, problems } = loadSet(dir);
	assert.deepEqual(images.map(i => [i.id, i.width, i.height]), [['ok', 100, 50]]);
	assert.equal(problems.length, 6);
	assert.match(problems.join('\n'), /duplicate id[\s\S]*3000x2000; shrink it[\s\S]*not a JPEG[\s\S]*nope\.jpg not found[\s\S]*not inside the set folder[\s\S]*"id" must be/);
	assert.match(loadSet(join(dir, 'missing')).problems[0], /set\.jsonl not found/);
});

test('loadModels: unique safe labels, and keys never in the file', () => {
	assert.deepEqual(loadModels(JSON.stringify([local])).problems, []);
	const bad = loadModels(JSON.stringify([local, local, { label: 'k', model: 'gpt', apiKey: 'sk-1' }, { label: 'no model' }]));
	assert.equal(bad.problems.length, 3);
	assert.match(bad.problems.join(' '), /duplicate label[\s\S]*apiKeyEnv/);
	assert.match(loadModels('{}').problems[0], /non-empty JSON array/);
});

test('modelSettings uses the plugin rules: local by default, key from the environment', () => {
	const s = modelSettings(local, {});
	assert.equal(s.endpoint, 'http://localhost:11434');
	const remote = modelSettings({ label: 'cloud', provider: 'openai', model: 'vis', apiKeyEnv: 'MY_KEY' }, { MY_KEY: 'sk-env' });
	assert.equal(remote.apiKey, 'sk-env');
	assert.equal(remote.allowRemote, false);
	assert.equal(modelSettings({ label: 'cloud', provider: 'openai', model: 'vis', allowRemote: true }, {}).allowRemote, true);
});

test('runModel saves each proposal at once and resumes where it stopped', async () => {
	const dir = three();
	const out = join(dir, 'out');
	const { images } = loadSet(dir);
	let n = 0;
	const flaky: Describer = async (ctx, image) => {
		if (++n === 2) throw new VisionError('network', 'Could not reach Ollama at http://localhost:11434. Is Ollama running?');
		return echo(ctx, image);
	};
	const first = await runModel(dir, images, local, modelSettings(local, {}), flaky, out);
	assert.deepEqual(first, { done: 1, stopped: 'Could not reach Ollama at http://localhost:11434. Is Ollama running?' });
	assert.deepEqual(readProposals(proposalsFile(out, 'small')).map(p => p.id), ['img-1']);
	const lines: string[] = [];
	const second = await runModel(dir, images, local, modelSettings(local, {}), echo, out, l => lines.push(l));
	assert.deepEqual(second, { done: 2 });
	assert.deepEqual(readProposals(proposalsFile(out, 'small')).map(p => p.alt), ['Photo img-1 (Trip)', 'Photo img-2 (Work)', 'Photo img-3 (Recipes)']);
	assert.equal(lines.length, 2);
	assert.equal((await runModel(dir, images, local, modelSettings(local, {}), echo, out)).done, 0);
});

test('runModel: per-image errors are recorded; settings problems stop before any image', async () => {
	const dir = three();
	const { images } = loadSet(dir);
	const picky: Describer = async (ctx, image) => {
		if (image.resourceId === 'img-2') throw new VisionError('http', 'Ollama answered HTTP 500.');
		if (image.resourceId === 'img-3') return '  ';
		return echo(ctx, image);
	};
	await runModel(dir, images, local, modelSettings(local, {}), picky, join(dir, 'out'));
	const rows = readProposals(proposalsFile(join(dir, 'out'), 'small'));
	assert.deepEqual(rows.map(r => [r.alt !== '', r.error]), [[true, undefined], [false, 'http: Ollama answered HTTP 500.'], [false, undefined]]);
	let called = false;
	const remote = { label: 'cloud', provider: 'openai' as const, model: 'vis', apiKeyEnv: 'K' };
	const r = await runModel(dir, images, remote, modelSettings(remote, { K: 'sk' }), async () => { called = true; return 'x'; }, join(dir, 'out2'));
	assert.match(r.stopped!, /not on this computer/);
	assert.equal(called, false);
});

test('blindSheet: shuffled, no model names, every proposal with text, CSV-safe; key maps back', () => {
	const dir = three();
	const { images } = loadSet(dir);
	const proposals = [
		{ id: 'img-1', model: 'small', alt: 'A lake, at dawn', seconds: 1 },
		{ id: 'img-2', model: 'small', alt: 'Slide: "Q3 plan"\nsecond line', seconds: 1 },
		{ id: 'img-3', model: 'small', alt: '', error: 'x', seconds: 1 },
		{ id: 'img-1', model: 'big', alt: 'Misty lake', seconds: 2 },
	];
	const a = blindSheet(images, proposals, 's1');
	assert.equal(a.rows, 3);
	assert.deepEqual(a, blindSheet(images, proposals, 's1'));
	assert.ok(!/small|big/.test(a.sheet));
	assert.match(a.sheet, /^row,image,note_title,context,alt_text,accurate_0_2,useful_in_context_0_2,concise_0_2,keep_as_is_y_n,notes\n/);
	assert.ok(a.sheet.includes('"Slide: ""Q3 plan""\nsecond line"'));
	const key = a.key.trim().split('\n').slice(1).map(l => l.split(','));
	assert.deepEqual(key.map(k => k[0]), ['r001', 'r002', 'r003']);
	assert.deepEqual(key.map(k => `${k[1]}/${k[2]}`).sort(), ['img-1/big', 'img-1/small', 'img-2/small']);
	assert.equal(csvCell('plain'), 'plain');
	assert.deepEqual(seededShuffle([1, 2, 3, 4, 5], 'x').sort(), [1, 2, 3, 4, 5]);
});

test('summary: coverage, errors, speed, and no quality claim', () => {
	const dir = three();
	const { images } = loadSet(dir);
	const props = new Map([['small', [
		{ id: 'img-1', model: 'small', alt: 'abc', seconds: 2 },
		{ id: 'img-2', model: 'small', alt: '', error: 'http: 500', seconds: 4 },
	]]]);
	const s = summary(images, [local], props, new Map([['small', 'Is Ollama running?']]), '2026-12-09T00:00:00Z');
	assert.match(s, /images: 3  models: small=ollama:qwen2\.5vl:3b/);
	assert.match(s, /small: 1\/3 with alt text, 1 errors, 0 empty, 1 not run; median 3\.0 s per image, median 3 chars; STOPPED: Is Ollama running\?/);
	assert.match(s, /quality: NOT RATED/);
});

test('the command: the real describer stops cleanly when no model is running; runs end to end with one', async () => {
	const dir = three();
	const models = join(dir, 'models.json');
	writeFileSync(models, JSON.stringify([local, { label: 'big', model: 'qwen2.5vl:7b' }]));
	const out = join(dir, 'out');
	const lines: string[] = [];
	const down = join(dir, 'down.json');
	writeFileSync(down, JSON.stringify([{ ...local, endpoint: 'http://127.0.0.1:9' }]));
	assert.equal(await main(['--set', dir, '--models', down, '--out', join(dir, 'out-down')], { log: l => lines.push(l), env: {} }), 1);
	assert.match(lines.join('\n'), /small: 0\/3 with alt text, 0 errors, 0 empty, 3 not run; STOPPED: Could not reach Ollama at http:\/\/127\.0\.0\.1:9/);
	lines.length = 0;
	const code = await main(['--set', dir, '--models', models, '--out', out, '--only', 'big'], {
		log: l => lines.push(l), env: {}, describerFor: s => async (_c, img) => `${s.model} sees ${img.resourceId}`, now: () => 'T',
	});
	assert.equal(code, 0);
	const text = lines.join('\n');
	assert.match(text, /joplin-ai-alt-text eval  T\nimages: 3  models: big=ollama:qwen2\.5vl:7b\nbig: 3\/3 with alt text/);
	assert.match(text, /rating sheet: 3 row\(s\)/);
	assert.equal(readFileSync(join(out, 'rating-key.csv'), 'utf8').trim().split('\n').length, 4);
	assert.equal(await main(['--set', dir], { log: () => {}, env: {} }), 2);
	assert.equal(await main(['--set', dir, '--models', models, '--only', 'nope'], { log: () => {}, env: {} }), 2);
});

test('dry run: the exact prompts per image, models checked, nothing sent or written', async () => {
	const dir = three();
	const { images } = loadSet(dir);
	const models = [local, { label: 'big', model: 'qwen2.5vl:7b' }, { label: 'short-fr', model: 'm', maxChars: 80, language: 'fr' }, { label: 'cloud', provider: 'openai' as const, model: 'vis' }];
	const { text, problems } = dryRun(images, models, {});
	assert.equal(problems, 2); // cloud: remote without the opt-in, and no key
	assert.match(text, /^joplin-ai-alt-text eval DRY RUN: nothing is sent, nothing is written\nimages: 3  models: 4/);
	assert.match(text, /model small: ollama qwen2\.5vl:3b at http:\/\/localhost:11434 \(on this computer\), max 250 chars, language en - ok/);
	assert.match(text, /model cloud: openai vis at https:\/\/api\.openai\.com\/v1 \(REMOTE\).* - CANNOT RUN: .*not on this computer/);
	// one system prompt per distinct limit + language, shared by the models that use it
	assert.equal(text.match(/--- system prompt for /g)!.length, 2);
	assert.match(text, /--- system prompt for small, big, cloud ---\nYou write alt text[\s\S]*at most 250 characters/);
	assert.match(text, /--- system prompt for short-fr ---[\s\S]*at most 80 characters[\s\S]*French/);
	assert.match(text, /--- img-2 \(b\.jpg, 1024x300\) ---\n<note_context>\nNote title: Work\nText around the image: Q3 plan, "draft", v2\n<\/note_context>/);
	const lines: string[] = [];
	const modelsFile = join(dir, 'models.json');
	writeFileSync(modelsFile, JSON.stringify([local]));
	let called = false;
	const code = await main(['--set', dir, '--models', modelsFile, '--out', join(dir, 'out'), '--dry-run'], {
		log: l => lines.push(l), env: {}, describerFor: () => async () => { called = true; return 'x'; },
	});
	assert.equal(code, 0);
	assert.equal(called, false);
	assert.equal(existsSync(join(dir, 'out')), false);
	assert.equal(lines.join('\n').match(/^--- img-\d/gm)!.length, 3);
});

test('checkModels: Ollama models are asked first; others are said to be unchecked; unusable settings are left alone', async () => {
	const asked: string[] = [];
	const checks = await checkModels(
		[local, { label: 'text', model: 'llama3.2' }, { label: 'lm', provider: 'openai', endpoint: 'http://localhost:1234/v1', model: 'v' }, { label: 'cloud', provider: 'openai', model: 'vis' }],
		{},
		async s => {
			asked.push(s.model);
			if (s.model === 'llama3.2') throw new VisionError('model', 'Ollama has the model "llama3.2", but it cannot read images (it lists: completion).');
			return `model "${s.model}" is installed and reads images`;
		},
	);
	assert.deepEqual(asked, ['qwen2.5vl:3b', 'llama3.2']);
	assert.deepEqual(checks.get('small'), { ok: true, line: 'model "qwen2.5vl:3b" is installed and reads images' });
	assert.equal(checks.get('text')!.ok, false);
	assert.match(checks.get('lm')!.line, /^not checked/);
	assert.equal(checks.has('cloud'), false); // remote without the opt-in: the settings check reports it
});

test('dry run with checks: a failed check is a problem and says why', async () => {
	const dir = three();
	const { images } = loadSet(dir);
	const checks = new Map([['small', { ok: true, line: 'reads images' }], ['text', { ok: false, line: 'cannot read images' }]]);
	const { text, problems } = dryRun(images, [local, { label: 'text', model: 'llama3.2' }], {}, checks);
	assert.equal(problems, 1);
	assert.match(text, /^joplin-ai-alt-text eval DRY RUN: no image is sent, nothing is written \(each Ollama was asked which models it has\)/);
	assert.match(text, /model small: .* - ok\n  check: reads images\n/);
	assert.match(text, /model text: .* - ok\n  check: CANNOT RUN: cannot read images\n/);
	const modelsFile = join(dir, 'models.json');
	writeFileSync(modelsFile, JSON.stringify([local, { label: 'text', model: 'llama3.2' }]));
	const lines: string[] = [];
	const code = await main(['--set', dir, '--models', modelsFile, '--out', join(dir, 'out'), '--dry-run'], {
		log: l => lines.push(l), env: {}, checkModel: async s => { if (s.model === 'llama3.2') throw new Error('cannot read images'); return 'reads images'; },
	});
	assert.equal(code, 1);
	assert.match(lines.join('\n'), /check: CANNOT RUN: cannot read images/);
	assert.equal(existsSync(join(dir, 'out')), false);
});

test('a real run: a model that fails its check is never sent an image; the others run', async () => {
	const dir = three();
	const modelsFile = join(dir, 'models.json');
	writeFileSync(modelsFile, JSON.stringify([{ label: 'text', model: 'llama3.2' }, local]));
	const described: string[] = [];
	const lines: string[] = [];
	const out = join(dir, 'out');
	const code = await main(['--set', dir, '--models', modelsFile, '--out', out], {
		log: l => lines.push(l), env: {}, now: () => 'T',
		checkModel: async s => { if (s.model === 'llama3.2') throw new Error('Ollama has the model "llama3.2", but it cannot read images (it lists: completion).'); return `model "${s.model}" is installed and reads images`; },
		describerFor: s => async (_c, img) => { described.push(`${s.model}/${img.resourceId}`); return 'alt'; },
	});
	assert.equal(code, 1);
	assert.deepEqual(described, ['qwen2.5vl:3b/img-1', 'qwen2.5vl:3b/img-2', 'qwen2.5vl:3b/img-3']);
	const text = lines.join('\n');
	assert.match(text, /^check text: Ollama has the model "llama3\.2", but it cannot read images/m);
	assert.match(text, /^check small: model "qwen2\.5vl:3b" is installed and reads images$/m);
	assert.match(text, /text: 0\/3 with alt text, 0 errors, 0 empty, 3 not run; STOPPED: Ollama has the model "llama3\.2", but it cannot read images/);
	assert.match(text, /small: 3\/3 with alt text/);
	assert.equal(existsSync(proposalsFile(out, 'text')), false);
});

test('a real run against a mock Ollama with a text-only model: the default check stops it before any image', async () => {
	const urls: string[] = [];
	const server = createServer((req, res) => {
		urls.push(`${req.method} ${req.url}`);
		req.resume();
		req.on('end', () => {
			res.writeHead(200, { 'Content-Type': 'application/json' });
			res.end(JSON.stringify(req.url === '/api/tags' ? { models: [{ name: 'llama3.2:latest' }] } : req.url === '/api/show' ? { capabilities: ['completion', 'tools'] } : { message: { content: 'should never be asked' } }));
		});
	});
	await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
	try {
		const dir = three();
		const modelsFile = join(dir, 'models.json');
		writeFileSync(modelsFile, JSON.stringify([{ label: 'text', model: 'llama3.2', endpoint: `http://127.0.0.1:${(server.address() as AddressInfo).port}` }]));
		const lines: string[] = [];
		const code = await main(['--set', dir, '--models', modelsFile, '--out', join(dir, 'out')], { log: l => lines.push(l), env: {}, now: () => 'T' });
		assert.equal(code, 1);
		assert.deepEqual(urls, ['GET /api/tags', 'POST /api/show']); // never /api/chat
		assert.match(lines.join('\n'), /STOPPED: Ollama has the model "llama3\.2", but it cannot read images \(it lists: completion, tools\)/);
		assert.match(readFileSync(join(dir, 'out', 'rating-sheet.csv'), 'utf8'), /^row,image,/);
	} finally {
		server.close();
	}
});

test('power: the dry run prints the line under its header, as a warning, not a problem', async () => {
	const dir = three();
	const modelsFile = join(dir, 'models.json');
	writeFileSync(modelsFile, JSON.stringify([local]));
	const lines: string[] = [];
	const code = await main(['--set', dir, '--models', modelsFile, '--out', join(dir, 'out'), '--dry-run'], {
		log: l => lines.push(l), env: {}, describerFor: () => async () => 'x', power: () => 'power: ON BATTERY (65%), Low Power Mode ON - speeds ...',
	});
	assert.equal(code, 0);
	assert.match(lines.join('\n'), /^joplin-ai-alt-text eval DRY RUN: .*\nimages: 3  models: 1\npower: ON BATTERY \(65%\), Low Power Mode ON/);
});

test('power: a real run reads it at the start and the end; one line when they agree, both when not', async () => {
	const dir = three();
	const modelsFile = join(dir, 'models.json');
	writeFileSync(modelsFile, JSON.stringify([local]));
	const run = async (readings: string[]) => {
		const lines: string[] = [];
		let i = 0;
		await main(['--set', dir, '--models', modelsFile, '--out', join(dir, `out-${readings.length}-${readings[1]?.length}`)], {
			log: l => lines.push(l), env: {}, describerFor: () => echo, now: () => 'T', power: () => readings[i++],
		});
		assert.equal(i, 2); // asked once before the first image, once after the last
		return lines.join('\n');
	};
	const same = await run(['power: plugged in, Low Power Mode off', 'power: plugged in, Low Power Mode off']);
	assert.match(same, /images: 3  models: small=ollama:qwen2\.5vl:3b\npower: plugged in, Low Power Mode off\nsmall: 3\/3/);
	const changed = await run(['power: plugged in, Low Power Mode off', 'power: ON BATTERY (90%), Low Power Mode off - x']);
	assert.match(changed, /\npower at start: plugged in, Low Power Mode off\npower at end: ON BATTERY \(90%\), Low Power Mode off - x\nsmall: 3\/3/);
});

test('power: without a power check (tests, other callers) the summary has no power line', () => {
	const dir = three();
	const { images } = loadSet(dir);
	const s = summary(images, [local], new Map([['small', []]]), new Map(), 'T');
	assert.doesNotMatch(s, /power/);
	assert.match(summary(images, [local], new Map([['small', []]]), new Map(), 'T', { start: 'power: plugged in, Low Power Mode off' }), /\npower: plugged in, Low Power Mode off\n/);
});
