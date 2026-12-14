// A stand-in for Joplin's plugin API, for tests. Records what the plugin registers and serves
// notes, resources and settings from memory. Images are fake: getSize reports the size given.

import { LOCKED_BODY_PLACEHOLDER } from './locked.ts';
import type { AiEmbeddingChunk, AiIndexStatus, AiSearchResult, FolderEntity, JoplinApi, NoteEntity, ResourceEntity } from './joplin.d.ts';

export type FakeNote = NoteEntity & { parent_id?: string };
type DialogResult = { id: string; formData?: Record<string, Record<string, string>> };

export interface FakeState {
	settings: Record<string, unknown>;
	note: NoteEntity | null;
	/** More notes (batch tests); `note` stays the selected one. Listed in this order. */
	notes: FakeNote[];
	folders: FolderEntity[];
	selectedFolder: FolderEntity | null;
	/** Every list call, for paging checks. */
	listCalls: { path: string[]; page?: number; limit?: number }[];
	resources: Record<string, ResourceEntity>;
	imageSize: Record<string, { width: number; height: number }>;
	registered: { sections: string[]; settings: string[]; commands: Record<string, () => Promise<void>>; menuItems: [string, string, string?][] };
	messages: string[];
	/** Every toast shown (progress messages). */
	toasts: { message: string; type?: string }[];
	/** v0.23.1: toasts sent while a plugin dialog was open. Joplin opens plugin dialogs with
	 * HTMLDialogElement.showModal(), so such a toast sits under the dialog's backdrop: none should be sent. */
	toastsUnderDialog: string[];
	/** Dialogs whose open() has not returned yet. */
	dialogsOpen: number;
	resized: { width?: number; height?: number }[];
	freed: string[];
	files: Map<string, Uint8Array>;
	/** What the next dialog "returns" when opened (default: Cancel). */
	dialogResponse?: DialogResult;
	/** Batch tests: answers used one per dialog, in order, before falling back to dialogResponse. */
	dialogResponses?: DialogResult[];
	dialogs: { created: string[]; html: string[]; buttons: { id: string; title?: string }[][] };
	puts: { path: string[]; body: Record<string, unknown> }[];
	/** Runs when a dialog opens: lets a test change the note while the user is "reviewing". */
	onDialogOpen?: () => void;
	/** v0.20.0: the user presses Cancel on the "Describing..." view, before the proposals arrive. */
	cancelWhileWorking?: boolean;
	onStart?: () => Promise<void>;
	/** Search tests: the "indexed" chunks. Toy scoring: share of query words found in the chunk. */
	searchIndex?: { noteId: string; chunkIndex: number; chunkText: string }[];
	/** Every ai.search call, for checks. */
	searchCalls: unknown[];
	/** What ai.getIndexStatus returns (default: ready, model "toy-word-overlap"); null = this Joplin has no getIndexStatus. */
	indexStatus?: AiIndexStatus | null;
	/** false = this Joplin has no ai.getEmbeddings (older 3.7 builds; tests the fallback). */
	withEmbeddings?: boolean;
	/** Most chunks getEmbeddings returns per page (Joplin caps at 5000); small values test paging. */
	embeddingsPageMax?: number;
	/** Every ai.getEmbeddings call, for checks. */
	embeddingCalls: unknown[];
	/** What joplin.versionInfo() reports as the app version; unset = no versionInfo at all. */
	version?: string;
	/** Dotted API paths this Joplin lacks (e.g. 'views.dialogs.showToast', 'ai'): removed. */
	missing?: string[];
	/** How the data API treats notes with `is_locked` set (Joplin's note lock, read in Joplin's source):
	 * '3.8' (default) lists them and returns a placeholder body; '3.7.16' leaves them out of lists and
	 * refuses to read their body. Both refuse to write it. workspace.selectedNote() returns the stored
	 * (cipher) body either way. */
	noteLockApi?: '3.7.16' | '3.8';
	// Trash and deletion, as Joplin's data API does them (src/trash.ts): lists leave out notes with
	// `deleted_time` set; reading or writing one note by id still works for a trashed note (with
	// `deleted_time` when asked for); a note not there at all throws "Not Found". Tests delete a
	// note by removing it from `notes` (or setting `note` to null) and trash it with `deleted_time`.
	/** true = behave like Joplin desktop's API proxy (sandboxProxy.js): every property looks
	 * present and callable; calling a missing one rejects with the main window's error. */
	proxy?: boolean;
}

