// The description-quality eval (milestone 5), outside Joplin: a folder of real images with the
// note context each one sat in, run through one or more vision models with the plugin's own
// describer (prompt + model + clean-up), then a blind rating sheet.
//
// Eval set (a folder the rater prepares; nothing in it is committed):
//   set.jsonl   one line per image: {"id": "img-001", "file": "img-001.jpg",
//               "noteTitle": "...", "textAround": "...", "query": "..."}
//               query = the natural search a person would type to find this image (for the
//               later hit@5 search check; optional here).
//   *.jpg       the images, JPEG, longest side <= --max-side (the plugin shrinks images inside
//               Joplin; here they are shrunk beforehand, e.g. `sips -Z 1024 *.jpg` on a Mac).
// Models (models.json): [{"label": "qwen-3b", "provider": "ollama", "model": "qwen2.5vl:3b"}, ...]
//   provider "openai" for OpenAI-compatible servers; "apiKeyEnv" names an environment variable
//   holding the key (keys never go in files); "allowRemote": true is required for a model that
//   is not on this computer, exactly as in the plugin's settings.
//
// Every proposal is appended to <out>/proposals-<label>.jsonl as soon as it exists, so a run can
// be stopped and resumed. Errors that would repeat for every image (model not reachable, bad
// key) stop that model without being recorded, so the next run retries those images.

import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isLocalEndpoint, readSettings, settingsProblems, type Provider, type Settings } from '../settings.ts';
import { buildPrompt } from '../core/altText.ts';
import { stopsTheRun, type Describer } from '../describe.ts';
import { VisionError } from '../vision.ts';

/** What the model check found for one model: ok = the run may send it images. */
export interface ModelCheck {
	ok: boolean;
	line: string;
}

/**
 * Before any image is sent: asks each local-provider model's server what it has (Ollama: is the
 * model pulled, does it read images; metadata only, see vision.ts checkConnection). A model that
 * fails is never sent an image, so a missing or text-only model shows up at the start, not after
 * the other models have run. Models whose settings can't run are left to the settings check;
 * OpenAI-compatible servers don't say whether a model reads images, so they are not checked.
 */
export async function checkModels(
	models: ModelSpec[], env: Record<string, string | undefined>, check: (s: Settings) => Promise<string>,
): Promise<Map<string, ModelCheck>> {
	const out = new Map<string, ModelCheck>();
	for (const m of models) {
		const s = modelSettings(m, env);
		if (settingsProblems(s).length) continue;
		if (s.provider !== 'ollama') {
			out.set(m.label, { ok: true, line: 'not checked (OpenAI-compatible servers do not say whether a model reads images); the first image will show it' });
			continue;
		}
		try {
			out.set(m.label, { ok: true, line: await check(s) });
		} catch (e) {
			out.set(m.label, { ok: false, line: e instanceof Error ? e.message : String(e) });
		}
	}
	return out;
}

export interface EvalImage {
	id: string;
	file: string;
	noteTitle: string;
	textAround: string;
	query?: string;
	width?: number;
	height?: number;
}

export interface ModelSpec {
	label: string;
	provider?: Provider;
	endpoint?: string;
	model: string;
	apiKeyEnv?: string;
	allowRemote?: boolean;
	maxChars?: number;
	language?: string;
}

export interface EvalProposal {
	id: string;
	model: string;
	alt: string;
	error?: string;
	seconds: number;
}

const ID = /^[A-Za-z0-9._-]{1,80}$/;

/** Width and height from a JPEG's frame header, or null if the bytes are not a JPEG. */
export function jpegSize(buf: Uint8Array): { width: number; height: number } | null {
	if (buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8) return null;
	let i = 2;
	while (i + 9 < buf.length) {
		if (buf[i] !== 0xff) return null;
		const marker = buf[i + 1];
		if (marker === 0xff) { i++; continue; } // fill byte
		if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { i += 2; continue; } // no length
		const len = (buf[i + 2] << 8) | buf[i + 3];
		const isFrame = marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
		if (isFrame) return { height: (buf[i + 5] << 8) | buf[i + 6], width: (buf[i + 7] << 8) | buf[i + 8] };
		if (len < 2) return null;
		i += 2 + len;
	}
	return null;
}

/** Reads set.jsonl and checks every image. Returns the images and every problem found (all of
 * them at once, so the set can be fixed in one go). */
