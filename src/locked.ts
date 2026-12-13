// Locked notes (Joplin's "note lock", 3.7.16+ behind the hidden setting featureFlag.noteLock, off
// by default). A locked note's body is stored encrypted, and Joplin keeps it from plugins:
// - the data API, Joplin 3.7.16: lists leave locked notes out; reading one's body fails with
//   "The body of a locked note cannot be read through the API";
// - the data API, Joplin 3.8 (laurent22/joplin cc9e7744c, 2026-11-01): locked notes are listed and
//   read, with the body replaced by "The content of this note is locked";
// - writing a locked note's body fails in both: "The body of a locked note cannot be modified
//   through the API";
// - workspace.selectedNote() loads the note without the lock gate, so its body is the ciphertext
//   (and `is_locked` is 1).
// Read in Joplin's source (packages/lib/services/rest/routes/notes.ts, rest/utils/lockedNoteBodies.ts,
// noteLock/NoteLockNote.ts at v3.7.16, v3.8.5 and dev 90c2641); not yet seen in a running Joplin.
// So the plugin never describes or edits a locked note: it says the note is locked instead of
// "no images" (ciphertext has no image links), and a note locked mid-run is skipped, not fatal.
// Nothing here asks the API for the `is_locked` field: Joplin before 3.7.16 has no such column.

import type { NoteEntity } from './joplin.d.ts';

/** The body Joplin 3.8+ returns through the data API in place of a locked note's content. */
export const LOCKED_BODY_PLACEHOLDER = 'The content of this note is locked';

/** True for a note Joplin keeps locked: `is_locked` set (workspace.selectedNote) or the API's placeholder body. */
export function isLockedNote(note: Pick<NoteEntity, 'body'> & { is_locked?: number | boolean } | null | undefined): boolean {
	if (!note) return false;
	return !!note.is_locked || note.body === LOCKED_BODY_PLACEHOLDER;
}

/** True for the errors Joplin's data API throws when a plugin reads or writes a locked note's body
 * (or lists its resources). Matched on the message, which is all that crosses to the plugin. */
export function isLockedNoteError(e: unknown): boolean {
	const message = e instanceof Error ? e.message : String(e ?? '');
	return /\bof a locked note cannot be (read|modified|listed)\b/i.test(message);
}

export const LOCKED_NOTE_MESSAGE = 'is locked. AI Alt Text never reads or changes locked notes (Joplin keeps their content from plugins).';
