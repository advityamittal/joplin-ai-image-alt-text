// v0.21.0: load the Ollama model as soon as Joplin starts (user request, 2026-12-13), and remember how long images take, so
// the "Describing..." dialog can tell the user what to expect. On a MacBook Air M3 (2026-12-13): a cold
// load took ~33 s; a loaded qwen2.5vl:3b took ~8 s per image (runs/2026-12-13-v0.20.0-rerun-and-speed.md).

import type { JoplinApi } from './joplin.d.ts';
import { readSettings, settingsProblems, SETTING_KEYS, type Settings } from './settings.ts';
import { warmUp, type VisionOptions } from './vision.ts';

export type WarmState = { status: 'idle' | 'loading' | 'ready' | 'failed'; model?: string; seconds?: number; error?: string };

let state: WarmState = { status: 'idle' };
const recent: number[] = [];

export function warmState(): WarmState {
	return { ...state };
}

/** Whether a start-up load should run for these settings (Ollama, a model chosen, allowed endpoint, setting on). */
export function shouldPreload(s: Settings): boolean {
	return s.preloadOnStart && s.provider === 'ollama' && !!s.model && settingsProblems(s).length === 0 && s.keepLoadedMinutes > 0;
}

/** Starts loading the model in the background; never throws, never blocks the caller. */
export function startWarmUp(api: JoplinApi, opts: VisionOptions = {}): Promise<WarmState> {
	return (async () => {
		let s: Settings;
		try {
			s = readSettings(await api.settings.values(SETTING_KEYS));
		} catch {
			return warmState();
		}
		if (!shouldPreload(s)) return warmState();
		if (state.status === 'loading' && state.model === s.model) return warmState();
		state = { status: 'loading', model: s.model };
		try {
			const seconds = await warmUp(s, opts);
			state = { status: 'ready', model: s.model, seconds };
		} catch (e) {
			state = { status: 'failed', model: s.model, error: e instanceof Error ? e.message : String(e) };
		}
		return warmState();
	})();
}

/** Seconds one image took (model + shrinking), from a finished run. */
export function recordImageSeconds(seconds: number): void {
	if (!(seconds > 0) || !Number.isFinite(seconds)) return;
	recent.push(seconds);
	if (recent.length > 10) recent.shift();
}

/** The median seconds per image in this Joplin session, or null before the first run. */
export function typicalImageSeconds(): number | null {
	if (!recent.length) return null;
	const sorted = [...recent].sort((a, b) => a - b);
	return sorted[Math.floor(sorted.length / 2)];
}

/** What the "Describing..." dialog says to expect. */
export function expectationLine(model: string, images: number): string {
	const typical = typicalImageSeconds();
	if (state.status === 'loading' && state.model === model) {
		return 'The model is still loading (it started when Joplin opened); the first image waits for it.';
	}
	if (typical !== null) {
		const total = Math.max(1, Math.round(typical * images));
		return `Usually about ${Math.round(typical)} s per image on this computer${images > 1 ? ` (about ${total} s for these ${images})` : ''}.`;
	}
	return 'Usually several seconds per image; the first one can take longer if the model has to load.';
}

/** Tests only. */
export function resetWarmUpForTests(): void {
	state = { status: 'idle' };
	recent.length = 0;
}
