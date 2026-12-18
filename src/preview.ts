// The preview dialog: one block per image (thumbnail, current alt text, a "use" checkbox, proposed
// alt text in a full-width editable box; stacked since v0.20.0). Nothing is written unless the user presses Save, and only the
// rows left ticked with non-empty text are written. HTML building and form reading are plain
// functions so they can be tested without Joplin.

import type { JoplinApi } from './joplin.d.ts';
import type { Proposal } from './describe.ts';
import type { ImageRef } from './core/markdownImages.ts';

export const DIALOG_ID = 'aiAltTextPreview';
export const FORM = 'aiAltText';
// Save's id is deliberately NOT one of Joplin's submit ids ('ok', 'yes', 'confirm', 'submit'), so no
// key press can save: on Joplin desktop 3.2.0-3.3.4 (this plugin's app_min_version is 3.2), Enter
// anywhere in a plugin dialog except a textarea, e.g. on a "Use" checkbox or just after the dialog
// opens, presses the first submit-id button (hooks/useSubmitHandler.ts at v3.2.1; changed to one-line
// text inputs only by laurent22/joplin 527627b8b, first in v3.3.5). With 'ok', Enter would have saved
// every ticked proposal unreviewed, and in a batch moved on to the next note. Until v0.19.1 it was 'ok'.
export const SAVE = 'save';

