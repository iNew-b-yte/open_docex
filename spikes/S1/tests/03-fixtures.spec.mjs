// Recorded CommandExecuted sequences per user action (LLD P3 §12.6: "V2-05's fake facade replays these").
// Each action boots a fresh Univer, runs one user action, and writes results/fixtures/<variant>/<name>.json.
// `driver` says how the action is driven: 'ui' = real pointer/keyboard input, 'command' = the command id and
// params the menu item or toolbar button runs (selection set through the facade first).
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { FIXTURES, clickCell, openUniver, probeResults } from './helpers.mjs';

const summary = probeResults('03-fixtures', { univer: '1.5.2' });

const select = (page, a1) =>
  page.evaluate((a1) => window.S1.state.api.getActiveWorkbook().getActiveSheet().getRange(a1).activate(), a1);
const exec = (page, id, params) =>
  page.evaluate(([id, params]) => window.S1.state.api.executeCommand(id, params), [id, params]);

/** Keeps sheet and formula data in full; large params of editor/selection noise are replaced by a size marker. */
function slim(e) {
  const keep = e.id.startsWith('sheet.mutation.') || e.id.startsWith('sheet.command.') || e.id.startsWith('formula.mutation.');
  const text = JSON.stringify(e.params ?? null);
  const params = keep || text.length <= 500 ? e.params : { _truncated: text.length };
  return { seq: e.seq, phase: e.phase, id: e.id, type: e.type, options: e.options, depth: e.depth, stack: e.stack, params };
}

