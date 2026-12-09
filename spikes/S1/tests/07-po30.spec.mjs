// PO-30 / LLD P3 §12.6 "Cached values": what a cell shows when a user types a NEW formula (f without v) with
// formula execution off. Facts only; the "not calculated" styling is V2-05's design.
import { expect, test } from '@playwright/test';
import { clickCell, openUniver, probeResults, RESULTS } from './helpers.mjs';
import { join } from 'node:path';

const result = probeResults('07-po30', { univer: '1.5.2' });

test('typed new formula with execution off: raw cell, displayed value, formula bar text, set-range-values params', async ({ page }) => {
  await openUniver(page, { variant: 'formula-ui' });
  const cases = [
    ['=A1+B1', 2, 1],
    ['=SUM(A1:B1)', 3, 1],
    ['=1+1', 4, 1],
    ['=UNKNOWNFN(1)', 5, 1],
    ["=A1&\"x\"", 6, 1],
  ];
  const out = {};
  for (const [text, r, c] of cases) {
    await page.evaluate(() => window.S1.startRecorder());
    await clickCell(page, r + 8, c);
    await page.keyboard.type(text, { delay: 20 });
    await page.keyboard.press('Enter');
    await page.waitForTimeout(500);
    const events = await page.evaluate(() => window.S1.stopRecorder());
    const row = r + 8;
    const state = await page.evaluate(
      ([row, c]) => {
        const wb = window.S1.state.api.getActiveWorkbook();
        const ws = wb.getSheetBySheetId('sh1');
        const raw = ws.getSheet().getCellRaw(row, c);
        const rendered = ws.getSheet().getCell(row, c);
        const range = ws.getRange(row, c);
        return {
          raw: JSON.parse(JSON.stringify(raw ?? null)),
          cellThroughInterceptors: JSON.parse(JSON.stringify(rendered ?? null)),
          displayValue: range.getDisplayValue(),
          value: range.getValue(),
          formula: range.getFormula(),
        };
      },
      [row, c],
    );
    await clickCell(page, row, c);
    await page.waitForTimeout(400);
    const bar = await page.evaluate(() => {
      const S = window.S1;
      const ed = S.state.injector.get(S.IEditorService).getEditor('__INTERNAL_EDITOR__DOCS_FORMULA_BAR');
      return ed ? (ed.getDocumentData().body?.dataStream ?? '').replace(/\r\n$/, '') : null;
    });
    const commit = events.find((e) => e.phase === 'before' && e.id === 'sheet.mutation.set-range-values');
    out[text] = { cell: state, formulaBar: bar, committedMutationParams: commit?.params ?? null };
  }
  // Screenshot of the grid area with the typed formulas, as evidence of what a user sees.
  await clickCell(page, 20, 5);
  await page.screenshot({ path: join(RESULTS, 'po30-typed-formulas.png'), clip: { x: 0, y: 124 + 10 * 24, width: 420, height: 24 * 6 } });
  result.checks.typedNewFormula = out;
  expect(out['=A1+B1'].cell.raw.f).toBe('=A1+B1');
  expect(out['=A1+B1'].formulaBar).toBe('=A1+B1');
});

test('PO-30 contrast: a loaded { f } cell with no v, and a { v, f } cell, both with execution off', async ({ page }) => {
  await openUniver(page, { variant: 'lld' });
  const out = await page.evaluate(() => {
    const ws = window.S1.state.api.getActiveWorkbook().getSheetBySheetId('sh1');
    const read = (r, c) => {
      const range = ws.getRange(r, c);
      return { display: range.getDisplayValue(), value: range.getValue(), raw: JSON.parse(JSON.stringify(ws.getSheet().getCellRaw(r, c) ?? null)) };
    };
    return { fWithoutV_A3: read(2, 0), vAndF_C1: read(0, 2) };
  });
  result.checks.loadedCells = out;
  expect(out.vAndF_C1.display).toBe('3');
});
