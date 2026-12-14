// Plugin settings: what the user configures, defaults, and the checks run before any image
// leaves the computer. Joplin's AI spec: "Offline by default: User must explicitly grant
// permission to use online features", so a non-local endpoint needs `allowRemote`.

import type { SettingItem } from './joplin.d.ts';

export const SECTION = 'aiAltText';

export type Provider = 'ollama' | 'openai';

export interface Settings {
	provider: Provider;
	endpoint: string;
	model: string;
	apiKey: string;
	allowRemote: boolean;
	maxChars: number;
	language: string;
	maxImageSide: number;
	preloadOnStart: boolean;
	keepLoadedMinutes: number;
}

export const DEFAULT_ENDPOINT: Record<Provider, string> = {
	ollama: 'http://localhost:11434',
	openai: 'https://api.openai.com/v1',
};

const key = (k: keyof Settings) => `${SECTION}.${k}`;

export const SETTING_ITEMS: Record<string, SettingItem> = {
	[key('provider')]: {
		value: 'ollama', type: 2, public: true, section: SECTION, isEnum: true,
		options: { ollama: 'Ollama (runs on this computer)', openai: 'OpenAI-compatible API (OpenAI, LM Studio, llama.cpp, vLLM)' },
		label: 'Vision model provider',
	},
	[key('endpoint')]: {
		value: '', type: 2, public: true, section: SECTION,
		label: 'Endpoint URL',
		description: 'Leave empty for the provider default (Ollama: http://localhost:11434, OpenAI: https://api.openai.com/v1).',
	},
	[key('model')]: {
		value: '', type: 2, public: true, section: SECTION,
		label: 'Model',
		description: 'A model that accepts images, e.g. an Ollama vision model you have pulled.',
	},
	[key('apiKey')]: {
		value: '', type: 2, public: true, section: SECTION, secure: true,
		label: 'API key (OpenAI-compatible only)',
	},
	[key('allowRemote')]: {
		value: false, type: 3, public: true, section: SECTION,
		label: 'Allow sending images to a model that is not on this computer',
		description: 'Off by default. While off, only localhost endpoints are used.',
	},
	[key('maxChars')]: {
		value: 250, type: 1, public: true, section: SECTION, minimum: 40, maximum: 1000,
		label: 'Maximum alt text length (characters)',
	},
	[key('language')]: {
		value: 'en', type: 2, public: true, section: SECTION,
		label: 'Alt text language (e.g. en, fr, de)',
	},
	[key('maxImageSide')]: {
		value: 1024, type: 1, public: true, section: SECTION, advanced: true, minimum: 256, maximum: 4096,
		label: 'Shrink images to at most this many pixels on the longest side before sending',
	},
};

// v0.21.0 (user request, 2026-12-13: load the local model as soon as Joplin starts). Measured on a
// MacBook Air M3: a cold Ollama load took ~33 s; a loaded model ~8 s per image.
SETTING_ITEMS[key('preloadOnStart')] = {
	value: true, type: 3, public: true, section: SECTION,
	label: 'Load the model when Joplin starts (Ollama)',
	description: 'So the first description is fast. The model then uses its memory (about 3 GB for a 3B model) until Ollama unloads it.',
};
SETTING_ITEMS[key('keepLoadedMinutes')] = {
	value: 30, type: 1, public: true, section: SECTION, advanced: true, minimum: 0, maximum: 1440,
	label: 'Keep the model loaded for this many minutes after use (Ollama; 0 = unload at once)',
};

export const SETTING_KEYS = Object.keys(SETTING_ITEMS);

/** Settings from Joplin's raw values, with defaults filled in and numbers clamped. */
export function readSettings(raw: Record<string, unknown>): Settings {
	const get = (k: keyof Settings) => raw[key(k)] ?? SETTING_ITEMS[key(k)].value;
	const provider: Provider = get('provider') === 'openai' ? 'openai' : 'ollama';
	const endpoint = String(get('endpoint') ?? '').trim().replace(/\/+$/, '') || DEFAULT_ENDPOINT[provider];
	return {
		provider,
		endpoint,
		model: String(get('model') ?? '').trim(),
		apiKey: String(get('apiKey') ?? ''),
		allowRemote: get('allowRemote') === true,
		maxChars: clampInt(get('maxChars'), 40, 1000, 250),
		language: String(get('language') ?? '').trim() || 'en',
		maxImageSide: clampInt(get('maxImageSide'), 256, 4096, 1024),
		preloadOnStart: get('preloadOnStart') !== false,
		keepLoadedMinutes: clampInt(get('keepLoadedMinutes'), 0, 1440, 30),
	};
}

/** True for loopback hosts: localhost, 127.x.x.x, ::1. */
export function isLocalEndpoint(url: string): boolean {
	let host: string;
	try {
		host = new URL(url).hostname.toLowerCase();
	} catch {
		return false;
	}
	return host === 'localhost' || host.endsWith('.localhost') || /^127(\.\d{1,3}){3}$/.test(host) || host === '[::1]' || host === '::1';
}

/** Problems that stop a run before any image is read; [] when ready. */
export function settingsProblems(s: Settings): string[] {
	const problems: string[] = [];
	let valid = true;
	try {
		const u = new URL(s.endpoint);
		if (u.protocol !== 'http:' && u.protocol !== 'https:') valid = false;
	} catch {
		valid = false;
	}
	if (!valid) problems.push(`The endpoint "${s.endpoint}" is not an http(s) URL.`);
	else if (!s.allowRemote && !isLocalEndpoint(s.endpoint)) {
		problems.push(`${s.endpoint} is not on this computer. Turn on "Allow sending images to a model that is not on this computer" to use it.`);
	}
	if (!s.model) problems.push('Choose a vision model in Tools > Options > AI Alt Text.');
	if (s.provider === 'openai' && !s.apiKey && !isLocalEndpoint(s.endpoint)) {
		problems.push('This OpenAI-compatible endpoint needs an API key.');
	}
	return problems;
}

function clampInt(v: unknown, min: number, max: number, fallback: number): number {
	const n = typeof v === 'number' ? v : Number(v);
	if (!Number.isFinite(n)) return fallback;
	return Math.min(max, Math.max(min, Math.round(n)));
}