/** The dialog's "Describing..." view has one button: Cancel (preview.ts reviewLive) or, in a batch, Stop (BatchDialog, v0.20.1). */
function isWorkingView(buttons: { id: string; title?: string }[]): boolean {
	return buttons.length === 1 && buttons[0].id === 'cancel' && (buttons[0].title === 'Cancel' || buttons[0].title === 'Stop');
}

export function fakeJoplin(init: Partial<FakeState> = {}): { api: JoplinApi; state: FakeState } {
	let pendingAnswer: (() => void) | null = null;
	const state: FakeState = {
		settings: {}, note: null, notes: [], folders: [], selectedFolder: null, listCalls: [], resources: {}, imageSize: {},
		registered: { sections: [], settings: [], commands: {}, menuItems: [] },
		messages: [], toasts: [], toastsUnderDialog: [], dialogsOpen: 0, resized: [], freed: [], files: new Map(),
		dialogs: { created: [], html: [], buttons: [] }, puts: [], searchCalls: [], embeddingCalls: [],
		...init,
	};
	let handles = 0;
	const sizeOf = new Map<string, { width: number; height: number }>();
	const api: JoplinApi = {
		plugins: {
			register: p => { state.onStart = p.onStart; },
			dataDir: async () => '/plugin-data',
		},
		settings: {
			registerSection: async name => { state.registered.sections.push(name); },
			registerSettings: async s => { state.registered.settings.push(...Object.keys(s)); },
			values: async keys => Object.fromEntries(keys.filter(k => k in state.settings).map(k => [k, state.settings[k]])),
		},
		commands: { register: async c => { state.registered.commands[c.name] = c.execute as () => Promise<void>; } },
		views: {
			menuItems: { create: async (id, cmd, loc) => { state.registered.menuItems.push([id, cmd, loc]); } },
			dialogs: {
				showMessageBox: async m => { state.messages.push(m); return 0; },
				showToast: async t => {
					state.toasts.push({ message: t.message, type: t.type });
					if (state.dialogsOpen > 0) state.toastsUnderDialog.push(t.message);
				},
				create: async id => {
					if (state.dialogs.created.includes(id)) throw new Error(`View already exists: ${id}`);
					state.dialogs.created.push(id);
					return `dialog:${id}`;
				},
				setHtml: async (_h, html) => { state.dialogs.html.push(html); return html; },
				setButtons: async (_h, buttons) => {
					state.dialogs.buttons.push(buttons);
					// v0.20.0: a dialog opened on the "working" view (Cancel only) is answered once it shows
					// something to act on, as a person would; see reviewLive.
					if (pendingAnswer && !isWorkingView(buttons)) { const answer = pendingAnswer; pendingAnswer = null; answer(); }
					return buttons;
				},
				open: async () => {
					state.dialogsOpen++;
					try {
						state.onDialogOpen?.();
						const respond = () => state.dialogResponses?.shift() ?? state.dialogResponse ?? { id: 'cancel' };
						const last = state.dialogs.buttons[state.dialogs.buttons.length - 1];
						if (state.cancelWhileWorking && last && isWorkingView(last)) return { id: 'cancel' };
						if (!last || !isWorkingView(last)) return respond();
						return await new Promise<DialogResult>(resolve => { pendingAnswer = () => resolve(respond()); });
					} finally {
						state.dialogsOpen--;
					}
				},
			},
		},
		workspace: {
			selectedNote: async () => (state.note ? { ...state.note } : null),
			selectedFolder: async () => (state.selectedFolder ? { ...state.selectedFolder } : null),
		},
		data: {
			get: async (path, query) => {
				let list = path[0] === 'notes' && path.length === 1 ? state.notes
					: path[0] === 'folders' && path.length === 3 && path[2] === 'notes' ? state.notes.filter(n => n.parent_id === path[1])
					: null;
				if (list) list = list.filter(n => !n.deleted_time);
				if (list && state.noteLockApi === '3.7.16') list = list.filter(n => !n.is_locked);
				if (list) {
					state.listCalls.push({ path, page: query?.page, limit: query?.limit });
					const limit = query?.limit ?? 100, page = query?.page ?? 1;
					const items = list.slice((page - 1) * limit, page * limit).map(n => ({ id: n.id, title: n.title }));
					return { items, has_more: page * limit < list.length };
				}
				if (path[0] === 'folders' && path.length === 2) {
					const f = state.folders.find(x => x.id === path[1]);
					if (!f) throw new Error('Not found');
					return { ...f };
				}
				if (path[0] === 'resources' && path.length === 2) {
					const r = state.resources[path[1]];
					if (!r) throw new Error('Not found');
					return r;
				}
				if (path[0] === 'notes' && path.length === 2) {
					const n = state.note && state.note.id === path[1] ? state.note : state.notes.find(x => x.id === path[1]);
					if (!n) throw new Error('Not Found'); // Joplin's ErrorNotFound message
					const trash = query?.fields?.includes('deleted_time') ? { deleted_time: n.deleted_time ?? 0 } : {};
					if (n.is_locked && query?.fields?.includes('body')) {
						if (state.noteLockApi === '3.7.16') throw new Error('The body of a locked note cannot be read through the API');
						return { id: n.id, title: n.title, body: LOCKED_BODY_PLACEHOLDER, ...trash };
					}
					return n === state.note ? { ...state.note, ...trash } : { id: n.id, title: n.title, body: n.body, ...trash };
				}
				throw new Error(`fake data.get: ${path.join('/')}`);
			},
			put: async (path, _query, body) => {
				const target = path[0] === 'notes' ? (state.note?.id === path[1] ? state.note : state.notes.find(x => x.id === path[1])) : undefined;
				if (path[0] === 'notes' && !target) throw new Error('Not Found'); // Joplin's ErrorNotFound message
				if (target?.is_locked && 'body' in body) throw new Error('The body of a locked note cannot be modified through the API');
				state.puts.push({ path, body });
				if (path[0] === 'notes' && state.note && state.note.id === path[1] && typeof body.body === 'string') state.note.body = body.body;
				const n = path[0] === 'notes' ? state.notes.find(x => x.id === path[1]) : undefined;
				if (n && typeof body.body === 'string') n.body = body.body;
				return {};
			},
		},
		imaging: {
			createFromResource: async id => {
				const h = `h${++handles}`;
				sizeOf.set(h, state.imageSize[id] ?? { width: 100, height: 100 });
				return h;
			},
			getSize: async h => sizeOf.get(h)!,
			resize: async (h, o) => {
				state.resized.push(o);
				const s = sizeOf.get(h)!;
				const nh = `h${++handles}`;
				sizeOf.set(nh, { width: o.width!, height: Math.round(s.height * o.width! / s.width) });
				return nh;
			},
			toJpgFile: async (h, path) => {
				const s = sizeOf.get(h)!;
				state.files.set(path, new TextEncoder().encode(`JPEG ${s.width}x${s.height}`));
			},
			free: async hs => { state.freed.push(...(Array.isArray(hs) ? hs : [hs])); },
		},
		require: (name: string) => {
			if (name !== 'fs-extra') throw new Error(`fake require: ${name}`);
			return {
				readFile: async (p: string) => {
					const f = state.files.get(p);
					if (!f) throw new Error(`ENOENT ${p}`);
					return f;
				},
				remove: async (p: string) => { state.files.delete(p); },
				outputFile: async (p: string, data: string | Uint8Array) => { state.files.set(p, typeof data === 'string' ? new TextEncoder().encode(data) : new Uint8Array(data)); },
			};
		},
	};
	if (state.searchIndex) {
		api.ai = {
			search: async options => {
				state.searchCalls.push(options);
				const words = ('text' in options.query ? options.query.text : '').toLowerCase().split(/\s+/).filter(Boolean);
				const scope = options.scope;
				const out: AiSearchResult[] = [];
				for (const c of state.searchIndex!) {
					if (scope?.type === 'note' && c.noteId !== scope.noteId) continue;
					const text = c.chunkText.toLowerCase();
					const score = words.length ? words.filter(w => text.includes(w)).length / words.length : 0;
					if (score > 0) out.push({ ...c, score });
				}
				return out.sort((a, b) => b.score - a.score);
			},
		};
		if (state.withEmbeddings !== false) {
			// Pages by position in the index; the cursor is that position as a string.
			api.ai.getEmbeddings = async (options = {}) => {
				state.embeddingCalls.push(options);
				const all = state.searchIndex!.filter(c => !options.noteIds || options.noteIds.includes(c.noteId));
				const start = options.cursor ? Number(options.cursor) : 0;
				const size = Math.min(options.limit ?? 500, 5000, state.embeddingsPageMax ?? 5000);
				const chunks: AiEmbeddingChunk[] = all.slice(start, start + size).map(c => ({ ...c, vector: [1, 0] }));
				const next = start + size;
				return { modelId: 'toy-word-overlap', dimension: 2, chunks, ...(next < all.length ? { nextCursor: String(next) } : {}) };
			};
		}
		if (state.indexStatus !== null) {
			api.ai.getIndexStatus = async () => state.indexStatus ?? {
				ready: true, state: 'ready', modelId: 'toy-word-overlap',
				notesIndexed: new Set(state.searchIndex!.map(c => c.noteId)).size, totalNotes: state.notes.length,
			};
		}
	}
	if (state.version !== undefined) api.versionInfo = async () => ({ version: state.version!, platform: 'desktop' });
	for (const path of state.missing ?? []) {
		const parts = path.split('.');
		const parent = parts.slice(0, -1).reduce<any>((o, k) => o?.[k], api);
		if (parent) delete parent[parts[parts.length - 1]];
	}
	return { api: state.proxy ? sandboxProxyLike(api) : api, state };
}

