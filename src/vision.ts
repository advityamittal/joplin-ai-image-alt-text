// Talks to the vision model the user chose: Ollama's /api/chat or an OpenAI-compatible
// /chat/completions endpoint (OpenAI, LM Studio, llama.cpp server, vLLM). One image per call.
// The words sent (system + user text) come from core/altText.ts; this file only moves them.
// `fetch` is injectable so the clients can be tested against a local mock server.

import { isLocalEndpoint, settingsProblems, type Settings } from './settings.ts';

export interface VisionRequest {
	system: string;
	user: string;
	imageBase64Jpeg: string;
}

export interface VisionOptions {
	fetch?: typeof fetch;
	/** Per attempt. Local models can take a while on first load. */
	timeoutMs?: number;
	/** Extra attempts after a network error, a timeout, 429 or 5xx. Never after 4xx. */
	retries?: number;
	retryDelayMs?: number;
	maxTokens?: number;
}

export type VisionErrorKind = 'config' | 'network' | 'timeout' | 'auth' | 'model' | 'http' | 'response';

export class VisionError extends Error {
	readonly kind: VisionErrorKind;
	readonly status?: number;
	constructor(kind: VisionErrorKind, message: string, status?: number) {
		super(message);
		this.name = 'VisionError';
		this.kind = kind;
		this.status = status;
	}
}

/** Largest image (as base64) sent in one call: images are shrunk to <= 4096 px JPEGs first. */
export const MAX_IMAGE_BASE64 = 8 * 1024 * 1024;
/** v0.22.0: what to do when Ollama doesn't answer (a user saw only "Is Ollama running?", 2026-12-13). */
export const OLLAMA_HOWTO = 'Open the Ollama app (or run "ollama serve" in a terminal), then try again. ' +
	'Not installed? Get it at ollama.com. Tools > Check AI Alt Text model connection tests the setup.';

/** v0.22.0: a quick "is Ollama answering?" (GET /api/version, ~2 s timeout, no retry). */
export async function ollamaAnswers(s: Settings, opts: VisionOptions = {}): Promise<boolean> {
	try {
		await send(s, { url: `${s.endpoint}/api/version`, method: 'GET', headers: {} }, { ...opts, retries: 0, timeoutMs: Math.min(opts.timeoutMs ?? 2_000, 2_000) });
		return true;
	} catch {
		return false;
	}
}

export const DEFAULTS = { timeoutMs: 180_000, retries: 1, retryDelayMs: 1_000, maxTokens: 300 };

interface HttpRequest {
	url: string;
	method: 'GET' | 'POST';
	headers: Record<string, string>;
	body?: string;
}

/** The HTTP request for one image, per provider. */
export function buildRequest(s: Settings, req: VisionRequest, maxTokens = DEFAULTS.maxTokens): HttpRequest {
	if (s.provider === 'ollama') {
		return {
			url: `${s.endpoint}/api/chat`,
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({
				model: s.model,
				stream: false,
				messages: [
					{ role: 'system', content: req.system },
					{ role: 'user', content: req.user, images: [req.imageBase64Jpeg] },
				],
				options: { num_predict: maxTokens },
				// v0.21.0: Ollama unloads a model 5 min after its last use by default; reloading took ~33 s on
				// a MacBook Air M3. Keep it loaded for the user's setting instead (Ollama API: keep_alive, e.g. "30m").
				keep_alive: `${s.keepLoadedMinutes ?? 30}m`,
			}),
		};
	}
	return {
		url: `${s.endpoint}/chat/completions`,
		method: 'POST',
		headers: authHeaders(s, { 'Content-Type': 'application/json' }),
		body: JSON.stringify({
			model: s.model,
			max_tokens: maxTokens,
			messages: [
				{ role: 'system', content: req.system },
				{
					role: 'user',
					content: [
						{ type: 'text', text: req.user },
						{ type: 'image_url', image_url: { url: `data:image/jpeg;base64,${req.imageBase64Jpeg}` } },
					],
				},
			],
		}),
	};
}

/** The model's text from a provider's JSON reply. */
export function parseReply(provider: Settings['provider'], json: any): string {
	if (provider === 'ollama') {
		const text = json?.message?.content;
		if (typeof text === 'string') return text;
	} else {
		const content = json?.choices?.[0]?.message?.content;
		if (typeof content === 'string') return content;
		if (Array.isArray(content)) {
			return content.filter((p: any) => p?.type === 'text' && typeof p.text === 'string').map((p: any) => p.text).join('');
		}
	}
	throw new VisionError('response', 'The model replied in a format this plugin does not understand.');
}

