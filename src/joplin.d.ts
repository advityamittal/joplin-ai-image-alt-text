// The parts of Joplin's plugin API this plugin uses, typed by hand from the published API
// (joplinapp.org/api/references/plugin_api/classes/joplin.html; generator-joplin @ 4065228).
// Joplin provides the `joplin` object at run time.

export interface SettingItem {
	value: unknown;
	type: 1 | 2 | 3; // Int, String, Bool
	public: boolean;
	label: string;
	description?: string;
	section?: string;
	isEnum?: boolean;
	options?: Record<string, string>;
	secure?: boolean;
	advanced?: boolean;
	minimum?: number;
	maximum?: number;
}

export interface NoteEntity {
	id: string;
	title: string;
	body: string;
	/** Joplin 3.7.16+ (note lock): 1 when the note is locked. Present on workspace.selectedNote();
	 * never requested from the data API (older Joplin has no such column). */
	is_locked?: number;
	/** Joplin 3.0+ (trash): when the note was moved to the trash; 0 when it is not in the trash.
	 * Requested from the data API only where a note is re-read (the plugin needs Joplin 3.2+). */
	deleted_time?: number;
}

export interface ResourceEntity {
	id: string;
	title: string;
	mime: string;
	size?: number;
}

export interface FolderEntity {
	id: string;
	title: string;
}

/** One page of a list endpoint (notes, folders/:id/notes): Joplin pages 100 items at most. */
export interface Paged<T> {
	items: T[];
	has_more: boolean;
}

export type ImageHandle = string;
export type ViewHandle = string;

export interface JoplinApi {
	plugins: {
		register(plugin: { onStart(): Promise<void> }): void;
		dataDir(): Promise<string>;
	};
	settings: {
		registerSection(name: string, section: { label: string; iconName?: string; description?: string }): Promise<void>;
		registerSettings(settings: Record<string, SettingItem>): Promise<void>;
		values(keys: string[]): Promise<Record<string, unknown>>;
		/** Called when settings change; `keys` are the changed setting names (JoplinSettings.onChange). */
		onChange?(handler: (event: { keys: string[] }) => void): Promise<void>;
	};
	commands: {
		register(command: { name: string; label: string; iconName?: string; execute(...args: unknown[]): Promise<void> }): Promise<void>;
	};
	views: {
		menuItems: {
			create(id: string, commandName: string, location?: string): Promise<void>;
		};
		dialogs: {
			showMessageBox(message: string): Promise<number>;
			/** A notice in a corner of the window that goes away by itself (generator-joplin 3.3.1+ api/JoplinViewsDialogs.d.ts). */
			showToast?(toast: { message: string; type?: 'info' | 'success' | 'error'; duration?: number }): Promise<void>;
			create(id: string): Promise<ViewHandle>;
			/** false: a big dialog instead of fitting its content (API doc: 90vw x 80vh; the 3.7.24 stylesheet: 90vw x 90vh). */
			setFitToContent?(handle: ViewHandle, status: boolean): Promise<boolean>;
			setHtml(handle: ViewHandle, html: string): Promise<string>;
			setButtons(handle: ViewHandle, buttons: { id: string; title?: string }[]): Promise<{ id: string; title?: string }[]>;
			/** Resolves when the dialog closes: the button pressed and, if the HTML has forms, their values by form name. */
			open(handle: ViewHandle): Promise<{ id: string; formData?: Record<string, Record<string, string>> }>;
		};
	};
	workspace: {
		selectedNote(): Promise<NoteEntity | null>;
		selectedFolder(): Promise<FolderEntity | null>;
	};
	data: {
		get(path: string[], query?: { fields?: string[]; page?: number; limit?: number; order_by?: string; order_dir?: 'ASC' | 'DESC' }): Promise<any>;
		put(path: string[], query: unknown, body: Record<string, unknown>): Promise<any>;
	};
	imaging: {
		createFromResource(resourceId: string): Promise<ImageHandle>;
		getSize(handle: ImageHandle): Promise<{ width: number; height: number }>;
		resize(handle: ImageHandle, options: { width?: number; height?: number }): Promise<ImageHandle>;
		toJpgFile(handle: ImageHandle, filePath: string, quality?: number): Promise<void>;
		free(handles: ImageHandle | ImageHandle[]): Promise<void>;
	};
	require(path: string): any;
	/** Since Joplin 2.9.1. On desktop `version` is the app version, e.g. "3.7.24". */
	versionInfo?(): Promise<{ version: string; profileVersion?: number; syncVersion?: number; platform?: string }>;
	/** Joplin 3.7.3+ desktop only (search; getEmbeddings + getIndexStatus since 3.7.8). Optional here for
	 * the test stand-in only: through Joplin's real API proxy these always LOOK present (see compat.ts). */
	ai?: {
		search(options: AiSearchOptions): Promise<AiSearchResult[]>;
		/** The indexed chunks themselves, paged (types as in @joplin/lib 3.7.4 services/plugins/api/types.ts). */
		getEmbeddings?(options?: AiGetEmbeddingsOptions): Promise<AiEmbeddingsPage>;
		/** The state of Joplin's embedding index and the model behind it. */
		getIndexStatus?(): Promise<AiIndexStatus>;
	};
}

export type AiSearchRelevance = 'strict' | 'normal' | 'loose';

export interface AiSearchOptions {
	query: { text: string } | { noteId: string };
	scope?: { type: 'all' } | { type: 'note'; noteId: string } | { type: 'folder'; folderId: string } | { type: 'tag'; tagId: string };
	relevance?: AiSearchRelevance;
}

/** One matching chunk; score is cosine similarity in [0, 1], for ranking only. */
export interface AiSearchResult {
	noteId: string;
	chunkIndex: number;
	chunkText: string;
	score: number;
}

/** Restrict to these notes (a note not indexed yet is silently skipped); page with `cursor`; `limit` defaults to 500, capped at 5000. */
export interface AiGetEmbeddingsOptions {
	noteIds?: string[];
	cursor?: string;
	limit?: number;
}

/** One indexed chunk: the text it was computed from and its vector. */
export interface AiEmbeddingChunk {
	noteId: string;
	chunkIndex: number;
	chunkText: string;
	vector: number[];
}

/** One page of chunks; no `nextCursor` means the end. */
export interface AiEmbeddingsPage {
	modelId: string;
	dimension: number;
	chunks: AiEmbeddingChunk[];
	nextCursor?: string;
}

export type AiIndexState = 'unavailable' | 'disabled' | 'preparing' | 'indexing' | 'ready';

export interface AiIndexStatus {
	ready: boolean;
	state: AiIndexState;
	/** e.g. 'multilingual-e5-small'; null when no embedding provider is active. */
	modelId: string | null;
	notesIndexed: number;
	totalNotes: number;
}