export function loadSet(dir: string, maxSide = 1024): { images: EvalImage[]; problems: string[] } {
	const problems: string[] = [];
	const path = join(dir, 'set.jsonl');
	if (!existsSync(path)) return { images: [], problems: [`${path} not found`] };
	const images: EvalImage[] = [];
	const seen = new Set<string>();
	readFileSync(path, 'utf8').split('\n').forEach((line, n) => {
		if (!line.trim()) return;
		let row: any;
		try {
			row = JSON.parse(line);
		} catch {
			problems.push(`line ${n + 1}: not JSON`);
			return;
		}
		const where = `line ${n + 1}${typeof row?.id === 'string' ? ` (${row.id})` : ''}`;
		if (typeof row?.id !== 'string' || !ID.test(row.id)) return void problems.push(`${where}: "id" must be letters, digits, . _ - (max 80)`);
		if (seen.has(row.id)) return void problems.push(`${where}: duplicate id`);
		seen.add(row.id);
		if (typeof row.file !== 'string' || !row.file || row.file.includes('..')) return void problems.push(`${where}: "file" missing or not inside the set folder`);
		const file = join(dir, row.file);
		if (!existsSync(file)) return void problems.push(`${where}: ${row.file} not found`);
		const size = jpegSize(readFileSync(file));
		if (!size) return void problems.push(`${where}: ${row.file} is not a JPEG`);
		if (Math.max(size.width, size.height) > maxSide) {
			return void problems.push(`${where}: ${row.file} is ${size.width}x${size.height}; shrink it to at most ${maxSide} px on the longest side`);
		}
		images.push({
			id: row.id, file: row.file, width: size.width, height: size.height,
			noteTitle: typeof row.noteTitle === 'string' ? row.noteTitle : '',
			textAround: typeof row.textAround === 'string' ? row.textAround : '',
			query: typeof row.query === 'string' ? row.query : undefined,
		});
	});
	if (!images.length && !problems.length) problems.push(`${path} lists no images`);
	return { images, problems };
}

/** Model list from models.json: labels unique and safe for file names. */
export function loadModels(text: string): { models: ModelSpec[]; problems: string[] } {
	const problems: string[] = [];
	let raw: any;
	try {
		raw = JSON.parse(text);
	} catch {
		return { models: [], problems: ['models file is not JSON'] };
	}
	if (!Array.isArray(raw) || !raw.length) return { models: [], problems: ['models file must be a non-empty JSON array'] };
	const labels = new Set<string>();
	const models: ModelSpec[] = [];
	raw.forEach((m: any, i: number) => {
		if (typeof m?.label !== 'string' || !ID.test(m.label)) return void problems.push(`model ${i + 1}: "label" must be letters, digits, . _ -`);
		if (labels.has(m.label)) return void problems.push(`model ${i + 1}: duplicate label ${m.label}`);
		if (typeof m.model !== 'string' || !m.model) return void problems.push(`${m.label}: "model" missing`);
		if ('apiKey' in m) return void problems.push(`${m.label}: put the key in an environment variable and name it in "apiKeyEnv", not in the file`);
		labels.add(m.label);
		models.push(m as ModelSpec);
	});
	return { models, problems };
}

/** The plugin's own Settings for one model (same defaults and local-only rule). */
export function modelSettings(spec: ModelSpec, env: Record<string, string | undefined>): Settings {
	return readSettings({
		'aiAltText.provider': spec.provider ?? 'ollama',
		'aiAltText.endpoint': spec.endpoint ?? '',
		'aiAltText.model': spec.model,
		'aiAltText.apiKey': spec.apiKeyEnv ? env[spec.apiKeyEnv] ?? '' : '',
		'aiAltText.allowRemote': spec.allowRemote === true,
		'aiAltText.maxChars': spec.maxChars ?? 250,
		'aiAltText.language': spec.language ?? 'en',
	});
}

export function readProposals(file: string): EvalProposal[] {
	if (!existsSync(file)) return [];
	return readFileSync(file, 'utf8').split('\n').filter(l => l.trim()).map(l => JSON.parse(l));
}

export const proposalsFile = (out: string, label: string) => join(out, `proposals-${label}.jsonl`);

/**
 * Runs one model over the images not yet in its proposals file. Returns how many were done now
 * and, if the model stopped early, why.
 */
