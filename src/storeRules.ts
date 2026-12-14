// The checks Joplin's plugin store runs when it picks a plugin up from npm, written out so a
// version bump or a manifest edit can't quietly make the package unpublishable.
// Not bundled into the plugin (nothing in src/index.ts imports it); used by storeRules.test.ts.
//
// Source read: laurent22/joplin @ 24c86e8 (2026-12-13).
// - packages/plugin-repo-cli/lib/searchPlugins.ts: the store finds packages with the npm search
//   `keywords:joplin-plugin`.
// - packages/plugin-repo-cli/lib/utils.ts isJoplinPluginPackage: the keyword list must contain
//   "joplin-plugin" and the name (without an @org/ prefix) must start with "joplin-plugin".
// - packages/plugin-repo-cli/index.ts extractPluginFilesFromPackage: it runs
//   `npm install <name> --ignore-scripts` and reads the first .json and the first .jpl in the
//   package's publish/ folder; anything else in the package is ignored.
// - packages/plugin-repo-cli/lib/validateUntrustedManifest.ts: validatePluginId,
//   validatePluginVersion, validatePluginPlatforms; a plugin may not set _recommended or
//   _blocked_versions itself (the store sets _npm_package_name).
// - packages/plugin-repo-cli/lib/checkIfPluginCanBeAdded.ts: once published, an update whose
//   repository_url differs (after normalizeRepoUrl) from the first published one is refused.
// - packages/lib/services/plugins/utils/manifestFromObject.ts: manifest_version (number), id,
//   name, version and app_min_version are required when the app loads the plugin.
// - packages/lib/pluginCategories.json: the category names the store knows.

export const STORE_CATEGORIES = [
	'appearance', 'developer tools', 'productivity', 'themes', 'integrations', 'viewer', 'search',
	'tags', 'editor', 'files', 'personal knowledge management',
];

type Json = Record<string, unknown>;

// validatePluginId.ts
const idProblems = (id: unknown): string[] => {
	if (typeof id !== 'string' || !id) return ['manifest id is empty'];
	const out: string[] = [];
	if (id.length < 16) out.push('manifest id is shorter than 16 characters');
	if (id.length > 256) out.push('manifest id is longer than 256 characters');
	if (!/^[0-9a-zA-Z._-]+$/.test(id)) out.push('manifest id has characters other than 0-9a-zA-Z._-');
	if (!/^[0-9a-zA-Z]/.test(id)) out.push('manifest id must start with a number or letter');
	if (!/[0-9a-zA-Z]$/.test(id)) out.push('manifest id must end with a number or letter');
	return out;
};

// validatePluginVersion.ts
const versionProblems = (version: unknown): string[] => {
	if (typeof version !== 'string' || !version) return ['manifest version is empty'];
	if (version.length > 64) return ['manifest version is longer than 64 characters'];
	if (!/^[0-9a-zA-Z]/.test(version) || !/[0-9a-zA-Z]$/.test(version) || !/^[0-9a-zA-Z-.]+$/.test(version)) {
		return [`manifest version "${version}" doesn't match the store's pattern`];
	}
	return [];
};

// utils.ts normalizeRepoUrl
export const normalizeRepoUrl = (url: string): string => {
	if (!url) return '';
	return url.trim().toLowerCase()
		.replace(/^(git\+)?/, '') // package.json's "git+https://..." form; the store sees only the manifest
		.replace(/^(https?:\/\/)?(www\.)?github\.com\//, '')
		.replace(/\.git$/, '')
		.replace(/\/$/, '');
};

/** Every reason the store (or the app loading the package) would refuse these files; [] = none. */
export function storeProblems(pkg: Json, lock: Json, manifest: Json): string[] {
	const out: string[] = [];

	const name = typeof pkg.name === 'string' ? pkg.name : '';
	const bare = name.startsWith('@') ? name.split('/').slice(1).join('/') : name;
	if (!bare.startsWith('joplin-plugin')) out.push('package name must start with "joplin-plugin"');
	const keywords = Array.isArray(pkg.keywords) ? pkg.keywords : [];
	if (!keywords.includes('joplin-plugin')) out.push('package keywords must include "joplin-plugin"');
	if (pkg.private === true) out.push('package is private, so npm publish refuses it');

	const files = Array.isArray(pkg.files) ? pkg.files.map(String) : null;
	if (files) {
		if (!files.some(f => /^publish\/.*\.jpl$/.test(f) || f === 'publish' || f === 'publish/')) out.push('package "files" leaves out publish/*.jpl');
		if (!files.some(f => /^publish\/.*\.json$/.test(f) || f === 'publish' || f === 'publish/')) out.push('package "files" leaves out publish/*.json');
	}

	for (const field of ['id', 'name', 'version', 'app_min_version']) {
		if (typeof manifest[field] !== 'string' || !manifest[field]) out.push(`manifest ${field} is missing or not a string`);
	}
	if (typeof manifest.manifest_version !== 'number' || !manifest.manifest_version) out.push('manifest manifest_version is missing or not a number');
	out.push(...idProblems(manifest.id));
	out.push(...versionProblems(manifest.version));
	if (manifest.platforms !== undefined && (!Array.isArray(manifest.platforms) || manifest.platforms.some(p => typeof p !== 'string'))) {
		out.push('manifest platforms must be a string array');
	}
	for (const field of ['_recommended', '_blocked_versions', '_npm_package_name']) {
		if (field in manifest) out.push(`manifest sets ${field}, which only the store may set`);
	}
	const categories = Array.isArray(manifest.categories) ? manifest.categories : [];
	for (const c of categories) {
		if (!STORE_CATEGORIES.includes(String(c))) out.push(`manifest category "${String(c)}" is not one the store knows`);
	}

	if (pkg.version !== manifest.version) out.push(`package.json version ${String(pkg.version)} != manifest version ${String(manifest.version)}`);
	const lockRoot = (lock.packages as Json | undefined)?.[''] as Json | undefined;
	if (lock.version !== pkg.version || (lockRoot && lockRoot.version !== pkg.version)) {
		out.push(`package-lock.json version doesn't match package.json ${String(pkg.version)}`);
	}

	const repoUrl = typeof manifest.repository_url === 'string' ? manifest.repository_url : '';
	if (!repoUrl.trim()) {
		out.push('manifest repository_url is empty (the store pins the first published one)');
	} else {
		const pkgRepo = pkg.repository as Json | string | undefined;
		const pkgUrl = typeof pkgRepo === 'string' ? pkgRepo : String(pkgRepo?.url ?? '');
		if (pkgUrl && normalizeRepoUrl(pkgUrl) !== normalizeRepoUrl(repoUrl)) {
			out.push('manifest repository_url and package.json repository point at different repositories');
		}
	}
	return out;
}
