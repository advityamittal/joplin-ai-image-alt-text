// npm run eval -- --set ./eval-set --models ./models.json [--out ./eval-out] [--only LABEL] [--max-side 1024] [--dry-run]
//
// --dry-run checks the set and the models and prints the exact prompts each image would be sent
// with, then stops: no image is sent and no file is written.
//
// Both a dry run and a real run first ask each Ollama model's server for its metadata (no image):
// is the model pulled, and does it read images? A model that fails is never sent an image.
//
// Runs every listed model over the eval set (resuming where it stopped), then writes
// <out>/rating-sheet.csv (blind, shuffled) and <out>/rating-key.csv, and prints the summary.
// See run.ts for the folder and file formats.
//
// Both also print whether this computer is plugged in and whether macOS Low Power Mode is on
// (power.ts), read when the run starts and again when it ends: a speed measured on battery is
// not comparable with one measured plugged in (user feedback, 2026-12-13).

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { descriptionStepReady, modelDescriber, type Describer } from '../describe.ts';
import type { Settings } from '../settings.ts';
import { checkConnection } from '../vision.ts';
import { powerLine, readPower } from './power.ts';
import { blindSheet, checkModels, dryRun, loadModels, loadSet, modelSettings, proposalsFile, readProposals, runModel, summary, type EvalProposal } from './run.ts';

export interface Io {
	log(line: string): void;
	env: Record<string, string | undefined>;
	/** Tests pass a stand-in; by default the plugin's real describer (needs core/altText.ts). */
	describerFor?(settings: Settings): Describer;
	/** Tests pass a stand-in; by default vision.ts checkConnection, unless describerFor is a
	 * stand-in (then there is no real model to check). */
	checkModel?(settings: Settings): Promise<string>;
	now?(): string;
	/** The power line (power.ts powerLine). The command line passes the real check; tests pass a
	 * stand-in or nothing (then no power line is printed). */
	power?(): string;
}

export async function main(argv: string[], io: Io): Promise<number> {
	let values;
	try {
		({ values } = parseArgs({
			args: argv,
			options: {
				set: { type: 'string' }, models: { type: 'string' }, out: { type: 'string', default: 'eval-out' },
				only: { type: 'string', multiple: true }, 'max-side': { type: 'string', default: '1024' }, seed: { type: 'string', default: 'joplin-alt-text-eval' },
				'dry-run': { type: 'boolean', default: false },
			},
		}));
	} catch (e) {
		io.log(e instanceof Error ? e.message : String(e));
		return 2;
	}
	if (!values.set || !values.models) {
		io.log('usage: npm run eval -- --set ./eval-set --models ./models.json [--out ./eval-out] [--only LABEL] [--dry-run]');
		return 2;
	}
	const { images, problems } = loadSet(values.set, Number(values['max-side']) || 1024);
	const loaded = loadModels(readFileSync(values.models, 'utf8'));
	const all = [...problems, ...loaded.problems];
	if (all.length) {
		io.log(`fix these first:\n- ${all.join('\n- ')}`);
		return 2;
	}
	const models = values.only?.length ? loaded.models.filter(m => values.only!.includes(m.label)) : loaded.models;
	if (!models.length) {
		io.log(`no model matches --only ${values.only!.join(', ')}`);
		return 2;
	}
	const check = io.checkModel ?? (io.describerFor ? undefined : (s: Settings) => checkConnection(s));
	const checks = check ? await checkModels(models, io.env, check) : undefined;
	const powerAtStart = io.power?.();
	if (values['dry-run']) {
		const { text, problems } = dryRun(images, models, io.env, checks, powerAtStart);
		io.log(text);
		return problems ? 1 : 0;
	}
	if (!io.describerFor && !descriptionStepReady()) {
		io.log('The description step (src/core/altText.ts) failed its self-check, so no image was sent. ' +
			`The set is ready: ${images.length} image(s), ${models.length} model(s).`);
		return 2;
	}
	const stopped = new Map<string, string>();
	const proposals = new Map<string, EvalProposal[]>();
	for (const m of models) {
		const c = checks?.get(m.label);
		if (c) io.log(`check ${m.label}: ${c.line}`);
		if (c && !c.ok) {
			stopped.set(m.label, c.line);
			proposals.set(m.label, readProposals(proposalsFile(values.out, m.label)));
			continue;
		}
		const settings = modelSettings(m, io.env);
		const describer = io.describerFor ? io.describerFor(settings) : modelDescriber(settings);
		const r = await runModel(values.set, images, m, settings, describer, values.out, io.log);
		if (r.stopped) stopped.set(m.label, r.stopped);
		proposals.set(m.label, readProposals(proposalsFile(values.out, m.label)));
	}
	mkdirSync(values.out, { recursive: true }); // runModel makes it, but every model may have failed its check
	const { sheet, key, rows } = blindSheet(images, [...proposals.values()].flat(), values.seed!);
	writeFileSync(join(values.out, 'rating-sheet.csv'), sheet);
	writeFileSync(join(values.out, 'rating-key.csv'), key);
	io.log(summary(images, models, proposals, stopped, io.now ? io.now() : new Date().toISOString(),
		io.power ? { start: powerAtStart, end: io.power() } : undefined));
	io.log(`rating sheet: ${rows} row(s) in ${join(values.out, 'rating-sheet.csv')} (key: rating-key.csv; don't open it while rating)`);
	return stopped.size ? 1 : 0;
}

if (import.meta.url === `file://${process.argv[1]}`) {
	process.exitCode = await main(process.argv.slice(2), {
		log: line => console.log(line), env: process.env, power: () => powerLine(readPower()),
	});
}