export async function runModel(
	setDir: string, images: EvalImage[], spec: ModelSpec, settings: Settings, describer: Describer, out: string,
	log: (line: string) => void = () => {},
): Promise<{ done: number; stopped?: string }> {
	const problems = settingsProblems(settings);
	if (problems.length) return { done: 0, stopped: problems.join(' ') };
	mkdirSync(out, { recursive: true });
	const file = proposalsFile(out, spec.label);
	const already = new Set(readProposals(file).map(p => p.id));
	let done = 0;
	for (const img of images) {
		if (already.has(img.id)) continue;
		const ctx = { noteTitle: img.noteTitle, textAround: img.textAround, maxChars: settings.maxChars, language: settings.language };
		const image = { resourceId: img.id, base64Jpeg: readFileSync(join(setDir, img.file)).toString('base64'), width: img.width ?? 0, height: img.height ?? 0 };
		const t0 = performance.now();
		let row: EvalProposal;
		try {
			row = { id: img.id, model: spec.label, alt: (await describer(ctx, image)).trim(), seconds: (performance.now() - t0) / 1000 };
		} catch (e) {
			const message = e instanceof Error ? e.message : String(e);
			if (stopsTheRun(e)) return { done, stopped: message };
			row = { id: img.id, model: spec.label, alt: '', error: e instanceof VisionError ? `${e.kind}: ${message}` : message, seconds: (performance.now() - t0) / 1000 };
		}
		appendFileSync(file, JSON.stringify(row) + '\n');
		done++;
		log(`${spec.label} ${img.id}: ${row.alt ? `${row.alt.length} chars` : `none (${row.error ?? 'empty reply'})`} in ${row.seconds.toFixed(1)} s`);
	}
	return { done };
}

