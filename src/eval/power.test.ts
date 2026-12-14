// The power check printed beside eval speeds: pmset text in, one line out. No real pmset call.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parsePmset, powerLine, readPower, slowPower } from './power.ts';

const BATT_AC = "Now drawing from 'AC Power'\n -InternalBattery-0 (id=123)\t98%; charged; 0:00 remaining present: true\n";
const BATT_BAT = "Now drawing from 'Battery Power'\n -InternalBattery-0 (id=123)\t65%; discharging; 2:59 remaining present: true\n";
const SET = (low: string) => `System-wide power settings:\nCurrently in use:\n standby              1\n ${low}\n sleep                1\n displaysleep         2\n`;

test('parsePmset: plugged in, Low Power Mode off', () => {
	assert.deepEqual(parsePmset(BATT_AC, SET('lowpowermode         0')), { source: 'ac', lowPower: false, percent: 98 });
});

test('parsePmset: on battery with Low Power Mode on (the 2026-12-13 slow case)', () => {
	assert.deepEqual(parsePmset(BATT_BAT, SET('lowpowermode         1')), { source: 'battery', lowPower: true, percent: 65 });
});

test('parsePmset: powermode 1 means low power, 0 and 2 do not', () => {
	assert.equal(parsePmset(BATT_AC, SET('powermode            1')).lowPower, true);
	assert.equal(parsePmset(BATT_AC, SET('powermode            0')).lowPower, false);
	assert.equal(parsePmset(BATT_AC, SET('powermode            2')).lowPower, false);
});

test('parsePmset: a desktop Mac with no battery and no mode line is plugged in, mode not reported', () => {
	assert.deepEqual(parsePmset("Now drawing from 'AC Power'\n", SET('womp                 1')), { source: 'ac', lowPower: null, percent: null });
});

test('parsePmset: "hibernatemode" or "lowpowermode" inside another word is not read as the mode', () => {
	assert.equal(parsePmset(BATT_AC, SET('hibernatemode        3')).lowPower, null);
	assert.equal(parsePmset(BATT_AC, SET('xlowpowermode        1')).lowPower, null);
});

test('readPower: not macOS gives null and never runs pmset', () => {
	let ran = false;
	assert.equal(readPower('linux', () => { ran = true; return ''; }), null);
	assert.equal(ran, false);
});

test('readPower: macOS asks pmset twice; a failing pmset is "not checked", never a guess', () => {
	const asked: string[][] = [];
	const p = readPower('darwin', args => { asked.push(args); return args.length === 2 ? BATT_BAT : SET('lowpowermode 1'); });
	assert.deepEqual(asked, [['-g', 'batt'], ['-g']]);
	assert.deepEqual(p, { source: 'battery', lowPower: true, percent: 65 });
	const failed = readPower('darwin', () => { throw new Error('pmset: not found'); });
	assert.deepEqual(failed, { source: 'unknown', lowPower: null, percent: null });
	assert.equal(powerLine(failed), 'power: not checked (pmset gave no answer)');
});

test('powerLine and slowPower: a warning only when on battery or in Low Power Mode', () => {
	const ok = parsePmset(BATT_AC, SET('lowpowermode 0'));
	assert.equal(powerLine(ok), 'power: plugged in, Low Power Mode off');
	assert.equal(slowPower(ok), false);
	const lowOnAc = parsePmset(BATT_AC, SET('lowpowermode 1'));
	assert.equal(slowPower(lowOnAc), true);
	assert.match(powerLine(lowOnAc), /^power: plugged in, Low Power Mode ON - speeds measured now are NOT comparable/);
	const bat = parsePmset(BATT_BAT, SET('lowpowermode 0'));
	assert.equal(slowPower(bat), true);
	assert.match(powerLine(bat), /^power: ON BATTERY \(65%\), Low Power Mode off - /);
	assert.equal(powerLine(null), 'power: not checked (not macOS)');
	assert.equal(slowPower(null), false);
});
