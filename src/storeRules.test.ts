// v0.25.0: the package as it stands passes the checks Joplin's plugin store runs on an npm
// package, and each check catches the mistake it is for (storeRules.ts has the sources).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { STORE_CATEGORIES, normalizeRepoUrl, storeProblems } from './storeRules.ts';

const root = (p: string) => fileURLToPath(new URL(`../${p}`, import.meta.url));
const readJson = (p: string) => JSON.parse(readFileSync(root(p), 'utf8')) as Record<string, unknown>;
const pkg = readJson('package.json');
const lock = readJson('package-lock.json');
const manifest = readJson('src/manifest.json');

const copy = <T>(o: T): T => JSON.parse(JSON.stringify(o)) as T;
const problemsWith = (edit: (p: Record<string, unknown>, l: Record<string, unknown>, m: Record<string, unknown>) => void) => {
	const p = copy(pkg), l = copy(lock), m = copy(manifest);
	edit(p, l, m);
	return storeProblems(p, l, m);
};

test('the real package.json, package-lock.json and src/manifest.json pass every store check', () => {
	assert.deepEqual(storeProblems(pkg, lock, manifest), []);
});

test('a version bumped in one file only is caught', () => {
	assert.match(problemsWith((p) => { p.version = '9.9.9'; }).join('\n'), /package\.json version 9\.9\.9 != manifest version/);
	assert.match(problemsWith((_p, l) => { l.version = '9.9.9'; }).join('\n'), /package-lock\.json version/);
	assert.match(problemsWith((_p, l) => { ((l.packages as Record<string, Record<string, unknown>>)[''] ).version = '9.9.9'; }).join('\n'), /package-lock\.json version/);
});

test('npm discovery: name prefix, keyword, not private, publish/ files', () => {
	assert.match(problemsWith((p) => { p.name = 'ai-alt-text'; }).join('\n'), /name must start with "joplin-plugin"/);
	assert.deepEqual(problemsWith((p) => { p.name = '@someone/joplin-plugin-ai-alt-text'; }), []);
	assert.match(problemsWith((p) => { p.keywords = ['joplin']; }).join('\n'), /keywords must include "joplin-plugin"/);
	assert.match(problemsWith((p) => { p.private = true; }).join('\n'), /private/);
	assert.match(problemsWith((p) => { p.files = ['publish/*.json']; }).join('\n'), /leaves out publish\/\*\.jpl/);
	assert.match(problemsWith((p) => { p.files = ['publish/*.jpl']; }).join('\n'), /leaves out publish\/\*\.json/);
});

test('manifest id and version follow the store\'s patterns', () => {
	assert.match(problemsWith((_p, _l, m) => { m.id = 'ai.alt.text'; }).join('\n'), /shorter than 16/);
	assert.match(problemsWith((_p, _l, m) => { m.id = 'io.github.someone.alt text'; }).join('\n'), /characters other than/);
	assert.match(problemsWith((_p, _l, m) => { m.id = 'io.github.someone.alt-'; }).join('\n'), /end with a number or letter/);
	assert.match(problemsWith((p, l, m) => {
		p.version = l.version = m.version = '0.25.0-';
		((l.packages as Record<string, Record<string, unknown>>)['']).version = '0.25.0-';
	}).join('\n'), /doesn't match the store's pattern/);
});

test('fields only the store may set, required fields, platforms, categories', () => {
	assert.match(problemsWith((_p, _l, m) => { m._recommended = true; }).join('\n'), /_recommended, which only the store may set/);
	assert.match(problemsWith((_p, _l, m) => { m._npm_package_name = 'x'; }).join('\n'), /_npm_package_name/);
	assert.match(problemsWith((_p, _l, m) => { delete m.app_min_version; }).join('\n'), /app_min_version is missing/);
	assert.match(problemsWith((_p, _l, m) => { m.manifest_version = '1'; }).join('\n'), /manifest_version is missing or not a number/);
	assert.match(problemsWith((_p, _l, m) => { m.platforms = 'desktop'; }).join('\n'), /platforms must be a string array/);
	assert.match(problemsWith((_p, _l, m) => { m.categories = ['ai']; }).join('\n'), /category "ai" is not one the store knows/);
	for (const c of manifest.categories as string[]) assert.ok(STORE_CATEGORIES.includes(c), c);
});

test('repository_url: required, and the same repository as package.json (the store pins the first one)', () => {
	assert.match(problemsWith((_p, _l, m) => { m.repository_url = ' '; }).join('\n'), /repository_url is empty/);
	assert.match(problemsWith((_p, _l, m) => { m.repository_url = 'https://github.com/someone/other'; }).join('\n'), /different repositories/);
	assert.equal(normalizeRepoUrl('git+https://github.com/A/B.git'), normalizeRepoUrl('https://www.github.com/a/b/'));
});
