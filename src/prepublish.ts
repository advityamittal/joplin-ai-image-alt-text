// v0.26.0: one command to run right before `npm publish` (and run by it, as "prepublishOnly").
// It answers, from the files about to be published and from the two places the store reads:
//   1. the package passes the store's own rules (storeRules.ts);
//   2. publish/ holds exactly the .jpl + .json the build just made for THIS version: the store
//      reads the first .jpl and the first .json it finds there, the .jpl's own manifest.json must
//      carry the same version, and the .json's _publish_hash must be the .jpl's sha256;
//   3. npm: the name is free (first publish) or ours, and this version isn't published yet (npm
//      refuses a version twice; the store pins the repository of the first publish);
//   4. the store catalogue (joplin/plugins manifests.json): our plugin id is free, or already
//      belongs to this npm package (an id held by another package is refused by the store).
// It also prints how many catalogue plugins mention alt text / captions / image descriptions,
// since the store gap is the reason to publish now. Network reads only; nothing is written.
// Why a tool and not a habit: until now each pre-publish check was redone by hand (12-13, three
// times). Design decision, 2026-12-14; reversible (remove "prepublishOnly" from package.json).
import { createHash } from 'node:crypto';
import { chmodSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { create, list } from 'tar';
import { storeProblems } from './storeRules.ts';

type Json = Record<string, unknown>;
export type Fetcher = (url: string) => Promise<{ status: number; json: () => Promise<unknown> }>;

export const REGISTRY = 'https://registry.npmjs.org/';
export const CATALOGUE = 'https://raw.githubusercontent.com/joplin/plugins/master/manifests.json';
const GAP_WORDS = /\balt[- ]?text\b|\bcaption|\bimage descri|\bdescribe[sd]? (the )?images?\b/i;

export interface PublishFolder { jpl: string[]; json: string[] }

/** Problems with publish/ for this version (the files the store will actually read). */
export async function publishProblems(dir: string, version: string, readJpl = jplManifest): Promise<string[]> {
	let names: string[];
	try {
		names = readdirSync(dir).sort();
	} catch {
		return [`${dir}/ is missing: run npm run dist first`];
	}
	const jpl = names.filter(n => n.endsWith('.jpl'));
	const json = names.filter(n => n.endsWith('.json'));
	const out: string[] = [];
	if (jpl.length !== 1) out.push(`${dir}/ holds ${jpl.length} .jpl files; the store reads only the first, so keep exactly one`);
	if (json.length !== 1) out.push(`${dir}/ holds ${json.length} .json files; the store reads only the first, so keep exactly one`);
	if (out.length) return out;
	const jplPath = join(dir, jpl[0]);
	const meta = JSON.parse(readFileSync(join(dir, json[0]), 'utf8')) as Json;
	if (meta.version !== version) out.push(`${json[0]} is version ${String(meta.version)}, package is ${version}: run npm run dist`);
	const sha = createHash('sha256').update(readFileSync(jplPath)).digest('hex');
	if (meta._publish_hash !== `sha256:${sha}`) out.push(`${json[0]}'s _publish_hash is not the sha256 of ${jpl[0]}: run npm run dist`);
	const inner = await readJpl(jplPath);
	if (!inner) out.push(`${jpl[0]} has no manifest.json inside`);
	else if (inner.version !== version) out.push(`${jpl[0]} contains version ${String(inner.version)}, package is ${version}: run npm run dist`);
	else if (inner.id !== meta.id) out.push(`${jpl[0]}'s manifest id ${String(inner.id)} != ${json[0]}'s ${String(meta.id)}`);
	return out;
}

/** Every .jpl entry gets this time stamp, so the archive doesn't change with the build time. */
export const JPL_MTIME = new Date('2000-01-01T00:00:00Z');

/** Packs the files in `dir` into the .jpl at `file`: sorted names, mode 0644, fixed time stamp.
 * The same files always give the same bytes, so the same code gives the same _publish_hash on
 * any machine (a published .jpl can be checked against a build of its tag). */
export async function packJpl(dir: string, file: string): Promise<void> {
	const names = readdirSync(dir).sort();
	for (const name of names) {
		if (!statSync(join(dir, name)).isFile()) throw new Error(`${dir}/${name} is not a file`);
		chmodSync(join(dir, name), 0o644);
	}
	await create({ file, cwd: dir, portable: true, strict: true, mtime: JPL_MTIME }, names);
}

/** The manifest.json inside a .jpl (a tar archive), or null. */
export async function jplManifest(path: string): Promise<Json | null> {
	let text: string | null = null;
	await list({
		file: path,
		onEntry: async (entry) => {
			if (entry.path.replace(/^\.\//, '') === 'manifest.json') text = await entry.text();
		},
	});
	return text ? JSON.parse(text) as Json : null;
}

export interface NpmState { line: string; problems: string[] }

/** What npm says about the name: free, or ours with this version not yet published. */
export async function npmState(name: string, version: string, repoUrl: string, fetcher: Fetcher): Promise<NpmState> {
	const res = await fetcher(REGISTRY + name.replace('/', '%2F'));
	if (res.status === 404) return { line: `npm: ${name} is free (first publish)`, problems: [] };
	if (res.status !== 200) return { line: `npm: unexpected HTTP ${res.status}`, problems: [`npm registry answered HTTP ${res.status} for ${name}`] };
	const doc = await res.json() as Json;
	const versions = Object.keys((doc.versions as Json | undefined) ?? {});
	const latest = String(((doc['dist-tags'] as Json | undefined) ?? {}).latest ?? '');
	const problems: string[] = [];
	if (versions.includes(version)) problems.push(`npm already has ${name}@${version}: bump the version`);
	const repo = (doc.repository as Json | undefined)?.url;
	const norm = (u: unknown) => String(u ?? '').toLowerCase().replace(/^git\+/, '').replace(/\.git$/, '').replace(/\/$/, '');
	if (repo && norm(repo) !== norm(repoUrl)) {
		problems.push(`npm's ${name} points at ${String(repo)}, not ${repoUrl}: the name belongs to someone else, or the repository moved`);
	}
	return { line: `npm: ${name} exists (latest ${latest || '?'}, ${versions.length} versions)`, problems };
}

export interface CatalogueState { line: string; gapLine: string; problems: string[] }

export async function catalogueState(id: string, npmName: string, fetcher: Fetcher): Promise<CatalogueState> {
	const res = await fetcher(CATALOGUE);
	if (res.status !== 200) {
		return { line: `store catalogue: HTTP ${res.status}`, gapLine: 'store gap: UNCHECKED', problems: [`store catalogue answered HTTP ${res.status}`] };
	}
	const all = await res.json() as Record<string, Json>;
	const entries = Object.values(all);
	const ours = all[id];
	const problems: string[] = [];
	let line: string;
	if (!ours) line = `store catalogue: ${entries.length} plugins; id ${id} is free`;
	else if (ours._npm_package_name === npmName) line = `store catalogue: ${entries.length} plugins; id ${id} is ours (listed ${String(ours.version)})`;
	else {
		line = `store catalogue: ${entries.length} plugins; id ${id} is TAKEN by ${String(ours._npm_package_name)}`;
		problems.push(`plugin id ${id} already belongs to npm package ${String(ours._npm_package_name)}: the store refuses a second package with it`);
	}
	const similar = entries.filter(e => e.id !== id && GAP_WORDS.test(`${String(e.name ?? '')} ${String(e.description ?? '')}`));
	const gapLine = similar.length
		? `store gap: ${similar.length} other plugin(s) mention alt text / captions / image descriptions: ${similar.map(e => String(e.name)).join(', ')}`
		: 'store gap: no other plugin mentions alt text, captions or image descriptions';
	return { line, gapLine, problems };
}

const defaultFetcher: Fetcher = async (url) => {
	const r = await fetch(url, { headers: { 'user-agent': 'joplin-plugin-ai-alt-text prepublish-check' } });
	return { status: r.status, json: () => r.json() };
};

/** Runs every check; returns [printed lines, exit code]. */
export async function prepublishCheck(root: string, opts: { offline?: boolean; fetcher?: Fetcher } = {}): Promise<[string[], number]> {
	const read = (p: string) => JSON.parse(readFileSync(join(root, p), 'utf8')) as Json;
	const pkg = read('package.json'), lock = read('package-lock.json'), manifest = read('src/manifest.json');
	const version = String(pkg.version), name = String(pkg.name);
	const lines = [`prepublish-check ${name}@${version} (plugin id ${String(manifest.id)})`];
	const problems = [...storeProblems(pkg, lock, manifest)];
	lines.push(problems.length ? 'store rules: FAILED' : 'store rules: OK');
	const pub = await publishProblems(join(root, 'publish'), version);
	lines.push(pub.length ? 'publish/: FAILED' : 'publish/: OK (one .jpl + .json of this version, hash matches)');
	problems.push(...pub);
	if (opts.offline) {
		lines.push('npm + store catalogue: skipped (--offline)');
	} else {
		const fetcher = opts.fetcher ?? defaultFetcher;
		try {
			const n = await npmState(name, version, String(manifest.repository_url ?? ''), fetcher);
			lines.push(n.line);
			problems.push(...n.problems);
		} catch (e) {
			lines.push('npm: UNCHECKED'); problems.push(`npm registry unreachable: ${(e as Error).message}`);
		}
		try {
			const c = await catalogueState(String(manifest.id), name, fetcher);
			lines.push(c.line, c.gapLine);
			problems.push(...c.problems);
		} catch (e) {
			lines.push('store catalogue: UNCHECKED'); problems.push(`store catalogue unreachable: ${(e as Error).message}`);
		}
	}
	for (const p of problems) lines.push(`  PROBLEM: ${p}`);
	lines.push(problems.length ? `NOT READY: ${problems.length} problem(s); npm publish stops here` : 'READY to publish');
	return [lines, problems.length ? 1 : 0];
}

if (import.meta.url === `file://${process.argv[1]}`) {
	const [lines, code] = await prepublishCheck(process.cwd(), { offline: process.argv.includes('--offline') });
	console.info(lines.join('\n'));
	process.exitCode = code;
}
