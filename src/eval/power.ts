// Is this computer plugged in, and is macOS Low Power Mode on? Every eval run prints it beside
// its speed numbers, because a seconds-per-image figure means little without it.
//
// Why (user feedback, 2026-12-13): on the author's Mac (Apple M3, macOS 14.6, qwen2.5vl:3b) a
// bare Ollama call, with no plugin involved, took about 20-25 s per image on battery with Low
// Power Mode on, against about 8 s plugged in earlier the same day. A speed measured that way
// would be blamed on the model or the plugin.
//
// How: `pmset -g batt` says which source the Mac is drawing from ("Now drawing from 'AC Power'"
// or "'Battery Power'") and the charge; `pmset -g` lists the settings in force for that source,
// including `lowpowermode 0|1`. Some Macs list `powermode 0|1|2` instead (0 automatic, 1 low,
// 2 high power; read from Apple's pmset output as reported by users, UNCHECKED on such a Mac).
// Anything else (not macOS, pmset missing or failing) is "not checked", never a guess.
// Nothing here changes a setting.

import { execFileSync } from 'node:child_process';

export interface PowerState {
	source: 'ac' | 'battery' | 'unknown';
	/** null = pmset didn't say. */
	lowPower: boolean | null;
	/** Battery charge in %, when pmset prints one. */
	percent: number | null;
}

/** Reads the text of `pmset -g batt` and `pmset -g`. */
export function parsePmset(batt: string, settings: string): PowerState {
	const from = /Now drawing from '([^']+)'/.exec(batt)?.[1] ?? '';
	const source = /^AC/i.test(from) ? 'ac' : /^Battery/i.test(from) ? 'battery' : 'unknown';
	const pct = /(\d{1,3})%/.exec(batt);
	const low = /^\s*lowpowermode\s+(\d+)\s*$/m.exec(settings);
	const mode = /^\s*powermode\s+(\d+)\s*$/m.exec(settings);
	const lowPower = low ? low[1] === '1' : mode ? mode[1] === '1' : null;
	return { source, lowPower, percent: pct ? Number(pct[1]) : null };
}

export type Run = (args: string[]) => string;

const pmset: Run = args => execFileSync('pmset', args, { encoding: 'utf8', timeout: 3000, stdio: ['ignore', 'pipe', 'ignore'] });

/** null when not on macOS; { source: 'unknown', lowPower: null } when pmset fails. */
export function readPower(platform: string = process.platform, run: Run = pmset): PowerState | null {
	if (platform !== 'darwin') return null;
	try {
		return parsePmset(run(['-g', 'batt']), run(['-g']));
	} catch {
		return { source: 'unknown', lowPower: null, percent: null };
	}
}

/** True when speed numbers taken now are not comparable with a plugged-in run. */
export function slowPower(p: PowerState | null): boolean {
	return !!p && (p.source === 'battery' || p.lowPower === true);
}

/** One line for the eval's output, e.g. "power: plugged in, Low Power Mode off". */
export function powerLine(p: PowerState | null): string {
	if (!p) return 'power: not checked (not macOS)';
	if (p.source === 'unknown' && p.lowPower === null) return 'power: not checked (pmset gave no answer)';
	const src = p.source === 'ac' ? 'plugged in' : p.source === 'battery' ? `ON BATTERY${p.percent === null ? '' : ` (${p.percent}%)`}` : 'power source unknown';
	const low = p.lowPower === null ? 'Low Power Mode not reported' : p.lowPower ? 'Low Power Mode ON' : 'Low Power Mode off';
	const warn = slowPower(p)
		? ' - speeds measured now are NOT comparable with a plugged-in run; plug in and turn Low Power Mode off (System Settings > Battery) for the real run'
		: '';
	return `power: ${src}, ${low}${warn}`;
}
