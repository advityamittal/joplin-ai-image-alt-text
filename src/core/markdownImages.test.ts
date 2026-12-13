import { test } from 'node:test';
import assert from 'node:assert/strict';
import { findResourceImages, needsAltText, setAltTexts } from './markdownImages.ts';

const A = 'a'.repeat(32);
const B = 'b'.repeat(32);
const C = 'c'.repeat(32);

test('finds markdown and html resource images in order, skips web images', () => {
	const body = `Intro ![](:/${A})\n<img src=":/${B}" width="200">\n![logo](https://x.org/a.png)\n![a cat](:/${C} "title")`;
	const refs = findResourceImages(body);
	assert.deepEqual(refs.map(r => [r.kind, r.resourceId, r.alt]), [
		['markdown', A, ''],
		['html', B, ''],
		['markdown', C, 'a cat'],
	]);
	assert.equal(body.slice(refs[2].start, refs[2].end), `![a cat](:/${C} "title")`);
});

test('skips images inside fenced and inline code', () => {
	const body = `\`![](:/${A})\`\n\n\`\`\`\n![](:/${B})\n\`\`\`\n![](:/${C})`;
	assert.deepEqual(findResourceImages(body).map(r => r.resourceId), [C]);
});

test('alt with escaped and balanced brackets is read whole', () => {
	const body = `![a \\] b [c] d](:/${A})`;
	const [ref] = findResourceImages(body);
	assert.equal(ref.alt, 'a ] b [c] d');
});

test('needsAltText: empty, generic words, file and camera names', () => {
	for (const alt of ['', '  ', 'image', 'Pasted Image', 'IMG_2041.JPG', 'Screenshot 2026-03-01 at 10.22.31', 'scan.pdf.png', 'photo.heic']) {
		assert.equal(needsAltText(alt), true, alt);
	}
	assert.equal(needsAltText('holiday-pic', 'holiday-pic'), true);
	for (const alt of ['Whiteboard with the Q3 roadmap', 'A cat asleep on a keyboard']) {
		assert.equal(needsAltText(alt), false, alt);
	}
});

test('setAltTexts writes markdown and html alt text and leaves the rest alone', () => {
	const body = `x ![](:/${A}) y <img src=":/${B}" width="20"> z <img alt='old' src=":/${C}"> end`;
	const refs = findResourceImages(body);
	const out = setAltTexts(body, [
		{ ref: refs[0], alt: 'A [draft] plan\nwith two lines' },
		{ ref: refs[1], alt: 'Chart: "sales" up & right' },
		{ ref: refs[2], alt: "Bob's desk" },
	]);
	assert.equal(out,
		`x ![A \\[draft\\] plan with two lines](:/${A}) y <img alt="Chart: &quot;sales&quot; up &amp; right" src=":/${B}" width="20"> z <img alt='Bob&#39;s desk' src=":/${C}"> end`);
	// Re-reading gives back the plain text.
	assert.deepEqual(findResourceImages(out).map(r => r.alt), [
		'A [draft] plan with two lines', 'Chart: "sales" up & right', "Bob's desk",
	]);
});

test('setAltTexts with no changes returns the body unchanged', () => {
	const body = `![](:/${A})`;
	assert.equal(setAltTexts(body, []), body);
});
