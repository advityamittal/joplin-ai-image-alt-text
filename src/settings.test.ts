import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isLocalEndpoint, readSettings, settingsProblems, SETTING_KEYS } from './settings.ts';

test('defaults: Ollama on localhost, remote off, no model chosen', () => {
	const s = readSettings({});
	assert.equal(s.provider, 'ollama');
	assert.equal(s.endpoint, 'http://localhost:11434');
	assert.equal(s.allowRemote, false);
	assert.equal(s.maxChars, 250);
	assert.equal(s.maxImageSide, 1024);
	assert.deepEqual(settingsProblems(s), ['Choose a vision model in Tools > Options > AI Alt Text.']);
	assert.ok(SETTING_KEYS.every(k => k.startsWith('aiAltText.')));
});

test('a remote endpoint needs the explicit opt-in', () => {
	const raw = { 'aiAltText.provider': 'openai', 'aiAltText.model': 'gpt-x', 'aiAltText.apiKey': 'k' };
	const off = readSettings(raw);
	assert.equal(off.endpoint, 'https://api.openai.com/v1');
	assert.match(settingsProblems(off).join(' '), /not on this computer/);
	const on = readSettings({ ...raw, 'aiAltText.allowRemote': true });
	assert.deepEqual(settingsProblems(on), []);
});

test('OpenAI-compatible: key needed remotely, not for a local server', () => {
	const remote = readSettings({ 'aiAltText.provider': 'openai', 'aiAltText.model': 'm', 'aiAltText.allowRemote': true });
	assert.match(settingsProblems(remote).join(' '), /API key/);
	const local = readSettings({ 'aiAltText.provider': 'openai', 'aiAltText.model': 'm', 'aiAltText.endpoint': 'http://127.0.0.1:1234/v1/' });
	assert.equal(local.endpoint, 'http://127.0.0.1:1234/v1');
	assert.deepEqual(settingsProblems(local), []);
});

test('bad endpoints and numbers', () => {
	assert.match(settingsProblems(readSettings({ 'aiAltText.endpoint': 'ftp://x', 'aiAltText.model': 'm' })).join(' '), /not an http/);
	const s = readSettings({ 'aiAltText.maxChars': 5, 'aiAltText.maxImageSide': 'lots' });
	assert.equal(s.maxChars, 40);
	assert.equal(s.maxImageSide, 1024);
});

test('isLocalEndpoint', () => {
	for (const u of ['http://localhost:11434', 'http://127.0.0.1:8080', 'http://[::1]:11434', 'http://ollama.localhost']) assert.equal(isLocalEndpoint(u), true, u);
	for (const u of ['https://api.openai.com/v1', 'http://192.168.1.5:11434', 'http://localhost.evil.com', 'not a url']) assert.equal(isLocalEndpoint(u), false, u);
});
