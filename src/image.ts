// Reads a note's image resource and shrinks it to a JPEG the vision model can take, through
// Joplin's imaging API (desktop). The size maths is separate so it can be tested.

import type { JoplinApi, ResourceEntity } from './joplin.d.ts';

const RASTER = new Set(['image/png', 'image/jpeg', 'image/jpg', 'image/gif', 'image/webp', 'image/bmp', 'image/tiff']);

/** Image types the imaging API can open (no SVG: it is markup, not pixels). */
export function isSupportedImage(mime: string): boolean {
	return RASTER.has(mime.toLowerCase().split(';')[0].trim());
}

/** The size to resize to so the longest side is at most `maxSide`, or null if it already fits. */
export function planResize(width: number, height: number, maxSide: number): { width: number; height: number } | null {
	if (width <= 0 || height <= 0) return null;
	const longest = Math.max(width, height);
	if (longest <= maxSide) return null;
	const scale = maxSide / longest;
	return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

export interface PreparedImage {
	resourceId: string;
	base64Jpeg: string;
	width: number;
	height: number;
}

/** JPEG (quality 85) of the resource, longest side <= maxSide, as base64. Temp file removed. */
export async function prepareImage(api: JoplinApi, resource: ResourceEntity, maxSide: number): Promise<PreparedImage> {
	if (!isSupportedImage(resource.mime)) throw new Error(`${resource.title || resource.id}: ${resource.mime} images are not supported`);
	const fs = api.require('fs-extra');
	const handles: string[] = [];
	const tmp = `${await api.plugins.dataDir()}/tmp-${resource.id}.jpg`;
	try {
		let handle = await api.imaging.createFromResource(resource.id);
		handles.push(handle);
		let size = await api.imaging.getSize(handle);
		const target = planResize(size.width, size.height, maxSide);
		if (target) {
			handle = await api.imaging.resize(handle, { width: target.width });
			handles.push(handle);
			size = target;
		}
		await api.imaging.toJpgFile(handle, tmp, 85);
		const bytes: Uint8Array = await fs.readFile(tmp);
		return { resourceId: resource.id, base64Jpeg: Buffer.from(bytes).toString('base64'), width: size.width, height: size.height };
	} finally {
		await api.imaging.free(handles);
		await fs.remove(tmp).catch(() => {});
	}
}
