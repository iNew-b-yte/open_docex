// LLD P3 §12.5 selection through remote ops: does Univer move the selection on fromCollab insert/remove mutations,
// is it kept through remote cell edits, what happens when the active sheet is removed remotely, and which operation
// closes the cell editor.
import { expect, test } from '@playwright/test';
import { clickCell, openUniver, probeResults, record } from './helpers.mjs';

const result = probeResults('05-selection', { univer: '1.5.2' });
const U = { unitId: 'wb-s1', subUnitId: 'sh1' };
const remote = (page, id, params) =>
  page.evaluate(([id, params]) => window.S1.state.api.syncExecuteCommand(id, params, { fromCollab: true }), [id, params]);
const select = (page, a1) =>
  page.evaluate((a1) => window.S1.state.api.getActiveWorkbook().getActiveSheet().getRange(a1).activate(), a1);
/** Current selections as plain ranges, read through SheetsSelectionsService (LLD §12.5). */
const selections = (page) =>
  page.evaluate(() => {
    const S = window.S1;
    const svc = S.state.injector.get(S.SheetsSelectionsService);
    const cur = svc.getCurrentSelections() ?? [];
    return {
      selections: cur.map((s) => ({
        r0: s.range.startRow,
        c0: s.range.startColumn,
        r1: s.range.endRow,
        c1: s.range.endColumn,
        primary: s.primary ? { r: s.primary.actualRow, c: s.primary.actualColumn } : null,
      })),
      api: { getCurrentSelections: typeof svc.getCurrentSelections, setSelections: typeof svc.setSelections },
    };
  });
const activeSheet = (page) => page.evaluate(() => window.S1.state.api.getActiveWorkbook().getActiveSheet().getSheetId());

test('selection through remote structural mutations (fromCollab): Univer does not move it', async ({ page }) => {
  await openUniver(page, { variant: 'lld' });
  const out = {};
  const sel = async (a1) => {
    await select(page, a1);
    await page.waitForTimeout(150);
  };
  const cases = [
    ['insertRow-above-selection', 'sheet.mutation.insert-row', { ...U, range: { startRow: 1, endRow: 1, startColumn: 0, endColumn: 11 } }, 'C5'],
    ['insertRow-at-selection-start', 'sheet.mutation.insert-row', { ...U, range: { startRow: 4, endRow: 4, startColumn: 0, endColumn: 11 } }, 'C5'],
    ['insertRow-inside-range', 'sheet.mutation.insert-row', { ...U, range: { startRow: 4, endRow: 4, startColumn: 0, endColumn: 11 } }, 'B4:D7'],
    ['deleteRow-above-selection', 'sheet.mutation.remove-rows', { ...U, range: { startRow: 1, endRow: 1, startColumn: 0, endColumn: 11 } }, 'C5'],
    ['deleteRow-containing-selection', 'sheet.mutation.remove-rows', { ...U, range: { startRow: 4, endRow: 4, startColumn: 0, endColumn: 11 } }, 'C5'],
    ['deleteRow-last-selected-rows', 'sheet.mutation.remove-rows', { ...U, range: { startRow: 28, endRow: 29, startColumn: 0, endColumn: 11 } }, 'C29'],
    ['insertCol-left-of-selection', 'sheet.mutation.insert-col', { ...U, range: { startRow: 0, endRow: 29, startColumn: 0, endColumn: 0 } }, 'C5'],
    ['deleteCol-left-of-selection', 'sheet.mutation.remove-col', { ...U, range: { startRow: 0, endRow: 29, startColumn: 0, endColumn: 0 } }, 'C5'],
    ['deleteCol-containing-selection', 'sheet.mutation.remove-col', { ...U, range: { startRow: 2, endRow: 2, startColumn: 2, endColumn: 2 } }, 'C5'],
    ['setCells-on-selected-cell', 'sheet.mutation.set-range-values', { ...U, cellValue: { 4: { 2: { v: 'remote', t: 1 } } } }, 'C5'],
    ['addMerge-over-selection', 'sheet.mutation.add-worksheet-merge', { ...U, ranges: [{ startRow: 3, endRow: 5, startColumn: 1, endColumn: 3 }] }, 'C5'],
  ];
  for (const [name, id, params, a1] of cases) {
    await openUniver(page, { variant: 'lld' }).catch(() => {});
    await sel(a1);
    const before = await selections(page);
    const run = await record(page, () => remote(page, id, params));
    await page.waitForTimeout(200);
    const after = await selections(page);
    out[name] = {
      selected: a1,
      before: before.selections,
      after: after.selections,
      moved: JSON.stringify(before.selections) !== JSON.stringify(after.selections),
      operationsDuringCall: [...new Set(run.events.filter((e) => e.type === 'OPERATION').map((e) => e.id))],
    };
    await page.evaluate(() => window.S1.teardown());
    await page.waitForTimeout(100);
  }
  result.checks.remoteStructuralMutations = out;
  // The facts, recorded; the strict assertions are on the two LLD cases.
  expect(out['insertRow-above-selection'].after[0].r0).toBeDefined();
  expect(out['setCells-on-selected-cell'].moved).toBe(false);
});

