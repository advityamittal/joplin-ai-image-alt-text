// Plugin entry point: settings, the commands, and their menu items.

import type { JoplinApi } from './joplin.d.ts';
import { CHECK_COMMAND, COMMAND, runCheckConnection, runDescribeNote } from './command.ts';
import { SECTION, SETTING_ITEMS } from './settings.ts';
import { ALL_NOTES_COMMAND, NOTEBOOK_COMMAND, runDescribeMany } from './batch.ts';
import { SEARCH_CHECK_COMMAND, runSearchCheckCommand } from './searchCheck.ts';
import { EXPORT_EVAL_SET_COMMAND, runExportEvalSetCommand } from './evalSet.ts';
import { startWarmUp } from './warmup.ts';

declare const joplin: JoplinApi;

joplin.plugins.register({
	onStart: async () => {
		await joplin.settings.registerSection(SECTION, {
			label: 'AI Alt Text',
			iconName: 'fas fa-image',
			description: 'Writes alt text for the images in your notes with a vision model you choose. Nothing changes in a note until you confirm it.',
		});
		await joplin.settings.registerSettings(SETTING_ITEMS);
		await joplin.commands.register({
			name: COMMAND,
			label: 'Describe images in this note (AI alt text)',
			iconName: 'fas fa-image',
			execute: async () => {
				try {
					const result = await runDescribeNote(joplin);
					if (!result.shown) await joplin.views.dialogs.showMessageBox(result.message);
				} catch (error) {
					await joplin.views.dialogs.showMessageBox(`AI Alt Text: ${error instanceof Error ? error.message : String(error)}`);
				}
			},
		});
		await joplin.commands.register({
			name: NOTEBOOK_COMMAND,
			label: 'Describe images in this notebook (AI alt text)',
			iconName: 'fas fa-images',
			// From the notebook context menu Joplin passes the notebook's id (UNCHECKED on a real
			// install); from the Tools menu there is none and the selected notebook is used.
			execute: async (...args: unknown[]) => {
				await report(() => runDescribeMany(joplin, typeof args[0] === 'string' ? args[0] : undefined));
			},
		});
		await joplin.commands.register({
			name: ALL_NOTES_COMMAND,
			label: 'Describe images in all notes (AI alt text)',
			iconName: 'fas fa-images',
			execute: async () => {
				await report(() => runDescribeMany(joplin, null));
			},
		});
		await joplin.commands.register({
			name: CHECK_COMMAND,
			label: 'Check AI Alt Text model connection',
			iconName: 'fas fa-plug',
			execute: async () => {
				try {
					await joplin.views.dialogs.showMessageBox(await runCheckConnection(joplin));
				} catch (error) {
					await joplin.views.dialogs.showMessageBox(`AI Alt Text: ${error instanceof Error ? error.message : String(error)}`);
				}
			},
		});
		// Developer command for the findability eval: command palette only, no menu item.
		await joplin.commands.register({
			name: SEARCH_CHECK_COMMAND,
			label: 'AI Alt Text: run search check (developer)',
			iconName: 'fas fa-search',
			execute: async () => {
				await report(() => runSearchCheckCommand(joplin));
			},
		});
		// Developer command: the eval image set from the same query note (palette only).
		await joplin.commands.register({
			name: EXPORT_EVAL_SET_COMMAND,
			label: 'AI Alt Text: export eval set (developer)',
			iconName: 'fas fa-file-export',
			execute: async () => {
				await report(() => runExportEvalSetCommand(joplin));
			},
		});
		await joplin.views.menuItems.create('aiAltTextToolsMenu', COMMAND, 'tools');
		await joplin.views.menuItems.create('aiAltTextNotebookMenu', NOTEBOOK_COMMAND, 'tools');
		await joplin.views.menuItems.create('aiAltTextAllNotesMenu', ALL_NOTES_COMMAND, 'tools');
		await joplin.views.menuItems.create('aiAltTextCheckMenu', CHECK_COMMAND, 'tools');
		await joplin.views.menuItems.create('aiAltTextNoteMenu', COMMAND, 'note');
		await joplin.views.menuItems.create('aiAltTextFolderMenu', NOTEBOOK_COMMAND, 'folderContextMenu');
		// v0.21.0: load the model in the background as soon as Joplin starts, and again when the model
		// or endpoint changes, so the first description doesn't wait ~30 s for Ollama to load it.
		// Never blocks start-up, never shows an error: a real run reports problems itself.
		void startWarmUp(joplin);
		if (typeof joplin.settings.onChange === 'function') {
			await joplin.settings.onChange(event => {
				if (event.keys.some(k => /^aiAltText\.(provider|endpoint|model|preloadOnStart|keepLoadedMinutes|allowRemote)$/.test(k))) void startWarmUp(joplin);
			});
		}
	},
});

async function report(run: () => Promise<{ message: string; shown?: boolean }>): Promise<void> {
	try {
		const result = await run();
		if (!result.shown) await joplin.views.dialogs.showMessageBox(result.message); // v0.20.1: a batch shows its summary in its own dialog
	} catch (error) {
		await joplin.views.dialogs.showMessageBox(`AI Alt Text: ${error instanceof Error ? error.message : String(error)}`);
	}
}