/** Deterministic shuffle (same seed, same order), so the sheet can be rebuilt identically. */
export function seededShuffle<T>(items: T[], seed: string): T[] {
	let h = 2166136261;
	for (const c of seed) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
	let s = h >>> 0;
	const rand = () => {
		s = (s + 0x6d2b79f5) >>> 0;
		let t = s;
		t = Math.imul(t ^ (t >>> 15), t | 1);
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
	const out = [...items];
	for (let i = out.length - 1; i > 0; i--) {
		const j = Math.floor(rand() * (i + 1));
		[out[i], out[j]] = [out[j], out[i]];
	}
	return out;
}

export function csvCell(v: string | number): string {
	const s = String(v);
	return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** Rubric columns the rater fills in. The rubric itself is pre-registered in eval.md before
 * rating (pairing item); these are its working names. */
export const RUBRIC = ['accurate_0_2', 'useful_in_context_0_2', 'concise_0_2', 'keep_as_is_y_n', 'notes'];

/**
 * The blind sheet: one row per proposal that has text, shuffled across models, with no model
 * name in it. The key (row -> image, model) goes in a separate file the rater does not open.
 */
export function blindSheet(images: EvalImage[], proposals: EvalProposal[], seed: string): { sheet: string; key: string; rows: number } {
	const byId = new Map(images.map(i => [i.id, i]));
	const rows = seededShuffle(proposals.filter(p => p.alt && byId.has(p.id)), seed);
	const sheet = [['row', 'image', 'note_title', 'context', 'alt_text', ...RUBRIC].join(',')];
	const key = ['row,id,model'];
	rows.forEach((p, n) => {
		const img = byId.get(p.id)!;
		const row = `r${String(n + 1).padStart(3, '0')}`;
		sheet.push([row, img.file, img.noteTitle, img.textAround, p.alt].map(csvCell).join(',') + ','.repeat(RUBRIC.length));
		key.push([row, p.id, p.model].map(csvCell).join(','));
	});
	return { sheet: sheet.join('\n') + '\n', key: key.join('\n') + '\n', rows: rows.length };
}

/** The short block a run prints (to paste into the issue or PR): per model, coverage and speed. */
/**
 * The printed summary of a real run. `power` holds the power lines (eval/power.ts powerLine) read
 * when the run started and when it ended: one line when they agree, both when the Mac was
 * plugged in or out, or Low Power Mode changed, during the run. Absent = no power line.
 */
export function summary(
	images: EvalImage[], models: ModelSpec[], proposals: Map<string, EvalProposal[]>, stopped: Map<string, string>, when: string,
	power?: { start?: string; end?: string },
): string {
	const lines = [`joplin-ai-alt-text eval  ${when}`, `images: ${images.length}  models: ${models.map(m => `${m.label}=${m.provider ?? 'ollama'}:${m.model}`).join(', ')}`];
	if (power?.start && power.end && power.start !== power.end) {
		lines.push(power.start.replace(/^power:/, 'power at start:'), power.end.replace(/^power:/, 'power at end:'));
	} else {
		const one = power?.start ?? power?.end;
		if (one) lines.push(one);
	}
	const median = (xs: number[]) => {
		if (!xs.length) return NaN;
		const s = [...xs].sort((a, b) => a - b);
		return s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2;
	};
	for (const m of models) {
		const ps = (proposals.get(m.label) ?? []).filter(p => images.some(i => i.id === p.id));
		const ok = ps.filter(p => p.alt);
		const lat = median(ps.map(p => p.seconds));
		const len = median(ok.map(p => p.alt.length));
		lines.push(`${m.label}: ${ok.length}/${images.length} with alt text, ${ps.filter(p => p.error).length} errors, ` +
			`${ps.filter(p => !p.alt && !p.error).length} empty, ${images.length - ps.length} not run` +
			(Number.isNaN(lat) ? '' : `; median ${lat.toFixed(1)} s per image`) +
			(Number.isNaN(len) ? '' : `, median ${len} chars`) +
			(stopped.has(m.label) ? `; STOPPED: ${stopped.get(m.label)}` : ''));
	}
	lines.push('quality: NOT RATED - fill in rating-sheet.csv (blind; rating-key.csv says which model wrote each row)');
	return lines.join('\n');
}

/**
 * `npm run eval -- --dry-run`: what a real run would send, without sending anything or writing a
 * file. Per model: where it runs and whether its settings are usable. Then the system prompt
 * (once per distinct length limit + language) and, per image, the exact user message that goes
 * with it. Read it before the first rated run; the description step itself is pinned in eval.md.
 * With `checks` (the CLI passes them), each model's check line too; a failed check is a problem.
 * With `power` (eval/power.ts powerLine; the CLI passes it), that line under the header.
 */
export function dryRun(
	images: EvalImage[], models: ModelSpec[], env: Record<string, string | undefined>, checks?: Map<string, ModelCheck>, power?: string,
): { text: string; problems: number } {
	const lines = [
		checks ? 'joplin-ai-alt-text eval DRY RUN: no image is sent, nothing is written (each Ollama was asked which models it has)'
			: 'joplin-ai-alt-text eval DRY RUN: nothing is sent, nothing is written',
		`images: ${images.length}  models: ${models.length}`,
	];
	// A warning, not a problem: on battery the run still works, only its speeds are off.
	if (power) lines.push(power);
	let problems = 0;
	const systems = new Map<string, { system: string; labels: string[] }>();
	for (const m of models) {
		const s = modelSettings(m, env);
		const issues = settingsProblems(s);
		problems += issues.length;
		lines.push(`model ${m.label}: ${s.provider} ${s.model} at ${s.endpoint} (${isLocalEndpoint(s.endpoint) ? 'on this computer' : 'REMOTE'})` +
			`, max ${s.maxChars} chars, language ${s.language}` + (issues.length ? ` - CANNOT RUN: ${issues.join(' ')}` : ' - ok'));
		const c = checks?.get(m.label);
		if (c) {
			if (!c.ok) problems++;
			lines.push(`  check: ${c.ok ? '' : 'CANNOT RUN: '}${c.line}`);
		}
		const key = `${s.maxChars}|${s.language}`;
		const entry = systems.get(key) ?? { system: buildPrompt({ noteTitle: '', textAround: '', maxChars: s.maxChars, language: s.language }).system, labels: [] };
		entry.labels.push(m.label);
		systems.set(key, entry);
	}
	for (const [key, { system, labels }] of systems) {
		const [maxChars, language] = key.split('|');
		lines.push('', `--- system prompt for ${labels.join(', ')} ---`, system);
		for (const img of images) {
			const { user } = buildPrompt({ noteTitle: img.noteTitle, textAround: img.textAround, maxChars: Number(maxChars), language });
			lines.push('', `--- ${img.id} (${img.file}, ${img.width}x${img.height}) ---`, user);
		}
	}
	return { text: lines.join('\n'), problems };
}
