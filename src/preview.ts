// The preview dialog: one row per image (thumbnail, current alt text, proposed alt text in an
// editable box, a "use" checkbox). Nothing is written unless the user presses Save, and only the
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
export function previewHtml(noteTitle: string, proposals: Proposal[], maxChars: number, progress?: string): string {
	const usable = proposals.filter(p => p.alt).length;
	const rows = proposals.map((p, i) => {
		const thumb = p.thumbnailBase64Jpeg
			? `<img src="data:image/jpeg;base64,${p.thumbnailBase64Jpeg}" alt="" style="max-width:160px;max-height:120px;object-fit:contain">`
			: '';
		const old = p.oldAlt ? escapeHtml(p.oldAlt) : '<em>none</em>';
		const proposal = p.alt
			? `<label><input type="checkbox" name="accept-${i}" checked> Use</label><br>` +
				`<textarea name="alt-${i}" rows="3" cols="48" maxlength="${maxChars}">${escapeHtml(p.alt)}</textarea>`
			: `<span style="color:#b00">${escapeHtml(p.error ?? 'No description.')}</span>`;
		return `<tr><td>${thumb}<br><small>${escapeHtml(p.resourceTitle || p.resourceId)}</small></td>` +
			`<td><small>Now:</small> ${old}</td><td>${proposal}</td></tr>`;
	}).join('');
	const head = progress ? `<p><small>${escapeHtml(progress)}</small></p>` : '';
	return `<form name="${FORM}">${head}<h3>Alt text for ${escapeHtml(noteTitle)}</h3>` +
		`<p>${usable} of ${proposals.length} image(s) have a proposal. Edit or untick any before saving. Nothing changes until you press Save.</p>` +
		`<table style="border-collapse:collapse;width:100%">${rows}</table></form>`;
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
	await api.views.dialogs.setHtml(handle, previewHtml(noteTitle, proposals, maxChars, progress));
	await api.views.dialogs.setButtons(handle, [{ id: SAVE, title: 'Save and next' }, { id: SKIP, title: 'Skip this note' }, { id: STOP, title: 'Stop' }]);
	const result = await api.views.dialogs.open(handle);
	if (result?.id === SAVE) return { action: 'save', changes: changesFromForm(proposals, result.formData) };
	if (result?.id === SKIP) return { action: 'skip', changes: [] };
	return { action: 'stop', changes: [] };
}

/** Shows the preview and returns the confirmed changes, or null if the user cancelled. */
export async function showPreview(api: JoplinApi, noteTitle: string, proposals: Proposal[], maxChars: number): Promise<{ ref: ImageRef; alt: string }[] | null> {
	const handle = await dialog(api);
	await api.views.dialogs.setHtml(handle, previewHtml(noteTitle, proposals, maxChars));
	await api.views.dialogs.setButtons(handle, [{ id: SAVE, title: 'Save' }, { id: 'cancel', title: 'Cancel' }]);
	const result = await api.views.dialogs.open(handle);
	if (!result || result.id !== SAVE) return null;
	return changesFromForm(proposals, result.formData);
}
