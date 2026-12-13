// Finds the images in a Joplin note body that point at Joplin resources, decides which ones
// still need alt text, and writes alt text back without touching anything else in the note.
// Plain TypeScript with no Joplin imports, so it runs in the plugin and in `node --test`.

export type ImageKind = 'markdown' | 'html';

export interface ImageRef {
	kind: ImageKind;
	resourceId: string;
	alt: string;
	/** Offsets of the whole image syntax in the body: body.slice(start, end). */
	start: number;
	end: number;
	/** Offsets of the alt text itself (for HTML without an alt attribute, an empty span where it goes). */
	altStart: number;
	altEnd: number;
	/** HTML only: whether the tag already has an alt attribute. */
	hasAltAttribute?: boolean;
}

const RESOURCE_ID = '[a-f0-9]{32}';

// ![alt](:/id) and ![alt](:/id "title"). Alt may hold escaped brackets and balanced [..] pairs.
const MARKDOWN_IMAGE = new RegExp(
	`!\\[((?:\\\\.|\\[[^\\]\\n]*\\]|[^\\]\\\\\\n])*)\\]\\(\\s*:\\/(${RESOURCE_ID})(?:\\s+(?:"[^"]*"|'[^']*'))?\\s*\\)`,
	'g',
);
const HTML_IMG = /<img\b[^>]*>/gi;
const HTML_SRC = new RegExp(`\\ssrc\\s*=\\s*(["'])\\s*:\\/(${RESOURCE_ID})\\s*\\1`, 'i');
const HTML_ALT = /\salt\s*=\s*(["'])([\s\S]*?)\1/i;

/** Every resource image in `body`, in order. Images inside fenced or inline code are skipped. */
export function findResourceImages(body: string): ImageRef[] {
	const code = codeRanges(body);
	const inCode = (at: number) => code.some(([s, e]) => at >= s && at < e);
	const refs: ImageRef[] = [];

	for (const m of body.matchAll(MARKDOWN_IMAGE)) {
		const start = m.index;
		if (inCode(start)) continue;
		const altStart = start + 2;
		refs.push({
			kind: 'markdown',
			resourceId: m[2],
			alt: unescapeMarkdownAlt(m[1]),
			start,
			end: start + m[0].length,
			altStart,
			altEnd: altStart + m[1].length,
		});
	}

	for (const m of body.matchAll(HTML_IMG)) {
		const start = m.index;
		if (inCode(start)) continue;
		const tag = m[0];
		const src = HTML_SRC.exec(tag);
		if (!src) continue;
		const alt = HTML_ALT.exec(tag);
		let altStart: number;
		let altEnd: number;
		if (alt) {
			const valueOffset = alt.index + alt[0].indexOf(alt[1]) + 1;
			altStart = start + valueOffset;
			altEnd = altStart + alt[2].length;
		} else {
			altStart = altEnd = start + '<img'.length;
		}
		refs.push({
			kind: 'html',
			resourceId: src[2],
			alt: alt ? decodeHtmlEntities(alt[2]) : '',
			start,
			end: start + tag.length,
			altStart,
			altEnd,
			hasAltAttribute: !!alt,
		});
	}

	return refs.sort((a, b) => a.start - b.start);
}

const GENERIC_ALT = new Set([
	'', 'image', 'img', 'picture', 'photo', 'screenshot', 'pasted image', 'untitled', 'clipboard',
	'drawing', 'scan', 'attachment', 'figure', 'graphic',
]);
const FILE_NAME = /^[^\s/\\]+\.(png|jpe?g|gif|webp|bmp|tiff?|heic|avif|svg)$/i;
const CAMERA_NAME = /^(img|dsc|pxl|screenshot|screen shot|image|photo)[\s_-]?[\d_. -]+(\.\w+)?$/i;
// "Screenshot 2026-03-01 at 10.22.31", "Screen Shot 2020-01-01 at 9.00.00 AM": a timestamp only.
const SCREENSHOT_NAME = /^screen ?shot[\s_-]+[\d][\d\s_.:,-]*(at[\s\d_.:,-]+)?(am|pm)?(\.\w+)?$/i;

/** True when `alt` says nothing a reader could use: empty, a file name, or a generic word. */
export function needsAltText(alt: string, resourceTitle = ''): boolean {
	const a = alt.trim().replace(/\s+/g, ' ');
	if (GENERIC_ALT.has(a.toLowerCase())) return true;
	if (FILE_NAME.test(a) || CAMERA_NAME.test(a) || SCREENSHOT_NAME.test(a)) return true;
	if (resourceTitle && a.toLowerCase() === resourceTitle.trim().toLowerCase()) return true;
	return false;
}

/**
 * Returns `body` with the alt text of each image in `changes` replaced. Images are matched by
 * their offsets, so `changes` must come from findResourceImages() on this same body.
 */
export function setAltTexts(body: string, changes: { ref: ImageRef; alt: string }[]): string {
	const sorted = [...changes].sort((a, b) => b.ref.altStart - a.ref.altStart);
	let out = body;
	for (const { ref, alt } of sorted) {
		let insert: string;
		if (ref.kind === 'markdown') {
			insert = escapeMarkdownAlt(alt);
		} else if (ref.hasAltAttribute) {
			const quote = body[ref.altStart - 1];
			insert = escapeHtmlAttribute(alt, quote);
		} else {
			insert = ` alt="${escapeHtmlAttribute(alt, '"')}"`;
		}
		out = out.slice(0, ref.altStart) + insert + out.slice(ref.altEnd);
	}
	return out;
}

export function escapeMarkdownAlt(alt: string): string {
	return oneLine(alt).replace(/\\/g, '\\\\').replace(/\[/g, '\\[').replace(/\]/g, '\\]');
}

function unescapeMarkdownAlt(alt: string): string {
	return alt.replace(/\\(.)/g, '$1');
}

function escapeHtmlAttribute(value: string, quote: string): string {
	const v = oneLine(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
	return quote === "'" ? v.replace(/'/g, '&#39;') : v.replace(/"/g, '&quot;');
}

function decodeHtmlEntities(value: string): string {
	return value.replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<')
		.replace(/&gt;/g, '>').replace(/&amp;/g, '&');
}

function oneLine(s: string): string {
	return s.replace(/\s+/g, ' ').trim();
}

/** [start, end) ranges of fenced code blocks and inline code spans. */
function codeRanges(body: string): [number, number][] {
	const ranges: [number, number][] = [];
	const fence = /^( {0,3})(`{3,}|~{3,})[^\n]*\n[\s\S]*?(?:^\1?\2[`~]*[ \t]*$|(?![\s\S]))/gm;
	for (const m of body.matchAll(fence)) ranges.push([m.index, m.index + m[0].length]);
	const inline = /(`+)(?!`)[\s\S]*?(?<!`)\1(?!`)/g;
	for (const m of body.matchAll(inline)) {
		if (!ranges.some(([s, e]) => m.index >= s && m.index < e)) {
			ranges.push([m.index, m.index + m[0].length]);
		}
	}
	return ranges;
}
