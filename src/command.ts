// The "Describe images in this note" command: check settings, find the images that need alt
// text, shrink them, ask the model (through the description step), show the preview, and save
// what the user confirmed in one write. Everything takes the Joplin API as a parameter so it can
// be tested with a fake.

import type { JoplinApi, NoteEntity, ResourceEntity } from './joplin.d.ts';
import { findResourceImages, needsAltText, type ImageRef } from './core/markdownImages.ts';
import { isSupportedImage, prepareImage, type PreparedImage } from './image.ts';
import { readSettings, settingsProblems, SETTING_KEYS, type Settings } from './settings.ts';
import { checkConnection, ollamaAnswers, OLLAMA_HOWTO, VisionError, type VisionOptions } from './vision.ts';
import { descriptionStepReady, modelDescriber, NoteChangedError, proposeAltTexts, writeAltTexts, type Describer, type Proposal } from './describe.ts';
import { reviewLive } from './preview.ts';
import { expectationLine, recordImageSeconds, startWarmUp, warmState } from './warmup.ts';
import { isLockedNote, LOCKED_NOTE_MESSAGE } from './locked.ts';
import { isTrashed, TRASHED_NOTE_MESSAGE } from './trash.ts';

export const COMMAND = 'aiAltText.describeImagesInNote';
export const CHECK_COMMAND = 'aiAltText.checkConnection';

export interface Candidate {
	ref: ImageRef;
	resource: ResourceEntity;
}

export type SkipReason = 'has alt text' | 'missing resource' | 'not a supported image';

export interface Plan {
	candidates: Candidate[];
	skipped: { ref: ImageRef; reason: SkipReason }[];
}

/** Which images in the note get a description, and why the others are skipped. */
export function planNote(body: string, resources: Map<string, ResourceEntity | null>): Plan {
	const plan: Plan = { candidates: [], skipped: [] };
	for (const ref of findResourceImages(body)) {
		const resource = resources.get(ref.resourceId) ?? null;
		if (!resource) plan.skipped.push({ ref, reason: 'missing resource' });
		else if (!isSupportedImage(resource.mime)) plan.skipped.push({ ref, reason: 'not a supported image' });
		else if (!needsAltText(ref.alt, resource.title)) plan.skipped.push({ ref, reason: 'has alt text' });
		else plan.candidates.push({ ref, resource });
	}
	return plan;
}

export async function loadResources(api: JoplinApi, body: string): Promise<Map<string, ResourceEntity | null>> {
	const out = new Map<string, ResourceEntity | null>();
	for (const ref of findResourceImages(body)) {
		if (out.has(ref.resourceId)) continue;
		try {
			const r = await api.data.get(['resources', ref.resourceId], { fields: ['id', 'title', 'mime', 'size'] });
			out.set(ref.resourceId, r && r.id ? r : null);
		} catch {
			out.set(ref.resourceId, null);
		}
	}
	return out;
}

export interface RunResult {
	message: string;
	settings?: Settings;
	note?: NoteEntity;
	plan?: Plan;
	prepared?: PreparedImage[];
	proposals?: Proposal[];
	saved?: number;
	/** v0.20.0: the dialog already showed this outcome; don't repeat it in a message box. */
	shown?: boolean;
}

export interface RunDeps {
	/** Replaces the model + description step (tests; later, other providers). */
	describer?: Describer;
	visionOptions?: VisionOptions;
	/** Clock for the progress toasts (tests). */
	now?: () => number;
}