/** @type {Array<{ name: string, description: string, variants: string[], driver: 'ui'|'command'|'mixed', setup?: (page: any) => Promise<void>, run: (page: any) => Promise<void>, blocking?: object | null }>} */
const ACTIONS = [
  {
    name: 'type-value',
    description: 'Click B3, type "abc", Enter',
    variants: ['formula-ui'],
    driver: 'ui',
    run: async (page) => {
      await clickCell(page, 2, 1);
      await page.keyboard.type('abc', { delay: 25 });
      await page.keyboard.press('Enter');
    },
  },
  {
    name: 'type-number',
    description: 'Click B3, type "42", Enter',
    variants: ['formula-ui'],
    driver: 'ui',
    run: async (page) => {
      await clickCell(page, 2, 1);
      await page.keyboard.type('42', { delay: 25 });
      await page.keyboard.press('Enter');
    },
  },
  {
    name: 'type-formula',
    description: 'Click B3, type "=A1+B1", Enter (PO-30: a new formula with no cached value)',
    variants: ['formula-ui'],
    driver: 'ui',
    run: async (page) => {
      await clickCell(page, 2, 1);
      await page.keyboard.type('=A1+B1', { delay: 25 });
      await page.keyboard.press('Enter');
    },
  },
  {
    name: 'overwrite-formula-cell-with-value',
    description: 'Click C1 (a { v, f } cell), type "7", Enter',
    variants: ['formula-ui'],
    driver: 'ui',
    run: async (page) => {
      await clickCell(page, 0, 2);
      await page.keyboard.type('7', { delay: 25 });
      await page.keyboard.press('Enter');
    },
  },
  {
    name: 'clear-content-delete-key',
    description: 'Click D1, press Delete',
    variants: ['lld', 'formula-ui'],
    driver: 'ui',
    run: async (page) => {
      await clickCell(page, 0, 3);
      await page.keyboard.press('Delete');
    },
  },
  {
    name: 'style-bold-toolbar',
    description: 'Select A1:A2, click the Bold toolbar button',
    variants: ['lld', 'formula-ui'],
    driver: 'ui',
    setup: (page) => select(page, 'A1:A2'),
    run: async (page) => {
      await page.mouse.click(583, 55);
    },
  },
  {
    name: 'style-bold-command',
    description: 'Select A1:A2, run sheet.command.set-range-bold',
    variants: ['lld', 'formula-ui'],
    driver: 'command',
    setup: (page) => select(page, 'A1:A2'),
    run: (page) => exec(page, 'sheet.command.set-range-bold'),
  },
  {
    name: 'style-fill-color',
    description: 'Select A1:B1, set background colour',
    variants: ['lld', 'formula-ui'],
    driver: 'command',
    setup: (page) => select(page, 'A1:B1'),
    run: (page) => exec(page, 'sheet.command.set-background-color', { value: '#ff0000' }),
  },
  {
    name: 'style-text-color',
    description: 'Select A1, set text colour',
    variants: ['lld', 'formula-ui'],
    driver: 'command',
    setup: (page) => select(page, 'A1'),
    run: (page) => exec(page, 'sheet.command.set-text-color', { value: '#0000ff' }),
  },
  {
    name: 'style-font-size',
    description: 'Select A1, font size 18',
    variants: ['lld', 'formula-ui'],
    driver: 'command',
    setup: (page) => select(page, 'A1'),
    run: (page) => exec(page, 'sheet.command.set-range-fontsize', { value: 18 }),
  },
  {
    name: 'style-font-family',
    description: 'Select A1, font family Times New Roman',
    variants: ['lld', 'formula-ui'],
    driver: 'command',
    setup: (page) => select(page, 'A1'),
    run: (page) => exec(page, 'sheet.command.set-range-font-family', { value: 'Times New Roman' }),
  },
  {
    name: 'style-italic-underline-strike',
    description: 'Select A1, italic, underline, strikethrough',
    variants: ['lld'],
    driver: 'command',
    setup: (page) => select(page, 'A1'),
    run: async (page) => {
      await exec(page, 'sheet.command.set-range-italic');
      await exec(page, 'sheet.command.set-range-underline');
      await exec(page, 'sheet.command.set-range-stroke');
    },
  },
  {
    name: 'style-align-horizontal',
    description: 'Select A1, centre',
    variants: ['lld'],
    driver: 'command',
    setup: (page) => select(page, 'A1'),
    run: (page) => exec(page, 'sheet.command.set-horizontal-text-align', { value: 2 }),
  },
  {
    name: 'style-align-vertical',
    description: 'Select A1, vertical middle',
    variants: ['lld'],
    driver: 'command',
    setup: (page) => select(page, 'A1'),
    run: (page) => exec(page, 'sheet.command.set-vertical-text-align', { value: 2 }),
  },
  {
    name: 'style-wrap',
    description: 'Select D1 (text "hello"), wrap text',
    variants: ['lld'],
    driver: 'command',
    setup: (page) => select(page, 'D1'),
    run: (page) => exec(page, 'sheet.command.set-text-wrap', { value: 3 }),
  },
  {
    name: 'style-border-all',
    description: 'Select A1:B2, all borders',
    variants: ['lld'],
    driver: 'command',
    setup: (page) => select(page, 'A1:B2'),
    run: (page) => exec(page, 'sheet.command.set-border-basic', { value: { type: 'all', style: 1, color: '#000000' } }),
  },
  {
    name: 'style-clear-format',
    description: 'Select B2 (styled), clear formatting',
    variants: ['lld'],
    driver: 'command',
    setup: (page) => select(page, 'B2'),
    run: (page) => exec(page, 'sheet.command.clear-selection-format'),
  },
  {
    name: 'row-insert-above',
    description: 'Select row 3 (A3:L3), insert one row above (context menu command)',
    variants: ['lld', 'formula-ui'],
    driver: 'command',
    setup: (page) => select(page, 'A3:L3'),
    run: (page) => exec(page, 'sheet.command.insert-row-before', { value: 1 }),
  },
  {
    name: 'row-insert-below',
    description: 'Select row 3, insert one row below',
    variants: ['lld'],
    driver: 'command',
    setup: (page) => select(page, 'A3:L3'),
    run: (page) => exec(page, 'sheet.command.insert-row-after', { value: 1 }),
  },
  {
    name: 'row-delete',
    description: 'Select rows 5-6, delete rows',
    variants: ['lld', 'formula-ui'],
    driver: 'command',
    setup: (page) => select(page, 'A5:L6'),
    run: (page) =>
      exec(page, 'sheet.command.remove-row', {
        range: { startRow: 4, endRow: 5, startColumn: 0, endColumn: 11, rangeType: 1 },
      }),
  },
  {
    name: 'col-insert-left',
    description: 'Select column B, insert one column to the left',
    variants: ['lld', 'formula-ui'],
    driver: 'command',
    setup: (page) => select(page, 'B1:B30'),
    run: (page) => exec(page, 'sheet.command.insert-col-before', { value: 1 }),
  },
  {
    name: 'col-insert-right',
    description: 'Select column B, insert one column to the right',
    variants: ['lld'],
    driver: 'command',
    setup: (page) => select(page, 'B1:B30'),
    run: (page) => exec(page, 'sheet.command.insert-col-after', { value: 1 }),
  },
  {
    name: 'col-delete',
    description: 'Select columns B-C, delete columns',
    variants: ['lld', 'formula-ui'],
    driver: 'command',
    setup: (page) => select(page, 'B1:C30'),
    run: (page) =>
      exec(page, 'sheet.command.remove-col', {
        range: { startRow: 0, endRow: 29, startColumn: 1, endColumn: 2, rangeType: 2 },
      }),
  },
  {
    name: 'merge-all',
    description: 'Select A9:B10 (empty cells), merge all',
    variants: ['lld'],
    driver: 'command',
    setup: (page) => select(page, 'A9:B10'),
    run: (page) => exec(page, 'sheet.command.add-worksheet-merge-all'),
  },
  {
    name: 'merge-horizontal',
    description: 'Select A9:B10 (empty cells), merge horizontally',
    variants: ['lld'],
    driver: 'command',
    setup: (page) => select(page, 'A9:B10'),
    run: (page) => exec(page, 'sheet.command.add-worksheet-merge-horizontal'),
  },
  {
    name: 'merge-all-nonempty-confirm',
    description: 'Select A5:B6 (cells with data), merge all: Univer asks for confirmation; the dialog is accepted',
    variants: ['lld'],
    driver: 'ui',
    setup: (page) => select(page, 'A5:B6'),
    run: async (page) => {
      await page.evaluate(() => {
        void window.S1.state.api.executeCommand('sheet.command.add-worksheet-merge-all');
      });
      await page.waitForTimeout(500);
      await page.getByRole('button', { name: /^(ok|confirm|yes)$/i }).first().click({ timeout: 4000 });
    },
  },
  {
    name: 'unmerge',
    description: 'Select E1:F2 (a merged range), unmerge',
    variants: ['lld'],
    driver: 'command',
    setup: (page) => select(page, 'E1:F2'),
    run: (page) => exec(page, 'sheet.command.remove-worksheet-merge'),
  },
  {
    name: 'col-width-drag',
    description: 'Drag the border between column A and B in the column header by +50 px',
    variants: ['lld'],
    driver: 'ui',
    run: async (page) => {
      await page.mouse.move(126, 114);
      await page.mouse.down();
      await page.mouse.move(150, 114, { steps: 5 });
      await page.mouse.move(176, 114, { steps: 5 });
      await page.mouse.up();
    },
  },
  {
    name: 'col-width-command',
    description: 'Set the width of column B to 120',
    variants: ['lld'],
    driver: 'command',
    run: (page) =>
      exec(page, 'sheet.command.set-worksheet-col-width', {
        ranges: [{ startRow: 0, endRow: 29, startColumn: 1, endColumn: 1, rangeType: 2 }],
        value: 120,
      }),
  },
  {
    name: 'row-height-drag',
    description: 'Drag the border under row 1 in the row header by +20 px',
    variants: ['lld'],
    driver: 'ui',
    run: async (page) => {
      await page.mouse.move(22, 148);
      await page.mouse.down();
      await page.mouse.move(22, 160, { steps: 5 });
      await page.mouse.move(22, 168, { steps: 5 });
      await page.mouse.up();
    },
  },
  {
    name: 'row-height-command',
    description: 'Set the height of row 2 to 48',
    variants: ['lld'],
    driver: 'command',
    run: (page) =>
      exec(page, 'sheet.command.set-row-height', {
        ranges: [{ startRow: 1, endRow: 1, startColumn: 0, endColumn: 11, rangeType: 1 }],
        value: 48,
      }),
  },
  {
    name: 'freeze-first-row',
    description: 'Freeze the first row',
    variants: ['lld'],
    driver: 'command',
    run: (page) => exec(page, 'sheet.command.set-first-row-frozen'),
  },
  {
    name: 'freeze-first-column',
    description: 'Freeze the first column',
    variants: ['lld'],
    driver: 'command',
    run: (page) => exec(page, 'sheet.command.set-first-column-frozen'),
  },
  {
    name: 'freeze-to-selection',
    description: 'Select C4, freeze to selection (rows above and columns left of C4)',
    variants: ['lld'],
    driver: 'command',
    setup: (page) => select(page, 'C4'),
    run: (page) => exec(page, 'sheet.command.set-selection-frozen'),
  },
  {
    name: 'freeze-cancel',
    description: 'Freeze to C4, then cancel freeze (recorded: the cancel only)',
    variants: ['lld'],
    driver: 'command',
    setup: async (page) => {
      await select(page, 'C4');
      await exec(page, 'sheet.command.set-selection-frozen');
    },
    run: (page) => exec(page, 'sheet.command.cancel-frozen'),
  },
  {
    name: 'sheet-add-ui',
    description: 'Click the "+" button in the sheet bar',
    variants: ['lld'],
    driver: 'ui',
    run: async (page) => {
      await page.mouse.click(35, 882);
    },
  },
  {
    name: 'sheet-add-command',
    description: 'sheet.command.insert-sheet with no params',
    variants: ['lld'],
    driver: 'command',
    run: (page) => exec(page, 'sheet.command.insert-sheet'),
  },
  {
    name: 'sheet-remove',
    description: 'Remove Sheet3',
    variants: ['lld'],
    driver: 'command',
    run: (page) => exec(page, 'sheet.command.remove-sheet', { unitId: 'wb-s1', subUnitId: 'sh3' }),
  },
  {
    name: 'sheet-rename',
    description: 'Rename Sheet2 to "Data"',
    variants: ['lld', 'formula-ui'],
    driver: 'command',
    run: (page) => exec(page, 'sheet.command.set-worksheet-name', { unitId: 'wb-s1', subUnitId: 'sh2', name: 'Data' }),
  },
  {
    name: 'sheet-move',
    description: 'Move Sheet3 to the first position',
    variants: ['lld'],
    driver: 'command',
    run: (page) => exec(page, 'sheet.command.set-worksheet-order', { unitId: 'wb-s1', subUnitId: 'sh3', order: 0 }),
  },
  {
    name: 'sheet-copy',
    description: 'Copy Sheet1 (sheet.command.copy-sheet)',
    variants: ['lld'],
    driver: 'command',
    run: (page) => exec(page, 'sheet.command.copy-sheet', { unitId: 'wb-s1', subUnitId: 'sh1' }),
  },
  {
    name: 'range-move-drag',
    description: 'Select A5:B6 and drag its top border down by 6 rows',
    variants: ['lld'],
    driver: 'ui',
    setup: (page) => select(page, 'A5:B6'),
    run: async (page) => {
      await page.mouse.move(126, 221);
      await page.mouse.down();
      await page.mouse.move(126, 260, { steps: 5 });
      await page.mouse.move(126, 365, { steps: 8 });
      await page.mouse.up();
    },
  },
  {
    name: 'range-move-command',
    description: 'sheet.command.move-range from A5:B6 to A12:B13',
    variants: ['lld'],
    driver: 'command',
    run: (page) =>
      exec(page, 'sheet.command.move-range', {
        fromRange: { startRow: 4, endRow: 5, startColumn: 0, endColumn: 1 },
        toRange: { startRow: 11, endRow: 12, startColumn: 0, endColumn: 1 },
      }),
  },
  {
    name: 'row-count-append',
    description: 'sheet.command.append-row (the command typing or pasting below the last row runs: insert-row at the end)',
    variants: ['lld'],
    driver: 'command',
    run: (page) => exec(page, 'sheet.command.append-row', { unitId: 'wb-s1', subUnitId: 'sh1', cellValue: {}, insertRowNums: 1, maxRows: 30, maxColumns: 12 }),
  },
  {
    name: 'row-count-set',
    description: 'sheet.command.set-worksheet-row-count 30 -> 40, then 40 -> 25 (recorded: both)',
    variants: ['lld'],
    driver: 'command',
    run: async (page) => {
      await exec(page, 'sheet.command.set-worksheet-row-count', { unitId: 'wb-s1', subUnitId: 'sh1', rowCount: 40 });
      await exec(page, 'sheet.command.set-worksheet-row-count', { unitId: 'wb-s1', subUnitId: 'sh1', rowCount: 25 });
    },
  },
  {
    name: 'col-count-set',
    description: 'sheet.command.set-worksheet-column-count 12 -> 15, then 15 -> 10',
    variants: ['lld'],
    driver: 'command',
    run: async (page) => {
      await exec(page, 'sheet.command.set-worksheet-column-count', { unitId: 'wb-s1', subUnitId: 'sh1', columnCount: 15 });
      await exec(page, 'sheet.command.set-worksheet-column-count', { unitId: 'wb-s1', subUnitId: 'sh1', columnCount: 10 });
    },
  },
];