/**
 * Wraps `api` the way Joplin desktop hands it to a plugin: every property read gives something
 * truthy and callable, whether or not the API has it; calling a path the API lacks rejects with
 * the error text of @joplin/lib services/plugins/utils/executeSandboxCall.ts.
 */
export function sandboxProxyLike(api: JoplinApi): JoplinApi {
	const wrap = (path: string[]): unknown => {
		const call = (...args: unknown[]) => {
			let parent: any = null;
			let fn: any = api;
			for (const part of path) {
				parent = fn;
				fn = fn?.[part];
				if (!fn) return Promise.reject(new Error(`Property or method "${part}" does not exist in "${path.join('.')}"`));
			}
			return Promise.resolve().then(() => fn.apply(parent, args));
		};
		return new Proxy(call, {
			// 'then' stays undefined so a stray `await` on a namespace doesn't hang (the real proxy
			// has the same trap, but plugins never await a namespace).
			get: (_t, prop) => (typeof prop === 'symbol' || prop === 'then' ? undefined : wrap([...path, prop])),
		});
	};
	// require() runs inside the plugin's own window in real Joplin, not through the proxy.
	return new Proxy({} as JoplinApi, {
		get: (_t, prop) => (prop === 'require' ? api.require : typeof prop === 'symbol' || prop === 'then' ? undefined : wrap([prop])),
	});
}