/** Checks settings, plans the note, shrinks each image, describes, previews, saves. */
export async function runDescribeNote(api: JoplinApi, deps: RunDeps = {}): Promise<RunResult> {
	const settings = readSettings(await api.settings.values(SETTING_KEYS));
	const problems = settingsProblems(settings);
	if (problems.length) return { message: `AI Alt Text can't run yet:\n- ${problems.join('\n- ')}`, settings };

	const note = await api.workspace.selectedNote();
	if (!note) return { message: 'Open a note first.', settings };
	// selectedNote() skips the lock gate: a locked note's body is ciphertext with no image links.
	if (isLockedNote(note)) return { message: `"${note.title}" ${LOCKED_NOTE_MESSAGE}`, settings, note };
	// selectedNote() is a full Note.load, so `deleted_time` is there: a note opened from the trash.
	if (isTrashed(note)) return { message: `"${note.title}" ${TRASHED_NOTE_MESSAGE}`, settings, note };

	const plan = planNote(note.body, await loadResources(api, note.body));
	if (!plan.candidates.length) {
		return { message: `No images in "${note.title}" need alt text (${describeSkips(plan)}).`, settings, note, plan };
	}

	const unique = new Map(plan.candidates.map(c => [c.resource.id, c.resource]));
	const skips = plan.skipped.length ? ` Skipped: ${describeSkips(plan)}.` : '';
	if (!deps.describer && !descriptionStepReady()) {
		const prepared: PreparedImage[] = [];
		for (const resource of unique.values()) prepared.push(await prepareImage(api, resource, settings.maxImageSide));
		const kb = Math.round(prepared.reduce((n, p) => n + p.base64Jpeg.length * 0.75, 0) / 1024);
		return {
			message: `${plan.candidates.length} image(s) in "${note.title}" need alt text; ${prepared.length} prepared for ${settings.model} (${kb} KB). ` +
				`The description step (src/core/altText.ts) failed its self-check, so no image was sent.${skips}`,
			settings, note, plan, prepared,
		};
	}

	// v0.22.0: the start-up load already found Ollama down, so check (~1 s) before opening anything and say
	// so at once, instead of a ~2 s wait and an error in a dialog. If Ollama came back since, start loading
	// the model again and go on.
	if (!deps.describer && settings.provider === 'ollama' && warmState().status === 'failed') {
		if (!(await ollamaAnswers(settings, deps.visionOptions))) {
			return { settings, note, plan, message: `AI Alt Text: Ollama isn't answering at ${settings.endpoint}, so nothing was sent and nothing changed.\n\n${OLLAMA_HOWTO}` };
		}
		void startWarmUp(api, deps.visionOptions);
	}

	const describer = deps.describer ?? modelDescriber(settings, deps.visionOptions);
	const prepared: PreparedImage[] = [];
	// v0.23.1: no toast here. The dialog below opens at once and says "Describing..." itself, and Joplin opens
	// plugin dialogs with showModal(), so a toast would only sit under the dialog's backdrop (progress.ts).
	// v0.20.0: the dialog opens before the images are shrunk and the model is asked (reviewLive).
	const started = Date.now();
	const review = await reviewLive(api, note.title, unique.size, settings.model, settings.maxChars, async () => {
		for (const resource of unique.values()) prepared.push(await prepareImage(api, resource, settings.maxImageSide));
		const out = await proposeAltTexts(note, plan, prepared, settings, describer);
		if (out.some(p => p.alt)) recordImageSeconds((Date.now() - started) / 1000 / unique.size);
		return out;
	}, expectationLine(settings.model, unique.size));
	const proposals = review.proposals;
	const base = { settings, note, plan, prepared, proposals };
	if (review.kind === 'nothing') {
		return { ...base, shown: true, message: `No alt text was proposed for "${note.title}", so nothing changed.\n- ${review.reasons.join('\n- ')}` };
	}
	if (review.kind === 'cancelled') return { ...base, saved: 0, message: 'Cancelled: nothing changed.' };
	const changes = review.changes;
	if (!changes.length) return { ...base, saved: 0, message: 'No image was ticked: nothing changed.' };
	try {
		const saved = await writeAltTexts(api, note.id, note.body, changes);
		return { ...base, saved, message: `Saved alt text for ${saved} image(s) in "${note.title}".${skips}` };
	} catch (e) {
		if (e instanceof NoteChangedError) return { ...base, saved: 0, message: e.message };
		throw e;
	}
}

/** "Check model connection": settings, then whether the endpoint answers and has the model. */
export async function runCheckConnection(api: JoplinApi, opts: VisionOptions = {}): Promise<string> {
	const settings = readSettings(await api.settings.values(SETTING_KEYS));
	const problems = settingsProblems(settings);
	if (problems.length) return `AI Alt Text can't run yet:\n- ${problems.join('\n- ')}`;
	try {
		return await checkConnection(settings, opts);
	} catch (e) {
		if (e instanceof VisionError) return `AI Alt Text: ${e.message}`;
		throw e;
	}
}

function describeSkips(plan: Plan): string {
	if (!plan.skipped.length) return 'no images found';
	const counts = new Map<string, number>();
	for (const s of plan.skipped) counts.set(s.reason, (counts.get(s.reason) ?? 0) + 1);
	return [...counts].map(([r, n]) => `${n} ${r}`).join(', ');
}
