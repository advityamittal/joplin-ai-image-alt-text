// Builds the plugin: bundles src/index.ts into dist/index.js, copies the manifest, and packs
// dist/ into publish/<id>.jpl (a tar archive, as Joplin's plugin template makes it) with
// publish/<id>.json beside it (the manifest plus the archive's sha256).
import { build } from 'esbuild';
import { create } from 'tar';
import { createHash } from 'node:crypto';
import { cpSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';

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
await create({ file: jpl, cwd: 'dist', portable: true, strict: true }, readdirSync('dist').sort());
const sha = createHash('sha256').update(readFileSync(jpl)).digest('hex');
writeFileSync(`publish/${manifest.id}.json`, JSON.stringify({ ...manifest, _publish_hash: `sha256:${sha}` }, null, '\t'));
console.info(`Built ${jpl} (${readFileSync(jpl).length} bytes)`);
