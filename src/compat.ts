// Which Joplin versions have the plugin APIs this plugin calls, and how to tell at run time.
//
// Why this file exists: on desktop the `joplin` object a plugin sees is not the real API. It is a
// Proxy (packages/lib/services/plugins/sandboxProxy.js, wired up in app-desktop's
// plugin_index.js) that turns every property read into another Proxy over a function and sends
// the dotted path to the main window on the call. So `joplin.ai`, `joplin.ai.search` and
// `joplin.views.dialogs.showToast` are always truthy and `typeof` always says 'function', even
// on a Joplin that has none of them. Checks like `if (!api.ai?.search)` can never fire there. A
// missing method only shows when it is called: the main window walks the path and rejects with
//   Property or method "<first missing part>" does not exist in "<path>"
// (utils/executeSandboxCall.ts; same text in v3.1.24, v3.2.12 and dev @ f52cdd6).
// So the plugin asks Joplin for its version (joplin.versionInfo(), there since v2.9.1) and also
// recognises that error text.
//
// When each API we call first shipped (laurent22/joplin: `git log -S` on
// packages/lib/services/plugins/api/, first desktop tag containing the commit, and
// readme/about/changelog/desktop.md; read 2026-12-10):
//   imaging createFromResource/getSize/resize/toJpgFile/free  v2.13.2 (2023-09)
//   views.dialogs create/setHtml/setButtons/open + formData   v1.4.x  (2020-11)
//   workspace.selectedFolder v1.6.2, plugins.dataDir v1.7.5, versionInfo v2.9.1
//   settings.values          v3.1.18 (pre-release 2024-10-11; "Add support for joplin.settings.values")
//   views.dialogs.showToast  v3.2.7  (pre-release 2025-01-06; "Add Toast plugin API") - optional here
//   ai.search                v3.7.3  (pre-release 2026-06-23; "Add semantic search plugin API")
//   ai.getEmbeddings, ai.getIndexStatus  v3.7.8 (pre-release 2026-07-13)
// The signatures we use are the same in v3.1.24, v3.2.12 and dev. First stable 3.7: v3.7.16.
// So the describe commands need 3.1.18+ (settings.values); app_min_version is 3.2, the first
// minor whose first stable release has every call the describe commands make, toasts included.
// The search check (a developer command) needs 3.7.3+, and its index guards need 3.7.8+.

import type { JoplinApi } from './joplin.d.ts';

export const AI_SEARCH_SINCE = '3.7.3';
export const AI_INDEX_SINCE = '3.7.8';

/** Compares dotted version strings numerically ("3.10.0" > "3.9.9"); a missing part counts as 0. */
export function compareVersions(a: string, b: string): number {
	const pa = a.split('.').map(n => parseInt(n, 10) || 0);
	const pb = b.split('.').map(n => parseInt(n, 10) || 0);
	for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
		const d = (pa[i] ?? 0) - (pb[i] ?? 0);
		if (d) return d < 0 ? -1 : 1;
	}
	return 0;
}

/** The running Joplin's version ("3.7.24"), or null if it can't say. Never throws. */
export async function appVersion(api: JoplinApi): Promise<string | null> {
	try {
		const info = await api.versionInfo?.();
		return typeof info?.version === 'string' && info.version ? info.version : null;
	} catch {
		return null;
	}
}

/** True for the error Joplin's main window gives when a plugin calls an API this Joplin lacks. */
export function isMissingApiError(e: unknown): boolean {
	const message = e instanceof Error ? e.message : String(e);
	return /^Property or method ".*" does not exist in ".*"$/.test(message);
}

/** Why this Joplin can't run the search check, or null if it can (as far as we can tell). */
export async function aiSearchProblem(api: JoplinApi): Promise<string | null> {
	const needs = `needs Joplin ${AI_SEARCH_SINCE} or later on desktop, with AI features and the embeddings indexer turned on`;
	if (!api.ai?.search) return `This Joplin has no semantic search for plugins (${needs}).`;
	const version = await appVersion(api);
	if (version && compareVersions(version, AI_SEARCH_SINCE) < 0) {
		return `This Joplin (${version}) has no semantic search for plugins (${needs}). Nothing was saved.`;
	}
	return null;
}
