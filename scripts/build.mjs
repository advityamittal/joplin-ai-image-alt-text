// Builds the plugin: bundles src/index.ts into dist/index.js, copies the manifest, and packs
// dist/ into publish/<id>.jpl (a tar archive, as Joplin's plugin template makes it) with
// publish/<id>.json beside it (the manifest plus the archive's sha256). The .jpl is reproducible:
// packJpl fixes the order, modes and time stamps, so the same code always gives the same hash.
import { build } from 'esbuild';
import { createHash } from 'node:crypto';
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { packJpl } from '../src/prepublish.ts';

const manifest = JSON.parse(readFileSync('src/manifest.json', 'utf8'));
if (!manifest.id) throw new Error('src/manifest.json has no id');
const pkg = JSON.parse(readFileSync('package.json', 'utf8'));
if (pkg.version !== manifest.version) throw new Error(`package.json ${pkg.version} != manifest ${manifest.version}`);

rmSync('dist', { recursive: true, force: true });
rmSync('publish', { recursive: true, force: true });
mkdirSync('publish');

await build({
	entryPoints: ['src/index.ts'],
	bundle: true,
	platform: 'node',
	format: 'cjs',
	target: 'node18',
	outfile: 'dist/index.js',
	legalComments: 'none',
	logLevel: 'warning',
});
cpSync('src/manifest.json', 'dist/manifest.json');

const jpl = `publish/${manifest.id}.jpl`;
await packJpl('dist', jpl);
const sha = createHash('sha256').update(readFileSync(jpl)).digest('hex');
writeFileSync(`publish/${manifest.id}.json`, JSON.stringify({ ...manifest, _publish_hash: `sha256:${sha}` }, null, '\t'));
console.info(`Built ${jpl} (${readFileSync(jpl).length} bytes)`);