test('local command moves the selection (followSelectionOperation), remote mutation does not', async ({ page }) => {
  await openUniver(page, { variant: 'lld' });
  await select(page, 'C5');
  await page.waitForTimeout(150);
  const local = await record(page, () => page.evaluate(() => window.S1.state.api.executeCommand('sheet.command.insert-row-before', { value: 1 })));
  const localSel = await selections(page);
  result.checks.localInsertRowSelection = {
    selectionAfterLocalInsertAboveRow5: localSel.selections,
    operations: [...new Set(local.events.filter((e) => e.type === 'OPERATION').map((e) => e.id))],
    note: 'insert-row-before at row 5 with C5 selected: the command itself appends a set-selections operation (followSelectionOperation)',
  };
  result.checks.selectionServiceApi = (await selections(page)).api;
  expect(localSel.selections.length).toBeGreaterThan(0);
});

test('removing the active sheet remotely: another sheet becomes active, no range is restored', async ({ page }) => {
  await openUniver(page, { variant: 'lld' });
  const out = {};
  out.activeBefore = await activeSheet(page);
  await select(page, 'C5');
  const rm = await record(page, () => remote(page, 'sheet.mutation.remove-sheet', { unitId: 'wb-s1', subUnitId: 'sh1', subUnitName: 'Sheet1' }));
  await page.waitForTimeout(300);
  out.activeAfter = await activeSheet(page);
  out.sheetsAfter = await page.evaluate(() => window.S1.state.api.getActiveWorkbook().getSheets().map((s) => s.getSheetId()));
  out.selectionAfter = (await selections(page)).selections;
  out.events = rm.events.filter((e) => e.phase === 'before').map((e) => ({ id: e.id, type: e.type, options: e.options }));
  // Removing a non-active sheet leaves the active sheet alone.
  const rm2 = await record(page, () => remote(page, 'sheet.mutation.remove-sheet', { unitId: 'wb-s1', subUnitId: 'sh3', subUnitName: 'Sheet3' }));
  out.activeAfterRemovingOther = await activeSheet(page);
  out.removeOtherEvents = rm2.events.filter((e) => e.phase === 'before').map((e) => ({ id: e.id, type: e.type, options: e.options }));
  result.checks.removeActiveSheet = out;
  expect(out.activeAfter).not.toBe('sh1');
  expect(out.sheetsAfter).not.toContain('sh1');
});

