// Notes deleted or moved to Joplin's trash while the plugin works on them (the user keeps working
// during a batch, and sync can delete notes too). Read in Joplin's source (laurent22/joplin dev
// 90c2641; the same lines at v3.2.1, the plugin's minimum):
// - packages/lib/services/rest/routes/notes.ts: lists add `deleted_time = 0`, so a trashed note is
//   never listed; reading or writing ONE note by id goes through Note.load with no such filter, so a
//   trashed note is still read and written (the write would land in a note the user threw away);
// - rest/utils/defaultAction.ts and routes/notes.ts: a note that no longer exists (trash emptied,
//   deleted for good, or by sync) throws ErrorNotFound, whose message is "Not Found" (rest/utils/
//   errors.ts). Only the message crosses to the plugin (desktop PluginRunner.ts sends the Error
//   over IPC), so that is what is matched;
// - models/utils/readOnly.ts itemIsReadOnlySync: a note with `deleted_time` set is read-only in
//   Joplin's own editor. The plugin follows that: it never describes or changes a trashed note.
// Before v0.19.0 a note deleted for good during a batch stopped the whole run ("Not Found"), and a
// note moved to the trash during its review was still written.

import type { NoteEntity } from './joplin.d.ts';

/** The message of Joplin's ErrorNotFound (rest/utils/errors.ts), all that reaches the plugin. */
export const NOT_FOUND_MESSAGE = 'Not Found';

/** True for the error Joplin's data API throws when the note no longer exists. Matched exactly:
 * a looser match ("not found" anywhere) would also catch real failures and hide them. */
export function isNoteGoneError(e: unknown): boolean {
	const message = e instanceof Error ? e.message : typeof e === 'string' ? e : '';
	return message.trim() === NOT_FOUND_MESSAGE;
}

/** True for a note in Joplin's trash (`deleted_time` set; Joplin 3.0+, the plugin needs 3.2). */
export function isTrashed(note: Pick<NoteEntity, 'deleted_time'> | null | undefined): boolean {
	return !!note?.deleted_time;
}

export const TRASHED_NOTE_MESSAGE = 'is in the trash. AI Alt Text never changes notes in the trash (Joplin keeps them read-only); restore it first.';
