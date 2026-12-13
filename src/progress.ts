// Progress while the plugin works, shown as Joplin toasts (the small notice in a corner of the
// window that goes away by itself). Without them, a big notebook scan or a slow local model
// looks like nothing is happening.
//
// API: joplin.views.dialogs.showToast({ message, type }) came in Joplin 3.2.7 ("Add Toast plugin
// API", desktop changelog), so it is there on every Joplin this plugin supports (app_min_version
// 3.2). No duration is passed, so Joplin's own default applies. A missing or failing toast never
// stops the work: progress is a courtesy, not part of the job. The try/catch is what makes that
// true on a real Joplin: through its API proxy `typeof showToast` is always 'function' (compat.ts),
// so the typeof check only matters for the test stand-in.

import type { JoplinApi } from './joplin.d.ts';

/** Scans of fewer notes than this finish quickly: no progress toasts. */
export const SCAN_TOAST_MIN = 50;
/** During a scan, a toast at most every this many notes ... */
export const SCAN_TOAST_EVERY = 250;
/** ... and at most this often, so a fast scan doesn't pile up toasts. */
export const SCAN_TOAST_GAP_MS = 5_000;

/** Shows one info toast; does nothing if this Joplin has no toasts, never throws. */
export async function notify(api: JoplinApi, message: string): Promise<void> {
	const dialogs = api.views.dialogs;
	if (typeof dialogs.showToast !== 'function') return;
	try {
		await dialogs.showToast({ message, type: 'info' });
	} catch {
		/* progress is optional */
	}
}

/**
 * The progress callback for a scan of `total` notes in `where` (e.g. 'notebook "Trips"'): one
 * toast when the scan starts, then one every SCAN_TOAST_EVERY notes but no more often than
 * SCAN_TOAST_GAP_MS. Small scans (< SCAN_TOAST_MIN notes) show nothing.
 */
export function scanReporter(api: JoplinApi, where: string, total: number, now: () => number = Date.now): (done: number) => Promise<void> {
	let lastDone = -1;
	let lastTime = 0;
	return async (done: number) => {
		if (total < SCAN_TOAST_MIN || done >= total) return;
		const first = lastDone < 0;
		if (!first && (done - lastDone < SCAN_TOAST_EVERY || now() - lastTime < SCAN_TOAST_GAP_MS)) return;
		lastDone = done;
		lastTime = now();
		await notify(api, first
			? `AI Alt Text: checking ${total} notes in ${where} for images that need alt text...`
			: `AI Alt Text: checked ${done} of ${total} notes in ${where}...`);
	};
}
