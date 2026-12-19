// v0.26.0: the pre-publish check refuses each thing that would make `npm publish` or the store's
// pick-up go wrong, and passes the real files. Network answers are hand-made (no real requests).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { create, list } from 'tar';
import { CATALOGUE, JPL_MTIME, REGISTRY, catalogueState, jplManifest, npmState, packJpl, prepublishCheck, publishProblems, type Fetcher } from './prepublish.ts';

const repo = (p: string) => fileURLToPath(new URL(`../${p}`, import.meta.url));
const manifest = JSON.parse(readFileSync(repo('src/manifest.json'), 'utf8')) as Record<string, unknown>;
const pkg = JSON.parse(readFileSync(repo('package.json'), 'utf8')) as Record<string, unknown>;
const ID = String(manifest.id), VERSION = String(pkg.version), NAME = String(pkg.name);

/** A publish/ folder as scripts/build.mjs makes it, with optional edits. */
async function makePublish(dir: string, opts: { innerVersion?: string; jsonVersion?: string; badHash?: boolean; extraJpl?: boolean } = {}) {
	const dist = join(dir, 'dist'), pub = join(dir, 'publish');
	mkdirSync(dist, { recursive: true }); mkdirSync(pub, { recursive: true });
	writeFileSync(join(dist, 'index.js'), '// bundle');
	writeFileSync(join(dist, 'manifest.json'), JSON.stringify({ ...manifest, version: opts.innerVersion ?? VERSION }));
	const jpl = join(pub, `${ID}.jpl`);
	await create({ file: jpl, cwd: dist, portable: true }, ['index.js', 'manifest.json']);
	const sha = createHash('sha256').update(readFileSync(jpl)).digest('hex');
	writeFileSync(join(pub, `${ID}.json`), JSON.stringify({ ...manifest, version: opts.jsonVersion ?? VERSION, _publish_hash: `sha256:${opts.badHash ? '0'.repeat(64) : sha}` }));
	if (opts.extraJpl) copyFileSync(jpl, join(pub, 'old-0.1.0.jpl'));
	return pub;
}

const tmp = () => mkdtempSync(join(tmpdir(), 'prepublish-'));
const answer = (status: number, body: unknown = {}) => ({ status, json: async () => body });
const fetcherFor = (npm: [number, unknown?], catalogue: [number, unknown?]): Fetcher => async (url) => {
	if (url === CATALOGUE) return answer(...catalogue);
	assert.ok(url.startsWith(REGISTRY));
	return answer(...npm);
};

test('publish/ as the build makes it passes, and the .jpl manifest is read from inside the archive', async () => {
	const pub = await makePublish(tmp());
	assert.deepEqual(await publishProblems(pub, VERSION), []);
	assert.equal((await jplManifest(join(pub, `${ID}.jpl`)))?.version, VERSION);
});

test('packJpl: the same files give the same bytes, whatever their time stamps and modes', async () => {
	const pack = async (mode: number, when: Date) => {
		const dist = join(tmp(), 'dist');
		mkdirSync(dist);
		writeFileSync(join(dist, 'manifest.json'), JSON.stringify({ id: ID, version: VERSION }));
		writeFileSync(join(dist, 'index.js'), 'module.exports = {};\n');
		for (const name of ['index.js', 'manifest.json']) {
			chmodSync(join(dist, name), mode);
			utimesSync(join(dist, name), when, when);
		}
		const jpl = join(dist, '..', 'a.jpl');
		await packJpl(dist, jpl);
		return jpl;
	};
	const a = await pack(0o600, new Date('2026-01-01T00:00:00Z'));
	const b = await pack(0o664, new Date('2026-12-15T12:00:00Z'));
	assert.ok(readFileSync(a).equals(readFileSync(b)));
	const entries: string[] = [];
	await list({ file: a, onEntry: (e) => { entries.push(`${e.path} ${(e.mode ?? 0).toString(8)} ${e.mtime?.toISOString()}`); } });
	assert.deepEqual(entries, ['index.js', 'manifest.json'].map(n => `${n} 644 ${JPL_MTIME.toISOString()}`));
	assert.equal((await jplManifest(a))?.version, VERSION);
});

