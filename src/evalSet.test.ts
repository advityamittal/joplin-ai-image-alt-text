// Exporting the eval image set from the search-check query note, against the in-memory Joplin.
// Plumbing only: fake images, no model. The last test checks that the eval runner's own loadSet
// accepts an exported folder written to disk.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fakeJoplin, type FakeNote } from './fakeJoplin.ts';
import { exportEvalSet, exportMessage, imageId, runExportEvalSetCommand } from './evalSet.ts';
import { loadSet } from './eval/run.ts';

const id = (c: string) => c.repeat(32);
const [LAKE, WORK, GONE, PLAIN] = [id('1'), id('2'), id('3'), id('4')];
const [A, B, C, D, E] = ['a', 'b', 'c', 'd', 'e'].map(id);
const jpg = (rid: string, title = `${rid.slice(0, 3)}.jpg`) => ({ id: rid, title, mime: 'image/jpeg' });

const notes = (): FakeNote[] => [
	{ id: LAKE, title: 'Lake trip', body: `We hiked up at dawn.\n![](:/${A})\nThe water was still.\n![A red canoe on the shore](:/${B})\n![](:/${A})` },
	{ id: WORK, title: 'Planning', body: `Q3 roadmap from the whiteboard:\n![IMG_2041.JPG](:/${C})\n![](:/${D})\n![diagram](:/${E})` },
	{ id: PLAIN, title: 'Plain', body: 'no images' },
];
const queries = [
	'# Search check queries',
	`[Lake](:/${LAKE}) misty lake at dawn`,
	`[Planning](:/${WORK}) whiteboard with the Q3 roadmap`,
	`[Lake](:/${LAKE}) still water`,
	`${GONE} a note that was deleted`,
	`${PLAIN} nothing to see`,
	'a line with no link',
].join('\n');

function profile(extra: Record<string, unknown> = {}) {
	return fakeJoplin({
		notes: notes(),
		resources: { [A]: jpg(A), [B]: jpg(B), [C]: jpg(C, 'IMG_2041.JPG'), [D]: jpg(D), [E]: { id: E, title: 'diagram.svg', mime: 'image/svg+xml' } },
		imageSize: { [A]: { width: 4000, height: 3000 } },
		...extra,
	});
}

test('one row per image that needs alt text; first query line per note; skips counted; no note changed, no model', async () => {
	const { api, state } = profile();
	const written = new Map<string, string | Uint8Array>();
	const r = await exportEvalSet(api, queries, '/out/set', async (p, data) => { written.set(p, data); });
	assert.deepEqual(r.rows.map(x => [x.id, x.file, x.noteTitle, x.query, x.noteId]), [
		['img-001', 'img-001.jpg', 'Lake trip', 'misty lake at dawn', LAKE],
		['img-002', 'img-002.jpg', 'Planning', 'whiteboard with the Q3 roadmap', WORK],
		['img-003', 'img-003.jpg', 'Planning', 'whiteboard with the Q3 roadmap', WORK],
	]);
	assert.equal(r.rows[0].textAround, 'We hiked up at dawn. The water was still.');
	assert.equal(r.notes, 2);
	assert.equal(r.extraQueries, 1);
	assert.deepEqual(r.problems, ['line 7: needs exactly one note link or note id (found 0)']);
	assert.deepEqual(r.skipped.map(s => s.reason).sort(), ['has alt text', 'not a supported image', 'same image already in the set', 'target note not found']);
	// shrunk like the plugin shrinks images before sending them (default 1024 px)
	assert.equal(new TextDecoder().decode(written.get('/out/set/img-001.jpg') as Uint8Array), 'JPEG 1024x768');
	const lines = (written.get('/out/set/set.jsonl') as string).trim().split('\n').map(l => JSON.parse(l));
	assert.deepEqual(lines, r.rows);
	assert.equal(written.size, 4);
	assert.equal(state.puts.length, 0);
	assert.equal(imageId(12), 'img-012');
});

test('the message: counts, skips, privacy, the next command; nothing written when there is nothing to export', async () => {
	const { api } = profile({ settings: { 'aiAltText.maxImageSide': 2048 } });
	const r = await exportEvalSet(api, queries, '/out/set', async () => {});
	const m = exportMessage(r);
	assert.match(m, /^Exported 3 image\(s\) from 2 note\(s\) to \/out\/set\n/);
	assert.match(m, /Skipped: .*1 has alt text/);
	assert.match(m, /1 more query line\(s\) name a note already in the set/);
	assert.match(m, /stays on this computer/);
	assert.match(m, /npm run eval -- --set "\/out\/set" --models \.\/models\.json --dry-run --max-side 2048$/);
	let writes = 0;
	const none = await exportEvalSet(api, `${PLAIN} nothing`, '/out/none', async () => { writes++; });
	assert.equal(writes, 0);
	assert.match(exportMessage(none), /^No images to export/);
});

test('the command: from the open note to a new folder in the data folder', async () => {
	const { api, state } = profile();
	state.note = { id: 'q', title: 'Search check', body: queries };
	const r = await runExportEvalSetCommand(api, () => '2026-12-09T23:30:00.000Z');
	const dir = '/plugin-data/eval-set-2026-12-09T23-30-00-000Z';
	assert.equal(r.result!.dir, dir);
	assert.ok(state.files.has(`${dir}/img-003.jpg`) && state.files.has(`${dir}/set.jsonl`));
	assert.match(r.message, /^Exported 3 image\(s\)/);
	assert.match((await runExportEvalSetCommand(fakeJoplin().api)).message, /Open the note/);
	const empty = fakeJoplin({ note: { id: 'q', title: 'Q', body: 'nothing' } });
	assert.match((await runExportEvalSetCommand(empty.api)).message, /No queries found in "Q"/);
});

/** SOI, a baseline frame header with the given size, EOI: enough for jpegSize(). */
function fakeJpeg(width: number, height: number): Uint8Array {
	const sof = [0xff, 0xc0, 0x00, 0x11, 0x08, height >> 8, height & 0xff, width >> 8, width & 0xff, 0x03, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1];
	return Uint8Array.from([0xff, 0xd8, ...sof, 0xff, 0xd9]);
}

test('the eval runner accepts an exported folder as it is', async () => {
	const { api, state } = profile();
	// Real JPEG headers instead of the fake imaging's text, so the runner's JPEG check applies.
	api.imaging.toJpgFile = async (h, path) => {
		const { width, height } = await api.imaging.getSize(h);
		state.files.set(path, fakeJpeg(width, height));
	};
	const dir = join(mkdtempSync(join(tmpdir(), 'alt-export-')), 'eval-set');
	const r = await exportEvalSet(api, queries, dir, async (p, data) => {
		mkdirSync(dirname(p), { recursive: true });
		writeFileSync(p, data);
	});
	const { images, problems } = loadSet(dir);
	assert.deepEqual(problems, []);
	assert.deepEqual(images.map(i => [i.id, i.file, i.query, i.width, i.height]), [
		['img-001', 'img-001.jpg', 'misty lake at dawn', 1024, 768],
		['img-002', 'img-002.jpg', 'whiteboard with the Q3 roadmap', 100, 100],
		['img-003', 'img-003.jpg', 'whiteboard with the Q3 roadmap', 100, 100],
	]);
	assert.deepEqual(images.map(i => i.textAround), r.rows.map(x => x.textAround));
});