const VARIANTS = ['lld', 'formula-ui'];

for (const variant of VARIANTS) {
  for (const action of ACTIONS.filter((a) => a.variants.includes(variant))) {
    test(`fixture ${variant}/${action.name}`, async ({ page }) => {
      await openUniver(page, { variant });
      if (action.setup) await action.setup(page);
      await page.waitForTimeout(300);
      const before = await page.evaluate(() => ({
        sheet: window.S1.sheetState(),
        sheets: window.S1.state.api.getActiveWorkbook().getSheets().map((s) => ({ id: s.getSheetId(), name: s.getSheetName() })),
      }));
      await page.evaluate(() => window.S1.startRecorder());
      let error = null;
      try {
        await action.run(page);
      } catch (e) {
        error = String(e).slice(0, 400);
      }
      await page.waitForTimeout(700);
      const events = await page.evaluate(() => window.S1.stopRecorder());
      const after = await page.evaluate(() => ({
        sheet: window.S1.sheetState(),
        sheets: window.S1.state.api.getActiveWorkbook().getSheets().map((s) => ({ id: s.getSheetId(), name: s.getSheetName() })),
      }));
      const mutationIds = [...new Set(events.filter((e) => e.type === 'MUTATION' && e.phase === 'after').map((e) => e.id))];
      const fixture = {
        action: action.name,
        description: action.description,
        variant,
        driver: action.driver,
        univer: '1.5.2',
        error,
        mutationIds,
        sheetBefore: before.sheet,
        sheetsBefore: before.sheets,
        events: events.map(slim),
        sheetAfter: after.sheet,
        sheetsAfter: after.sheets,
      };
      const dir = join(FIXTURES, variant);
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, `${action.name}.json`), `${JSON.stringify(fixture, null, 2)}\n`);
      summary.checks[`${variant}/${action.name}`] = {
        driver: action.driver,
        error,
        eventCount: events.length,
        mutationIds,
      };
      expect(error).toBeNull();
      expect(events.length).toBeGreaterThan(0);
    });
  }
}