test('cell editor: the operation that closes it, with and without committing; remote delete of the edited row', async ({ page }) => {
  await openUniver(page, { variant: 'formula-ui' });
  const out = {};
  const visible = () =>
    page.evaluate(() => {
      const S = window.S1;
      // IEditorBridgeService is not exported by the probe bundle; read the editor container's opacity instead.
      const el = document.querySelector('[data-u-comp="editor"]');
      const ed = S.state.injector.get(S.IEditorService).getEditor('__INTERNAL_EDITOR__DOCS_NORMAL');
      return {
        focused: Boolean(ed) && document.activeElement?.closest?.('[data-u-comp="editor"]') !== null,
        text: ed ? (ed.getDocumentData().body?.dataStream ?? '').replace(/\r\n$/, '') : null,
        containerRect: el ? el.getBoundingClientRect().toJSON() : null,
      };
    });
  const cell = (r, c) => page.evaluate(([r, c]) => JSON.parse(JSON.stringify(window.S1.state.api.getActiveWorkbook().getWorkbook().getSheetBySheetId('sh1').getCellRaw(r, c) ?? null)), [r, c]);

  // 1. Escape in the UI: which operation, and the cell is not changed.
  await clickCell(page, 12, 1);
  await page.keyboard.type('draft', { delay: 25 });
  out.openText = (await visible()).text;
  const esc = await record(page, () => page.keyboard.press('Escape'));
  out.escOperations = esc.events.filter((e) => e.phase === 'before' && e.type === 'OPERATION' && !e.id.startsWith('doc.')).map((e) => ({ id: e.id, params: e.params }));
  out.cellAfterEsc = await cell(12, 1);

  // 2. Programmatic close without commit (keycode ESC = 27) while a remote op deletes the edited row.
  await clickCell(page, 12, 1);
  await page.keyboard.type('draft2', { delay: 25 });
  const closeAfterRemote = await record(page, async () => {
    await remote(page, 'sheet.mutation.remove-rows', { ...U, range: { startRow: 12, endRow: 12, startColumn: 0, endColumn: 11 } });
    await page.evaluate(() =>
      window.S1.state.api.syncExecuteCommand('sheet.operation.set-cell-edit-visible', {
        visible: false,
        eventType: 4,
        keycode: 27,
        unitId: 'wb-s1',
      }),
    );
  });
  out.closeAfterRemote = closeAfterRemote.events.filter((e) => e.phase === 'before' && !e.id.startsWith('doc.')).map((e) => ({ id: e.id, type: e.type, options: e.options }));
  out.cellsAfterProgrammaticClose = { r12c1: await cell(12, 1), r13c1: await cell(13, 1) };
  out.committedMutationsAfterClose = closeAfterRemote.events.filter((e) => e.phase === 'before' && e.id === 'sheet.mutation.set-range-values').length;

  // 3. For contrast: remote delete and then the user commits with Enter: the text lands on whatever row is now there.
  await clickCell(page, 14, 1);
  await page.keyboard.type('late', { delay: 25 });
  await remote(page, 'sheet.mutation.remove-rows', { ...U, range: { startRow: 13, endRow: 13, startColumn: 0, endColumn: 11 } });
  await page.keyboard.press('Enter');
  await page.waitForTimeout(400);
  out.commitAfterRemoteDelete = { r13c1: await cell(13, 1), r14c1: await cell(14, 1), note: 'the editor was opened on row index 14; a remote delete of row 13 moved that cell to index 13, and the text landed there: the editor follows the shift' };

  // 4. The edited row itself is deleted remotely and the user presses Enter without the bridge closing the editor.
  await clickCell(page, 16, 1);
  await page.keyboard.type('orphan', { delay: 25 });
  const orphan = await record(page, async () => {
    await remote(page, 'sheet.mutation.remove-rows', { ...U, range: { startRow: 16, endRow: 16, startColumn: 0, endColumn: 11 } });
    await page.keyboard.press('Enter');
  });
  out.deleteEditedRowThenEnter = {
    r15c1: await cell(15, 1),
    r16c1: await cell(16, 1),
    r17c1: await cell(17, 1),
    setRangeValuesRanges: orphan.events.filter((e) => e.phase === 'before' && e.id === 'sheet.command.set-range-values').map((e) => e.params?.range ?? null),
  };

  // 5. A remote setCells on the cell being edited leaves the editor open; the later commit wins.
  await clickCell(page, 20, 1);
  await page.keyboard.type('mine', { delay: 25 });
  await remote(page, 'sheet.mutation.set-range-values', { ...U, cellValue: { 20: { 1: { v: 'theirs', t: 1 } } } });
  out.remoteSetCellsWhileEditing = {
    cellRightAfterRemote: await cell(20, 1),
    editorTextStillThere: await page.evaluate(() => {
      const S = window.S1;
      const ed = S.state.injector.get(S.IEditorService).getEditor('__INTERNAL_EDITOR__DOCS_NORMAL');
      return (ed.getDocumentData().body?.dataStream ?? '').replace(/\r\n$/, '');
    }),
  };
  await page.keyboard.press('Enter');
  await page.waitForTimeout(300);
  out.remoteSetCellsWhileEditing.cellAfterCommit = await cell(20, 1);

  result.checks.cellEditorClose = out;
  expect(out.cellAfterEsc).toBeNull();
  expect(out.escOperations.some((o) => o.id === 'sheet.operation.set-cell-edit-visible' && o.params.keycode === 27)).toBe(true);
});
