// Recorded sequences for every blocked action (LLD P3 §12.6; L-17, PO-18). Each action is run twice:
//   blocked-reference/<name>.json  with nothing blocking: shows the mutations Univer would apply
//   blocked/<name>.json            with the §12.6 prototype active (facade cancel + scoped backstop + undo/redo)
// In the blocked recording a cancelled command has a `before` event and no `after` event.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { FIXTURES, clickCell, openUniver, probeResults, slimEvent } from './helpers.mjs';

const summary = probeResults('03b-blocked-fixtures', { univer: '1.5.2' });
const select = (page, a1) =>
  page.evaluate((a1) => window.S1.state.api.getActiveWorkbook().getActiveSheet().getRange(a1).activate(), a1);
/** Starts a command without waiting for it: some commands wait for a dialog. */
const fire = (page, id, params) =>
  page.evaluate(([id, params]) => void window.S1.state.api.executeCommand(id, params), [id, params]);
const mutate = (page, id, params) =>
  page.evaluate(([id, params]) => window.S1.state.api.syncExecuteCommand(id, params, { fromCollab: true }), [id, params]);
const U = { unitId: 'wb-s1', subUnitId: 'sh1' };
const boldA1 = async (page) => {
  await select(page, 'A1');
  await page.evaluate(() => window.S1.state.api.executeCommand('sheet.command.set-range-bold'));
  await page.waitForTimeout(200);
};

/** @type {Array<{ name: string, description: string, variant: 'lld'|'formula-ui', driver: string, setup?: (page: any) => Promise<void>, run: (page: any) => Promise<void> }>} */
const ACTIONS = [
  {
    name: 'hide-row',
    description: 'Click the header of row 3, hide it (menu command hide-row-confirm)',
    variant: 'lld',
    driver: 'mixed',
    setup: async (page) => {
      await page.mouse.click(23, 184);
    },
    run: (page) => fire(page, 'sheet.command.hide-row-confirm'),
  },
  {
    name: 'hide-column',
    description: 'Click the header of column C, hide it (menu command hide-col-confirm)',
    variant: 'lld',
    driver: 'mixed',
    setup: async (page) => {
      await page.mouse.click(246, 114);
    },
    run: (page) => fire(page, 'sheet.command.hide-col-confirm'),
  },
  {
    name: 'unhide-rows',
    description: 'Rows 3-4 hidden by a mutation, select rows 2-5 by their headers, show them again (menu command)',
    variant: 'lld',
    driver: 'mixed',
    setup: async (page) => {
      await mutate(page, 'sheet.mutation.set-row-hidden', { ...U, ranges: [{ startRow: 2, endRow: 3, startColumn: 0, endColumn: 11 }] });
      await page.waitForTimeout(200);
      await page.mouse.click(23, 160);
      await page.keyboard.down('Shift');
      await page.mouse.click(23, 208);
      await page.keyboard.up('Shift');
    },
    run: (page) => fire(page, 'sheet.command.set-selected-rows-visible'),
  },
  {
    name: 'move-rows',
    description: 'Select row 2 by its header, then drag the selected header down to between rows 5 and 6',
    variant: 'lld',
    driver: 'ui',
    setup: async (page) => {
      await page.mouse.click(23, 160);
    },
    run: async (page) => {
      await page.mouse.move(23, 160);
      await page.mouse.down();
      await page.mouse.move(23, 190, { steps: 6 });
      await page.mouse.move(23, 255, { steps: 8 });
      await page.mouse.up();
    },
  },
  {
    name: 'move-columns',
    description: 'Select column B by its header, then drag the selected header right to between columns E and F',
    variant: 'lld',
    driver: 'ui',
    setup: async (page) => {
      await page.mouse.click(166, 114);
    },
    run: async (page) => {
      await page.mouse.move(166, 114);
      await page.mouse.down();
      await page.mouse.move(200, 114, { steps: 6 });
      await page.mouse.move(446, 114, { steps: 10 });
      await page.mouse.up();
    },
  },
  {
    name: 'tab-colour',
    description: 'Set the tab colour of Sheet1',
    variant: 'lld',
    driver: 'command',
    run: (page) => fire(page, 'sheet.command.set-tab-color', { value: '#ff0000' }),
  },
  {
    name: 'toggle-gridlines',
    description: 'Toggle the gridlines',
    variant: 'lld',
    driver: 'command',
    run: (page) => fire(page, 'sheet.command.toggle-gridlines'),
  },
  {
    name: 'hide-sheet',
    description: 'Hide Sheet2',
    variant: 'lld',
    driver: 'command',
    run: (page) => fire(page, 'sheet.command.set-worksheet-hidden', { unitId: 'wb-s1', subUnitId: 'sh2' }),
  },
  {
    name: 'column-style-whole-column-bold',
    description: 'Click the header of column B, click the Bold toolbar button (row/column style)',
    variant: 'lld',
    driver: 'ui',
    setup: async (page) => {
      await page.mouse.click(166, 114);
    },
    run: async (page) => {
      await page.mouse.click(583, 55);
    },
  },
  {
    name: 'row-style-whole-row-fill',
    description: 'Click the header of row 4, set a background colour (row/column style)',
    variant: 'lld',
    driver: 'ui',
    setup: async (page) => {
      await page.mouse.click(23, 208);
    },
    run: (page) => fire(page, 'sheet.command.set-background-color', { value: '#ffcc00' }),
  },
  {
    name: 'undo-command',
    description: 'After a bold edit, run univer.command.undo',
    variant: 'lld',
    driver: 'command',
    setup: boldA1,
    run: (page) => fire(page, 'univer.command.undo'),
  },
  {
    name: 'undo-ctrl-z',
    description: 'After a bold edit, click a cell and press Ctrl+Z (formula-ui set: shortcuts need the editor input)',
    variant: 'formula-ui',
    driver: 'ui',
    setup: boldA1,
    run: async (page) => {
      await clickCell(page, 0, 0);
      await page.keyboard.press('Control+z');
    },
  },
  {
    name: 'redo-ctrl-y',
    description: 'After a bold edit and an undo, press Ctrl+Y (formula-ui set: shortcuts need the editor input)',
    variant: 'formula-ui',
    driver: 'ui',
    setup: async (page) => {
      await boldA1(page);
      await page.evaluate(() => window.S1.state.api.executeCommand('univer.command.undo'));
      await page.waitForTimeout(200);
    },
    run: async (page) => {
      await clickCell(page, 0, 0);
      await page.keyboard.press('Control+y');
    },
  },
  {
    name: 'undo-toolbar-button',
    description: 'After a bold edit, click the Undo toolbar button',
    variant: 'lld',
    driver: 'ui',
    setup: boldA1,
    run: async (page) => {
      await page.mouse.click(45, 55);
    },
  },
  {
    name: 'rich-text-bold-in-cell-editor',
    description: 'Click B13, type "abc", select all, Ctrl+B, Enter (formula-ui set: the only one with a cell editor)',
    variant: 'formula-ui',
    driver: 'ui',
    run: async (page) => {
      await clickCell(page, 12, 1);
      await page.keyboard.type('abc', { delay: 25 });
      await page.keyboard.press('Control+a');
      await page.keyboard.press('Control+b');
      await page.keyboard.press('Enter');
    },
  },
];