/** Sends one image and its prompt; returns the model's raw text (clean-up happens elsewhere). */
export async function describeImage(s: Settings, req: VisionRequest, opts: VisionOptions = {}): Promise<string> {
	const problems = settingsProblems(s);
	if (problems.length) throw new VisionError('config', problems.join(' '));
	if (!req.imageBase64Jpeg) throw new VisionError('config', 'No image data to send.');
	if (req.imageBase64Jpeg.length > MAX_IMAGE_BASE64) {
		throw new VisionError('config', `The image is too large to send (${Math.round(req.imageBase64Jpeg.length / 1024)} KB as base64; limit ${MAX_IMAGE_BASE64 / 1024} KB). Lower the image size setting.`);
	}
	const json = await send(s, buildRequest(s, req, opts.maxTokens ?? DEFAULTS.maxTokens), opts);
	return parseReply(s.provider, json);
}

/**
 * v0.21.0: loads the Ollama model into memory without describing anything, so the first real image
 * doesn't wait for the load. Ollama loads a model on a /api/generate request with no prompt and
 * keeps it for `keep_alive` (Ollama API docs, "Load a model"). Only for Ollama, only when the
 * settings would allow a real request (local endpoint, or remote allowed). Returns the seconds it
 * took; throws VisionError like any other call.
 */
export async function warmUp(s: Settings, opts: VisionOptions = {}): Promise<number> {
	const problems = settingsProblems(s);
	if (problems.length) throw new VisionError('config', problems.join(' '));
	if (s.provider !== 'ollama') throw new VisionError('config', 'Loading the model ahead of time is only for Ollama.');
	const t0 = Date.now();
	await send(s, {
		url: `${s.endpoint}/api/generate`, method: 'POST', headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify({ model: s.model, keep_alive: `${s.keepLoadedMinutes}m` }),
	}, { ...opts, retries: 0, timeoutMs: opts.timeoutMs ?? 300_000 });
	return (Date.now() - t0) / 1000;
}

/** Checks the endpoint answers and the chosen model is there. Returns a line for the user. */
export async function checkConnection(s: Settings, opts: VisionOptions = {}): Promise<string> {
	const problems = settingsProblems(s);
	if (problems.length) throw new VisionError('config', problems.join(' '));
	const where = isLocalEndpoint(s.endpoint) ? 'on this computer' : 'remote';
	if (s.provider === 'ollama') {
		const json = await send(s, { url: `${s.endpoint}/api/tags`, method: 'GET', headers: {} }, { ...opts, timeoutMs: opts.timeoutMs ?? 15_000 });
		const names: string[] = (json?.models ?? []).map((m: any) => String(m?.name ?? m?.model ?? ''));
		if (!names.some(n => sameOllamaModel(n, s.model))) {
			throw new VisionError('model', `Ollama is running, but the model "${s.model}" is not installed. Run: ollama pull ${s.model}` +
				(names.length ? ` (installed: ${names.slice(0, 8).join(', ')})` : ''));
		}
		return `Connected to Ollama at ${s.endpoint} (${where}); model "${s.model}" is installed${await ollamaReadsImages(s, opts)}.`;
	}
	try {
		const json = await send(s, { url: `${s.endpoint}/models`, method: 'GET', headers: authHeaders(s, {}) }, { ...opts, timeoutMs: opts.timeoutMs ?? 15_000 });
		const ids: string[] = (json?.data ?? []).map((m: any) => String(m?.id ?? ''));
		if (ids.length && !ids.includes(s.model)) {
			throw new VisionError('model', `${s.endpoint} answered, but it does not list the model "${s.model}".`);
		}
		return `Connected to ${s.endpoint} (${where})` + (ids.length ? `; model "${s.model}" is available.` : '.');
	} catch (e) {
		// Some OpenAI-compatible servers have no /models; the server still answered.
		if (e instanceof VisionError && e.kind === 'model' && e.status === 404) {
			return `Connected to ${s.endpoint} (${where}); it cannot list models, so "${s.model}" is checked on first use.`;
		}
		throw e;
	}
}

/**
 * Asks Ollama for the model's metadata (POST /api/show; no image, no generation) and refuses a
 * model that can't read images. Ollama lists `capabilities` there since 0.6.4 (ollama/ollama
 * e172f095, 2025-04-01) and marks image models with "vision" (types/model/capability.go). An
 * older Ollama, or one that can't answer, isn't refused: the first image will tell. Returns the
 * end of the check's sentence.
 */