test('publish/ problems: stale archive, stale json, wrong hash, two archives, no folder', async () => {
	assert.match((await publishProblems(await makePublish(tmp(), { innerVersion: '0.1.0' }), VERSION)).join('\n'), /contains version 0\.1\.0/);
	assert.match((await publishProblems(await makePublish(tmp(), { jsonVersion: '0.1.0' }), VERSION)).join('\n'), /is version 0\.1\.0/);
	assert.match((await publishProblems(await makePublish(tmp(), { badHash: true }), VERSION)).join('\n'), /_publish_hash is not the sha256/);
	assert.match((await publishProblems(await makePublish(tmp(), { extraJpl: true }), VERSION)).join('\n'), /holds 2 \.jpl files/);
	assert.match((await publishProblems(join(tmp(), 'nope'), VERSION)).join('\n'), /missing: run npm run dist/);
});

test('npm: a free name passes; a published version, another repository or an odd answer are refused', async () => {
	const repoUrl = String(manifest.repository_url);
	assert.deepEqual((await npmState(NAME, VERSION, repoUrl, fetcherFor([404], [200, {}]))).problems, []);
	const ours = { 'dist-tags': { latest: '0.1.0' }, versions: { '0.1.0': {} }, repository: { url: `git+${repoUrl}.git` } };
	assert.deepEqual((await npmState(NAME, VERSION, repoUrl, fetcherFor([200, ours], [200, {}]))).problems, []);
	const already = { ...ours, versions: { [VERSION]: {} } };
	assert.match((await npmState(NAME, VERSION, repoUrl, fetcherFor([200, already], [200, {}]))).problems.join('\n'), /already has .*bump the version/);
	const theirs = { ...ours, repository: { url: 'git+https://github.com/someone/else.git' } };
	assert.match((await npmState(NAME, VERSION, repoUrl, fetcherFor([200, theirs], [200, {}]))).problems.join('\n'), /belongs to someone else/);
	assert.match((await npmState(NAME, VERSION, repoUrl, fetcherFor([500], [200, {}]))).problems.join('\n'), /HTTP 500/);
});

test('store catalogue: free id, our id, an id held by another package; the gap line', async () => {
	const other = { id: 'org.example.caption', name: 'Captioner', description: 'Writes a caption for each image' };
	const free = await catalogueState(ID, NAME, fetcherFor([404], [200, { [other.id]: other }]));
	assert.deepEqual(free.problems, []);
	assert.match(free.gapLine, /1 other plugin\(s\) mention .*Captioner/);
	const ours = await catalogueState(ID, NAME, fetcherFor([404], [200, { [ID]: { id: ID, version: '0.1.0', _npm_package_name: NAME } }]));
	assert.deepEqual(ours.problems, []);
	assert.match(ours.line, /is ours/);
	assert.match(ours.gapLine, /no other plugin/);
	const taken = await catalogueState(ID, NAME, fetcherFor([404], [200, { [ID]: { id: ID, _npm_package_name: 'joplin-plugin-someone' } }]));
	assert.match(taken.problems.join('\n'), /already belongs to npm package joplin-plugin-someone/);
});

test('the whole check: READY on the real package files, NOT READY with exit 1 on any problem', async () => {
	const root = tmp();
	mkdirSync(join(root, 'src'));
	for (const f of ['package.json', 'package-lock.json', 'src/manifest.json']) copyFileSync(repo(f), join(root, f));
	await makePublish(root);
	const [ok, okCode] = await prepublishCheck(root, { fetcher: fetcherFor([404], [200, {}]) });
	assert.equal(okCode, 0, ok.join('\n'));
	assert.match(ok.at(-1) ?? '', /READY to publish/);
	const [off, offCode] = await prepublishCheck(root, { offline: true });
	assert.equal(offCode, 0);
	assert.match(off.join('\n'), /skipped \(--offline\)/);
	const [bad, badCode] = await prepublishCheck(root, { fetcher: async () => { throw new Error('offline'); } });
	assert.equal(badCode, 1);
	assert.match(bad.join('\n'), /npm: UNCHECKED[\s\S]*store catalogue: UNCHECKED[\s\S]*NOT READY: 2 problem/);
});

test('npm publish runs the check first (prepublishOnly), after the tests and a fresh build', () => {
	const scripts = pkg.scripts as Record<string, string>;
	assert.equal(scripts['prepublish-check'], 'node src/prepublish.ts');
	assert.match(scripts.prepublishOnly, /npm test.*npm run dist.*npm run prepublish-check/);
});