export function escapeHtml(s: string): string {
	return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

/** `progress` (batch runs): a line such as "Note 3 of 41" shown above the note title. */
/**
 * `fill` (v0.26.2): the dialog was made big (sizeDialog returned true), so the form fills the dialog's
 * frame and scrolls itself. Joplin's plugin dialog page sets `html { overflow: hidden }`
 * (services/plugins/UserWebviewIndex.html, v3.7.24), so a preview taller than the frame could not be
 * scrolled with the mouse or trackpad: with two images the second text box was cut off at the bottom
 * (smoke test, 2026-12-15) and with three or more the later ones were out of reach while their "Use"
 * boxes stayed ticked. Off for fit-to-content dialogs (a Joplin without setFitToContent), where Joplin
 * sizes the frame from the content and a 100vh form would size itself from the frame.
 */
export function previewHtml(noteTitle: string, proposals: Proposal[], maxChars: number, progress?: string, fill = false): string {
	// v0.20.0: one image per block, stacked top to bottom (thumbnail, current alt text, Use, a full-width
	// text box). Until v0.19.1 each image was one 3-column table row with a 48-column textarea last; on
	// Joplin 3.7.24 (macOS) the fit-to-content dialog came out ~340 px wide and the third column, the
	// proposal and its Use box, was cut off, so a user could press Save without seeing the text
	// (the first real install, 2026-12-13, screen recording).
	const usable = proposals.filter(p => p.alt).length;
	const rows = proposals.map((p, i) => {
		const thumb = p.thumbnailBase64Jpeg
			? `<img src="data:image/jpeg;base64,${p.thumbnailBase64Jpeg}" alt="" style="max-width:240px;max-height:180px;object-fit:contain;display:block">`
			: '';
		const old = p.oldAlt ? escapeHtml(p.oldAlt) : '<em>none</em>';
		const proposal = p.alt
			? `<label style="display:block;margin:6px 0 2px"><input type="checkbox" name="accept-${i}" checked> Use this alt text</label>` +
				`<textarea name="alt-${i}" rows="3" maxlength="${maxChars}" style="width:100%;box-sizing:border-box;font:inherit">${escapeHtml(p.alt)}</textarea>`
			: `<p style="color:#b00;margin:6px 0">${escapeHtml(p.error ?? 'No description.')}</p>`;
		return `<div class="ai-alt-row" style="margin:0 0 14px;padding:0 0 12px;border-bottom:1px solid rgba(127,127,127,.35)">` +
			`${thumb}<div><small>${escapeHtml(p.resourceTitle || p.resourceId)}</small></div>` +
			`<div style="margin-top:4px"><small>Now:</small> ${old}</div>${proposal}</div>`;
	}).join('');
	const head = progress ? `<p><small>${escapeHtml(progress)}</small></p>` : '';
	const scroll = fill ? 'height:100vh;overflow-y:auto;box-sizing:border-box;' : '';
	return `<form name="${FORM}" style="${scroll}min-width:min(560px,85vw)">${head}<h3>Alt text for ${escapeHtml(noteTitle)}</h3>` +
		`<p>${usable} of ${proposals.length} image(s) have a proposal. Edit or untick any before saving. Nothing changes until you press Save.</p>` +
		`${rows}</form>`;
}

/** What the dialog shows while the images are shrunk and the model answers (v0.20.0; elapsed time and expectation v0.21.0). */
export function workingHtml(noteTitle: string, images: number, model: string, elapsedSeconds = 0, expectation = ''): string {
	const elapsed = elapsedSeconds > 0 ? ` <span style="opacity:.75">${Math.round(elapsedSeconds)} s</span>` : '';
	return `<div style="max-width:520px"><h3>Alt text for ${escapeHtml(noteTitle)}</h3>` +
		`<p>Describing ${images} image(s) with <b>${escapeHtml(model)}</b>...${elapsed}</p>` +
		(expectation ? `<p>${escapeHtml(expectation)}</p>` : '') +
		`<p><small>The proposals appear here when they are ready. Nothing changes until you press Save.</small></p></div>`;
}

/** The dialog when no image got a proposal: the reasons, and one button to close it (v0.20.0). */
export function nothingHtml(noteTitle: string, reasons: string[]): string {
	return `<div style="max-width:520px"><h3>Alt text for ${escapeHtml(noteTitle)}</h3>` +
		`<p>No alt text was proposed, so nothing changed.</p><ul>${reasons.map(r => `<li>${escapeHtml(r)}</li>`).join('')}</ul></div>`;
}

/** The changes the user confirmed: ticked rows with non-empty text, edited text taken as is. */
export function changesFromForm(proposals: Proposal[], formData: any): { ref: ImageRef; alt: string }[] {
	const fields = (formData && formData[FORM]) || {};
	const out: { ref: ImageRef; alt: string }[] = [];
	proposals.forEach((p, i) => {
		if (!p.alt || !(`accept-${i}` in fields)) return;
		const alt = String(fields[`alt-${i}`] ?? p.alt).replace(/\s+/g, ' ').trim();
		if (alt) out.push({ ref: p.ref, alt });
	});
	return out;
}

const handles = new WeakMap<object, string>();

/**
 * Dialog size. v0.20.0 made it big (setFitToContent false) because the fit-to-content dialog came
 * out ~340 px wide on Joplin 3.7.24 macOS and hid the proposal. Big = 90vw x 90vh on 3.7.24: the API's doc
 * comment says 80vh, but the stylesheet that sizes it (app-desktop gui/styles/user-webview-dialog.scss at
 * v3.7.24) sets --content-height: 90vh (read 2026-12-13). Switching the size of an OPEN dialog is safe: the
 * dialog is keyed by view id in MainScreen.tsx, so a prop change re-renders it in place (no new showModal),
 * and Dialog.tsx's useDialogClassNames swaps the '-fit' class. v0.22.0: that size only for the preview;
 * the "Describing...", error and summary views fit their content again (a one-line error in a 90% box looked
 * empty). setFitToContent is in Joplin's plugin API (JoplinViewsDialogs.ts, laurent22/joplin 24c86e8); a Joplin
 * without it keeps fit-to-content, where the stacked layout still shows the text box.
 * Returns true when the dialog is now big (v0.26.2: then the preview scrolls itself, see previewHtml).
 */
async function sizeDialog(api: JoplinApi, handle: string, big: boolean): Promise<boolean> {
	try {
		if (typeof api.views.dialogs.setFitToContent === 'function') {
			await api.views.dialogs.setFitToContent(handle, !big);
			return big;
		}
	} catch {
		/* sizing is a courtesy */
	}
	return false;
}

/** The one preview dialog, created on first use and reused (Joplin refuses a second view with the same id). */
async function dialog(api: JoplinApi): Promise<string> {
	let handle = handles.get(api);
	if (!handle) {
		handle = await api.views.dialogs.create(DIALOG_ID);
		handles.set(api, handle);
	}
	return handle;
}

export const SKIP = 'skip';
// Joplin desktop maps Escape to the first button whose id is 'cancel', 'no' or 'reject' (UserWebviewDialog.tsx
// findDismissButton, the same from v3.2.1 to dev 90c2641). So Stop's id is 'cancel': Escape stops the batch
// and writes nothing. Before v0.17.3 it was 'stop', and Escape did nothing in the batch dialog. One gap
// Joplin fixed itself: with Options > Note > "Security: Improve plugin panel, editor, and dialog security"
// on (3.4+, off by default), Escape does not reach plugin dialogs before 3.6.3 (Joplin #13718, 345632324);
// the buttons still work there.
export const STOP = 'cancel';
export type BatchAction = 'save' | 'skip' | 'stop';

/**
 * The batch version of the preview: the same rows, plus where the batch is, and three buttons —
 * Save (write the ticked rows, go on), Skip this note (write nothing, go on), Stop (write
 * nothing, end the batch). Escape, or closing the dialog any other way, counts as Stop.
 */
export async function reviewInBatch(api: JoplinApi, noteTitle: string, proposals: Proposal[], maxChars: number, progress: string): Promise<{ action: BatchAction; changes: { ref: ImageRef; alt: string }[] }> {
	const handle = await dialog(api);
	const fill = await sizeDialog(api, handle, true);
	await api.views.dialogs.setHtml(handle, previewHtml(noteTitle, proposals, maxChars, progress, fill));
	await api.views.dialogs.setButtons(handle, [{ id: SAVE, title: 'Save and next' }, { id: SKIP, title: 'Skip this note' }, { id: STOP, title: 'Stop' }]);
	const result = await api.views.dialogs.open(handle);
	if (result?.id === SAVE) return { action: 'save', changes: changesFromForm(proposals, result.formData) };
	if (result?.id === SKIP) return { action: 'skip', changes: [] };
	return { action: 'stop', changes: [] };
}

type DialogAnswer = { id: string; formData?: any } | null;

/**
 * v0.20.1, notebook / all-notes runs: reviewLive's idea for a whole batch. Until v0.20.0 the dialog was
 * closed while each note's images were shrunk and described, so between two previews the screen showed
 * nothing for seconds (the info toast was not seen on Joplin 3.7.24 macOS either, first install
 * 2026-12-13; since v0.23.1 no toast is sent while this dialog is open, see progress.ts). Now one dialog stays open: "Note i of N ... Describing k image(s) with <model>..." with
 * a Stop button while the model works, the note's preview (Save and next / Skip this note / Stop) when
 * it is ready, and at the end the run's summary with Close. Notes that get no proposal move straight on
 * to the next "Describing..." view, without asking the user anything. Stop on the working view has the
 * id 'cancel' (STOP), so Escape stops there too. A Joplin plugin can't close its own dialog, so if the
 * dialog is still open when the run ends, the summary is shown in it (`finish`).
 */
export class BatchDialog {
	private pending: Promise<DialogAnswer> | null = null;
	private answer: DialogAnswer | undefined = undefined;
	private tick: ReturnType<typeof setInterval> | null = null;

	private readonly api: JoplinApi;
	private readonly handle: string;

	private constructor(api: JoplinApi, handle: string) {
		this.api = api;
		this.handle = handle;
	}

	static async create(api: JoplinApi): Promise<BatchDialog> {
		return new BatchDialog(api, await dialog(api));
	}

	private ensureOpen(): void {
		if (this.pending) return;
		this.answer = undefined;
		this.pending = this.api.views.dialogs.open(this.handle).then(r => { this.answer = r ?? null; return r ?? null; });
	}

	/** Stops the working view's clock (the next view replaces it). */
	private stopClock(): void {
		if (this.tick !== null) clearInterval(this.tick);
		this.tick = null;
	}

	/**
	 * Shows the working view for one note (and opens the dialog if it isn't open). v0.21.1: with the
	 * same running clock and "what to expect" line as the single-note dialog (v0.21.0).
	 */
	async working(progress: string, noteTitle: string, images: number, model: string, expectation = ''): Promise<void> {
		this.stopClock();
		const head = `<p><small>${escapeHtml(progress)}</small></p>`;
		await sizeDialog(this.api, this.handle, false);   // v0.23.0: compact while working, as the single-note dialog (v0.22.0)
		await this.api.views.dialogs.setHtml(this.handle, head + workingHtml(noteTitle, images, model, 0, expectation));
		await this.api.views.dialogs.setButtons(this.handle, [{ id: STOP, title: 'Stop' }]);
		this.ensureOpen();
		const started = Date.now();
		const tick = setInterval(() => {
			if (this.answer !== undefined) return;
			void this.api.views.dialogs.setHtml(this.handle, head + workingHtml(noteTitle, images, model, (Date.now() - started) / 1000, expectation)).catch(() => undefined);
		}, 1000);
		(tick as { unref?: () => void }).unref?.();
		this.tick = tick;
	}

	/** True if the user closed the dialog (Stop, Escape) while the model was working. */
	async stopped(): Promise<boolean> {
		await Promise.resolve();
		const stopped = this.pending !== null && this.answer !== undefined;
		if (stopped) this.stopClock();
		return stopped;
	}

	/** The note's preview in the open dialog; waits for the user's button. */
	async review(noteTitle: string, proposals: Proposal[], maxChars: number, progress: string): Promise<{ action: BatchAction; changes: { ref: ImageRef; alt: string }[] }> {
		this.stopClock();
		const fill = await sizeDialog(this.api, this.handle, true);
		await this.api.views.dialogs.setHtml(this.handle, previewHtml(noteTitle, proposals, maxChars, progress, fill));
		await this.api.views.dialogs.setButtons(this.handle, [{ id: SAVE, title: 'Save and next' }, { id: SKIP, title: 'Skip this note' }, { id: STOP, title: 'Stop' }]);
		this.ensureOpen();
		const result = await this.pending;
		this.pending = null;
		if (result?.id === SAVE) return { action: 'save', changes: changesFromForm(proposals, result.formData) };
		if (result?.id === SKIP) return { action: 'skip', changes: [] };
		return { action: 'stop', changes: [] };
	}

	/** At the end: if the dialog is still open, shows `message` in it with Close and waits. True if shown. */
	async finish(message: string): Promise<boolean> {
		this.stopClock();
		if (!this.pending || (await this.stopped())) {
			this.pending = null;
			return false;
		}
		await sizeDialog(this.api, this.handle, false);
		await this.api.views.dialogs.setHtml(this.handle, `<div style="max-width:520px"><h3>AI Alt Text</h3>` +
			message.split('\n').map(line => `<p>${escapeHtml(line)}</p>`).join('') + '</div>');
		await this.api.views.dialogs.setButtons(this.handle, [{ id: 'cancel', title: 'Close' }]);
		await this.pending;
		this.pending = null;
		return true;
	}
}

export type LiveReview =
	| { kind: 'cancelled'; proposals?: Proposal[] }
	| { kind: 'nothing'; proposals: Proposal[]; reasons: string[] }
	| { kind: 'changes'; proposals: Proposal[]; changes: { ref: ImageRef; alt: string }[] };

/**
 * v0.20.0, single note: opens the dialog AT ONCE with a "Describing..." view and a Cancel button, runs
 * `work` (shrink + describe), then swaps the same open dialog to the preview (Save / Cancel), or to the
 * reasons when nothing was proposed (Close). Joplin re-renders an open plugin dialog when its HTML or
 * buttons change (UserWebview.tsx useHtmlLoader on props.html; buttons are a store prop), so no second
 * dialog is opened. Why: in the first real install the screen did not change for ~6 s between the
 * click and the preview, and the info toast did not show either (v0.23.1: that toast is gone; a toast
 * can't show above a modal plugin dialog anyway, see progress.ts). Cancel while working: the model's
 * answer is thrown away and nothing is written.
 */
export async function reviewLive(api: JoplinApi, noteTitle: string, images: number, model: string, maxChars: number, work: () => Promise<Proposal[]>, expectation = ''): Promise<LiveReview> {
	const handle = await dialog(api);
	await sizeDialog(api, handle, false);
	await api.views.dialogs.setHtml(handle, workingHtml(noteTitle, images, model, 0, expectation));
	await api.views.dialogs.setButtons(handle, [{ id: 'cancel', title: 'Cancel' }]);
	let early: { id: string; formData?: any } | null | undefined;
	const pending = api.views.dialogs.open(handle).then(r => { early = r ?? null; return r; });
	// v0.21.0: a running clock, so a long wait reads as "working", not "stuck" (user feedback,
	// 2026-12-13: about 8 s per image is fine if the dialog says what is happening).
	// A tick sent just before clearInterval can't land after the preview: Joplin 3.7.24 applies plugin calls
	// in arrival order (PluginRunner.ts, one IPC channel) and setHtml sets the store synchronously
	// (JoplinViewsDialogs.ts -> WebviewController.setStoreProp), so the preview's setHtml always wins.
	const started = Date.now();
	let done = false;
	const tick = setInterval(() => {
		if (done || early !== undefined) return;
		void api.views.dialogs.setHtml(handle, workingHtml(noteTitle, images, model, (Date.now() - started) / 1000, expectation)).catch(() => undefined);
	}, 1000);
	let proposals: Proposal[];
	try {
		proposals = await work();
	} finally {
		done = true;
		clearInterval(tick);
	}
	await Promise.resolve();
	if (early !== undefined && early?.id !== SAVE) return { kind: 'cancelled', proposals };
	if (!proposals.some(p => p.alt)) {
		const reasons = [...new Set(proposals.map(p => p.error).filter((e): e is string => !!e))];
		await api.views.dialogs.setHtml(handle, nothingHtml(noteTitle, reasons));
		await api.views.dialogs.setButtons(handle, [{ id: 'cancel', title: 'Close' }]);
		await pending;
		return { kind: 'nothing', proposals, reasons };
	}
	const fill = await sizeDialog(api, handle, true);
	await api.views.dialogs.setHtml(handle, previewHtml(noteTitle, proposals, maxChars, undefined, fill));
	await api.views.dialogs.setButtons(handle, [{ id: SAVE, title: 'Save' }, { id: 'cancel', title: 'Cancel' }]);
	const result = await pending;
	if (!result || result.id !== SAVE) return { kind: 'cancelled', proposals };
	return { kind: 'changes', proposals, changes: changesFromForm(proposals, result.formData) };
}

/** Shows the preview and returns the confirmed changes, or null if the user cancelled. */
export async function showPreview(api: JoplinApi, noteTitle: string, proposals: Proposal[], maxChars: number): Promise<{ ref: ImageRef; alt: string }[] | null> {
	const handle = await dialog(api);
	const fill = await sizeDialog(api, handle, true);
	await api.views.dialogs.setHtml(handle, previewHtml(noteTitle, proposals, maxChars, undefined, fill));
	await api.views.dialogs.setButtons(handle, [{ id: SAVE, title: 'Save' }, { id: 'cancel', title: 'Cancel' }]);
	const result = await api.views.dialogs.open(handle);
	if (!result || result.id !== SAVE) return null;
	return changesFromForm(proposals, result.formData);
}
