// Progress while the plugin works, shown as Joplin toasts (the small notice in a corner of the
// window that goes away by itself). Without them, a big notebook scan looks like nothing is happening.
//
// v0.23.1: toasts only where no plugin dialog is open, i.e. the scan before a notebook / all-notes
// run. Read in Joplin's source (laurent22/joplin, tag v3.7.24 = 20301fd, same at main 24c86e8):
// showToast dispatches TOAST_SHOW (lib/reducer.ts: 6 s default); MainScreen's PluginNotification turns
// it into a popup that PopupNotificationList draws in the page, bottom corner, `z-index: 10`
// (popup-notification-list.scss). A plugin dialog is a <dialog> opened with showModal()
// (lib/components/Dialog.tsx), which the browser puts in its top layer, above every z-index, with a
// 50%-black backdrop (dialog-modal-layer.scss). Since v0.20.0 both describe commands open their dialog at
// once and show "Describing..." in it, so their toasts could only appear dimmed under the backdrop:
// removed. Why the toast was not seen at the first install (v0.19.1, before the dialog opened at
// once) is still unchecked: the source says it should have shown for its 6 s.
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