async function ollamaReadsImages(s: Settings, opts: VisionOptions): Promise<string> {
	let json: any;
	try {
		json = await send(s, { url: `${s.endpoint}/api/show`, method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ model: s.model }) },
			{ ...opts, retries: 0, timeoutMs: opts.timeoutMs ?? 15_000 });
	} catch (e) {
		if (e instanceof VisionError && (e.kind === 'network' || e.kind === 'timeout')) throw e;
		return '; Ollama did not say whether it reads images, so that shows on the first image';
	}
	const caps = Array.isArray(json?.capabilities) ? json.capabilities.map((c: unknown) => String(c)) : null;
	if (!caps) return '; this Ollama does not report whether a model reads images (Ollama 0.6.4 or later does), so that shows on the first image';
	if (!caps.includes('vision')) {
		throw new VisionError('model', `Ollama has the model "${s.model}", but it cannot read images (it lists: ${caps.join(', ') || 'nothing'}). ` +
			'Choose a model whose "ollama show" lists vision under Capabilities.');
	}
	return ' and reads images';
}

function sameOllamaModel(installed: string, wanted: string): boolean {
	const tag = (n: string) => (n.includes(':') ? n : `${n}:latest`);
	return tag(installed) === tag(wanted);
}

function authHeaders(s: Settings, headers: Record<string, string>): Record<string, string> {
	return s.apiKey ? { ...headers, Authorization: `Bearer ${s.apiKey}` } : headers;
}

async function send(s: Settings, r: HttpRequest, opts: VisionOptions): Promise<any> {
	const doFetch = opts.fetch ?? globalThis.fetch;
	const attempts = 1 + Math.max(0, opts.retries ?? DEFAULTS.retries);
	const timeoutMs = opts.timeoutMs ?? DEFAULTS.timeoutMs;
	const delay = opts.retryDelayMs ?? DEFAULTS.retryDelayMs;
	let last: VisionError | null = null;
	for (let attempt = 1; attempt <= attempts; attempt++) {
		if (attempt > 1 && delay > 0) await new Promise(resolve => setTimeout(resolve, delay * (attempt - 1)));
		const controller = new AbortController();
		const timer = setTimeout(() => controller.abort(), timeoutMs);
		try {
			let response: Response;
			try {
				response = await doFetch(r.url, { method: r.method, headers: r.headers, body: r.body, signal: controller.signal });
			} catch (e) {
				last = controller.signal.aborted
					? new VisionError('timeout', `${providerName(s)} did not answer within ${Math.round(timeoutMs / 1000)} s.`)
					: new VisionError('network', `Could not reach ${providerName(s)} at ${s.endpoint}.` +
						(s.provider === 'ollama' ? ` Is Ollama running? ${OLLAMA_HOWTO}` : ''));
				continue;
			}
			const text = await response.text();
			if (response.ok) {
				try {
					return JSON.parse(text);
				} catch {
					throw new VisionError('response', `${providerName(s)} sent a reply that is not JSON.`);
				}
			}
			const err = httpError(s, response.status, text);
			if (response.status === 429 || response.status >= 500) {
				last = err;
				continue;
			}
			throw err;
		} catch (e) {
			if (controller.signal.aborted && !(e instanceof VisionError)) {
				last = new VisionError('timeout', `${providerName(s)} did not answer within ${Math.round(timeoutMs / 1000)} s.`);
				continue;
			}
			if (e instanceof VisionError) throw e;
			throw new VisionError('network', `The connection to ${providerName(s)} failed while reading its reply.`);
		} finally {
			clearTimeout(timer);
		}
	}
	throw last ?? new VisionError('network', `Could not reach ${providerName(s)}.`);
}

function httpError(s: Settings, status: number, body: string): VisionError {
	const detail = serverMessage(body);
	if (status === 401 || status === 403) {
		return new VisionError('auth', `${providerName(s)} refused the request (HTTP ${status}): check the API key.${detail ? ` Server said: ${detail}` : ''}`, status);
	}
	if (status === 404) {
		const msg = s.provider === 'ollama'
			? `Ollama does not have the model "${s.model}". Run: ollama pull ${s.model}`
			: `Not found at ${s.endpoint} (HTTP 404): check the endpoint URL and the model name.`;
		return new VisionError('model', detail ? `${msg} Server said: ${detail}` : msg, status);
	}
	return new VisionError('http', `${providerName(s)} answered HTTP ${status}.${detail ? ` Server said: ${detail}` : ''}`, status);
}

/** The error text a server put in its reply, shortened; never the request (which holds the key). */
function serverMessage(body: string): string {
	let msg = body;
	try {
		const j = JSON.parse(body);
		msg = typeof j?.error === 'string' ? j.error : typeof j?.error?.message === 'string' ? j.error.message : typeof j?.message === 'string' ? j.message : body;
	} catch { /* plain text */ }
	msg = msg.replace(/\s+/g, ' ').trim();
	return msg.length > 200 ? `${msg.slice(0, 200)}…` : msg;
}

function providerName(s: Settings): string {
	return s.provider === 'ollama' ? 'Ollama' : 'The model server';
}
