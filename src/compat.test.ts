// Version checks and Joplin's API proxy: on desktop every `joplin.x.y` looks present, so the
// plugin must not rely on `if (!api.ai?.search)`. These tests run the plugin's code through a
// stand-in that behaves like that proxy (fakeJoplin({ proxy: true })).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fakeJoplin } from './fakeJoplin.ts';
import { aiSearchProblem, appVersion, compareVersions, isMissingApiError } from './compat.ts';
import { notify } from './progress.ts';
import { runSearchCheck, runSearchCheckCommand, parseQueries } from './searchCheck.ts';

const id = (c: string) => c.repeat(32);
const [LAKE, WORK] = [id('1'), id('2')];
const index = [
	{ noteId: LAKE, chunkIndex: 0, chunkText: 'Lake trip. A misty lake at dawn' },
	{ noteId: WORK, chunkIndex: 0, chunkText: 'Planning. Q3 roadmap' },
];
const notes = [{ id: LAKE, title: 'Lake trip', body: 'Day 1' }, { id: WORK, title: 'Planning', body: 'Q3' }];

test('compareVersions: numeric parts, missing parts count as 0', () => {
	assert.equal(compareVersions('3.7.3', '3.7.3'), 0);
	assert.equal(compareVersions('3.7.24', '3.7.3'), 1);
	assert.equal(compareVersions('3.6.16', '3.7.3'), -1);
	assert.equal(compareVersions('3.10.0', '3.9.9'), 1);
	assert.equal(compareVersions('3.7', '3.7.0'), 0);
	assert.equal(compareVersions('3.2', '3.1.18'), 1);
});

test('the proxy stand-in behaves like Joplin desktop: missing APIs look present, calls reject', async () => {
	const { api } = fakeJoplin({ proxy: true, version: '3.1.24', missing: ['views.dialogs.showToast', 'ai'] });
	assert.equal(typeof api.views.dialogs.showToast, 'function');
	assert.ok(api.ai?.search, 'a plain truthiness check cannot see that ai is missing');
	await assert.rejects(api.ai!.search({ query: { text: 'x' } }), /^Error: Property or method "ai" does not exist in "ai\.search"$/);
	await assert.rejects(api.views.dialogs.showToast!({ message: 'x' }), e => isMissingApiError(e));
	assert.equal(await appVersion(api), '3.1.24');
});

test('isMissingApiError: only Joplin\'s own "does not exist" text', () => {
	assert.ok(isMissingApiError(new Error('Property or method "getIndexStatus" does not exist in "ai.getIndexStatus"')));
	assert.ok(!isMissingApiError(new Error('fetch failed')));
	assert.ok(!isMissingApiError('Property or method'));
});

test('appVersion: null when Joplin cannot say', async () => {
	assert.equal(await appVersion(fakeJoplin().api), null);
	const broken = fakeJoplin({ version: '3.7.24' });
	broken.api.versionInfo = async () => { throw new Error('nope'); };
	assert.equal(await appVersion(broken.api), null);
});

test('toasts on a Joplin without them (3.1 through the proxy): no toast, no error', async () => {
	const { api, state } = fakeJoplin({ proxy: true, version: '3.1.24', missing: ['views.dialogs.showToast'] });
	await notify(api, 'Scanning 500 notes');
	assert.deepEqual(state.toasts, []);
});

test('search check on Joplin 3.6 (no ai.search) through the proxy: plain message, nothing saved', async () => {
	const { api, state } = fakeJoplin({ proxy: true, version: '3.6.16', notes, note: { id: 'q', title: 'Q', body: `[Lake](:/${LAKE}) misty lake` } });
	const out = await runSearchCheckCommand(api);
	assert.match(out.message, /This Joplin \(3\.6\.16\) has no semantic search for plugins \(needs Joplin 3\.7\.3 or later/);
	assert.match(out.message, /Nothing was saved/);
	assert.equal(out.path, undefined);
	assert.equal(state.files.size, 0);
	assert.equal(await aiSearchProblem(api), 'This Joplin (3.6.16) has no semantic search for plugins (needs Joplin 3.7.3 or later on desktop, with AI features and the embeddings indexer turned on). Nothing was saved.');
});

test('search check when the version is unknown and ai is missing: Joplin\'s error becomes the plain message', async () => {
	const { api, state } = fakeJoplin({ proxy: true, notes, note: { id: 'q', title: 'Q', body: `[Lake](:/${LAKE}) misty lake` } });
	const out = await runSearchCheckCommand(api);
	assert.match(out.message, /has no semantic search for plugins \(needs Joplin 3\.7\.3 or later.*Nothing was saved\.$/);
	assert.equal(state.files.size, 0);
});

test('search check on 3.7.4 (search, but no getEmbeddings/getIndexStatus) through the proxy: runs, index unknown, said so', async () => {
	const { api, state } = fakeJoplin({ proxy: true, version: '3.7.4', notes, searchIndex: index, missing: ['ai.getEmbeddings', 'ai.getIndexStatus'], note: { id: 'q', title: 'Q', body: `[Lake](:/${LAKE}) misty lake at dawn` } });
	const out = await runSearchCheckCommand(api, () => 'T0');
	assert.equal(out.run!.index, null);
	assert.deepEqual(out.run!.rows.map(r => [r.rank, r.inIndex, r.error]), [[1, null, undefined]]);
	assert.match(out.message, /index status: unknown \(this Joplin has no joplin\.ai\.getIndexStatus, which came in 3\.7\.8\)/);
	assert.equal(state.embeddingCalls.length, 0);
	assert.equal(state.files.size, 1);
});

test('search check on 3.7.24 through the proxy: same result as without the proxy', async () => {
	const items = parseQueries(`[Lake](:/${LAKE}) misty lake at dawn`).items;
	const plain = await runSearchCheck(fakeJoplin({ notes, searchIndex: index }).api, items, 'normal', 5, () => 'T');
	const proxied = await runSearchCheck(fakeJoplin({ proxy: true, version: '3.7.24', notes, searchIndex: index }).api, items, 'normal', 5, () => 'T');
	assert.deepEqual(proxied, plain);
	assert.equal(proxied.index?.state, 'ready');
});
