// From prepared images to proposed alt text, and from confirmed alt text to one saved note.
// The description step itself (prompt + clean-up, core/altText.ts) is passed in as a function,
// so this file works with the real model or with a test double.

import type { JoplinApi, NoteEntity } from './joplin.d.ts';
import type { Candidate, Plan } from './command.ts';
import type { PreparedImage } from './image.ts';
import { buildPrompt, cleanAltText, type AltTextContext } from './core/altText.ts';
import { setAltTexts, type ImageRef } from './core/markdownImages.ts';
import { describeImage, VisionError, type VisionOptions } from './vision.ts';
import type { Settings } from './settings.ts';
import { isLockedNote, isLockedNoteError } from './locked.ts';
import { isNoteGoneError, isTrashed } from './trash.ts';

/** One image in, alt text out ("" = nothing useful; the image is left alone). */
export type Describer = (ctx: AltTextContext, image: PreparedImage) => Promise<string>;

/** Self-check: true when core/altText.ts runs on a trivial input without throwing. */
export function descriptionStepReady(): boolean {
	try {
		cleanAltText('x', { noteTitle: '', textAround: '' });
		buildPrompt({ noteTitle: '', textAround: '' });
		return true;
	} catch {
		return false;
	}
}

/** The real describer: prompt -> the user's vision model -> clean-up. */
export function modelDescriber(settings: Settings, opts: VisionOptions = {}): Describer {
	return async (ctx, image) => {
		const prompt = buildPrompt(ctx);
		const raw = await describeImage(settings, { system: prompt.system, user: prompt.user, imageBase64Jpeg: image.base64Jpeg }, opts);
		return cleanAltText(raw, ctx);
	};
}

const IMAGE_SYNTAX = /!\[(?:\\.|[^\]\\])*\]\([^)]*\)|<img\b[^>]*>/gi;

/** Plain text around an image, for context: up to maxChars/2 before and after it, other images
 * and HTML tags removed, whitespace collapsed, cut at word boundaries. */
export function textAround(body: string, ref: ImageRef, maxChars = 500): string {
	const clean = (s: string) => s.replace(IMAGE_SYNTAX, ' ').replace(/<[^>]+>/g, ' ').replace(/[#>*_`~]+/g, ' ').replace(/\s+/g, ' ').trim();
	const half = Math.floor(maxChars / 2);
	let before = clean(body.slice(0, ref.start));
	let after = clean(body.slice(ref.end));
	if (before.length > half) {
		before = before.slice(-half);
		const space = before.indexOf(' ');
		if (space >= 0) before = before.slice(space + 1);
	}
	if (after.length > half) {
		after = after.slice(0, half);
		const space = after.lastIndexOf(' ');
		if (space >= 0) after = after.slice(0, space);
	}
	return [before, after].filter(Boolean).join(' ');
}

export interface Proposal {
	ref: ImageRef;
	resourceId: string;
	resourceTitle: string;
	oldAlt: string;
	/** Proposed alt text; "" when there is none (see `error`). */
	alt: string;
	error?: string;
	thumbnailBase64Jpeg?: string;
}

/** Errors that would repeat for every image: stop asking the model after the first one. */
export function stopsTheRun(e: unknown): boolean {
	return e instanceof VisionError && ['config', 'network', 'timeout', 'auth'].includes(e.kind);
}

/**
 * Asks the describer once per image (an image used twice in a note is described once) and
 * returns one proposal per place the image appears. If the model can't be reached, the rest
 * are not tried.
 */
export async function proposeAltTexts(
	note: NoteEntity, plan: Plan, prepared: PreparedImage[], settings: Settings, describer: Describer,
	onProgress?: (done: number, total: number) => void,
): Promise<Proposal[]> {
	const byResource = new Map<string, Candidate[]>();
	for (const c of plan.candidates) byResource.set(c.resource.id, [...(byResource.get(c.resource.id) ?? []), c]);
	const images = new Map(prepared.map(p => [p.resourceId, p]));
	const results = new Map<string, { alt: string; error?: string }>();
	let stopped: string | null = null;
	let done = 0;
	for (const [resourceId, candidates] of byResource) {
		const image = images.get(resourceId);
		if (stopped) {
			results.set(resourceId, { alt: '', error: `Not tried: ${stopped}` });
		} else if (!image) {
			results.set(resourceId, { alt: '', error: 'The image could not be prepared.' });
		} else {
			const ctx: AltTextContext = { noteTitle: note.title, textAround: textAround(note.body, candidates[0].ref), maxChars: settings.maxChars, language: settings.language };
			try {
				const alt = (await describer(ctx, image)).trim();
				results.set(resourceId, alt ? { alt } : { alt: '', error: 'The model gave no usable description.' });
			} catch (e) {
				const message = e instanceof Error ? e.message : String(e);
				results.set(resourceId, { alt: '', error: message });
				if (stopsTheRun(e)) stopped = message;
			}
		}
		onProgress?.(++done, byResource.size);
	}
	return plan.candidates.map(c => ({
		ref: c.ref,
		resourceId: c.resource.id,
		resourceTitle: c.resource.title,
		oldAlt: c.ref.alt,
		...results.get(c.resource.id)!,
		thumbnailBase64Jpeg: images.get(c.resource.id)?.base64Jpeg,
	}));
}

export class NoteChangedError extends Error {
	constructor(message = 'The note changed while you were reviewing the alt text, so nothing was saved. Run the command again.') {
		super(message);
		this.name = 'NoteChangedError';
	}
}

/** The note was locked (Joplin's note lock) while the user was reviewing: nothing was saved. A
 * NoteChangedError, so every caller that handles a changed note handles this too. */
export class NoteLockedError extends NoteChangedError {
	constructor() {
		super('The note was locked while you were reviewing the alt text, so nothing was saved. AI Alt Text never changes locked notes.');
		this.name = 'NoteLockedError';
	}
}

/** The note was deleted, or moved to the trash, while the user was reviewing: nothing was saved.
 * A NoteChangedError, like NoteLockedError. */
export class NoteDeletedError extends NoteChangedError {
	constructor() {
		super('The note was deleted or moved to the trash while you were reviewing the alt text, so nothing was saved.');
		this.name = 'NoteDeletedError';
	}
}

/**
 * Writes the confirmed alt text with ONE save. The note is read again first: if its body is no
 * longer the one the images were found in (edited or synced meanwhile), nothing is written.
 * Joplin's note history keeps the previous version. A note locked, trashed or deleted meanwhile is
 * not written either (NoteLockedError / NoteDeletedError).
 */
export async function writeAltTexts(api: JoplinApi, noteId: string, originalBody: string, changes: { ref: ImageRef; alt: string }[]): Promise<number> {
	if (!changes.length) return 0;
	const lockedAware = async <T>(call: () => Promise<T>): Promise<T> => {
		try {
			return await call();
		} catch (e) {
			if (isLockedNoteError(e)) throw new NoteLockedError();
			if (isNoteGoneError(e)) throw new NoteDeletedError();
			throw e;
		}
	};
	const current = await lockedAware(() => api.data.get(['notes', noteId], { fields: ['id', 'body', 'deleted_time'] }));
	if (isLockedNote(current)) throw new NoteLockedError();
	if (isTrashed(current)) throw new NoteDeletedError();
	if (!current || current.body !== originalBody) throw new NoteChangedError();
	await lockedAware(() => api.data.put(['notes', noteId], null, { body: setAltTexts(originalBody, changes) }));
	return changes.length;
}