for (const mode of ['reference', 'blocked']) {
  for (const action of ACTIONS) {
    test(`blocked fixture ${mode}/${action.name}`, async ({ page }) => {
      await openUniver(page, { variant: action.variant });
      if (action.setup) await action.setup(page);
      await page.waitForTimeout(300);
      const blockOpts = { cancelCommands: true, backstop: 'scoped', undoRedo: true };
      if (mode === 'blocked') {
        await page.evaluate((o) => window.S1.setBlocking(o), blockOpts);
        if (action.variant === 'formula-ui') {
          // Rich text in a cell: cancel the document inline-format commands (the cell editor is the only document).
          await page.evaluate(() => {
            const api = window.S1.state.api;
            api.addEvent(api.Event.BeforeCommandExecute, (e) => {
              if (/^doc\.command\.(set-inline-format|order-list|bullet-list|check-list|align-action|set-paragraph-named-style)/.test(e.id)) e.cancel = true;
            });
          });
        }
      }
      const snapshot = () =>
        page.evaluate(() => ({
          sheet: window.S1.sheetState(),
          sheets: window.S1.state.api.getActiveWorkbook().getSheets().map((s) => s.getSheetName()),
        }));
      const before = await snapshot();
      await page.evaluate(() => window.S1.startRecorder());
      let error = null;
      try {
        await action.run(page);
      } catch (e) {
        error = String(e).slice(0, 400);
      }
      await page.waitForTimeout(800);
      const events = await page.evaluate(() => window.S1.stopRecorder());
      const log = await page.evaluate(() => window.S1.blockingLog());
      const after = await snapshot();
      // Before events without a matching After: the command or mutation was cancelled (or is still running).
      const open = [];
      for (const e of events) {
        if (e.phase === 'before') open.push(e);
        else {
          const i = open.findLastIndex((o) => o.id === e.id);
          if (i >= 0) open.splice(i, 1);
        }
      }
      const unfinished = open.filter((e) => e.type !== 'OPERATION').map((e) => e.id);
      const mutationIds = [...new Set(events.filter((e) => e.type === 'MUTATION' && e.phase === 'after' && e.id.startsWith('sheet.mutation.')).map((e) => e.id))];
      const fixture = {
        action: action.name,
        description: action.description,
        mode,
        variant: action.variant,
        driver: action.driver,
        univer: '1.5.2',
        error,
        blocking: mode === 'blocked' ? blockOpts : null,
        cancelledByPrototype: log,
        beforeWithoutAfter: unfinished,
        sheetMutationsExecuted: mutationIds,
        sheetBefore: before.sheet,
        sheetsBefore: before.sheets,
        events: events.map(slimEvent),
        sheetAfter: after.sheet,
        sheetsAfter: after.sheets,
      };
      const dir = join(FIXTURES, mode === 'blocked' ? 'blocked' : 'blocked-reference');
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, `${action.name}.json`), `${JSON.stringify(fixture, null, 2)}\n`);
      summary.checks[`${mode}/${action.name}`] = {
        driver: action.driver,
        error,
        cancelledByPrototype: log,
        beforeWithoutAfter: unfinished,
        sheetMutationsExecuted: mutationIds,
        eventCount: events.length,
      };
      expect(error).toBeNull();
    });
  }
}
