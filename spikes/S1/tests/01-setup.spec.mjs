// LLD P3 §12.1 (Univer setup): plugin set, no recalculation, {v, f} display, formula bar, setEditable, dispose.
// Also the finding that the LLD plugin set has no working cell editor (sheets-ui needs a component that only
// sheets-formula-ui registers).
import { expect, test } from '@playwright/test';
import { clickCell, cellXY, openUniver, probeResults } from './helpers.mjs';

const result = probeResults('01-setup', { univer: '1.5.2' });

/** Reads display text of cell (r, c) and its raw cell data through the facade. */
const readCell = (page, r, c, sheetId = 'sh1') =>
  page.evaluate(
    ([r, c, sheetId]) => {
      const S = window.S1;
      const wb = S.state.api.getActiveWorkbook();
      const ws = wb.getSheetBySheetId(sheetId);
      const raw = ws.getSheet().getCellRaw(r, c);
      return { display: ws.getRange(r, c).getDisplayValue(), raw: JSON.parse(JSON.stringify(raw ?? null)) };
    },
    [r, c, sheetId],
  );

/** Text of the formula bar's editor document, if the formula bar editor exists. */
const formulaBarText = (page) =>
  page.evaluate(() => {
    const S = window.S1;
    const es = S.state.injector.get(S.IEditorService);
    const ed = es.getEditor('__INTERNAL_EDITOR__DOCS_FORMULA_BAR');
    if (!ed) return null;
    return (ed.getDocumentData().body?.dataStream ?? '').replace(/\r\n$/, '');
  });

test('boot with the LLD §12.1 plugin set: no errors, formula-ui/data plugins absent', async ({ page }) => {
  const { errors } = await openUniver(page, { variant: 'lld' });
  const lldCommands = await page.evaluate(() => window.S1.listCommands());
  expect(errors.filter((e) => !/Download the React DevTools/.test(e))).toEqual([]);

  // The commands that exist only with sheets-formula and sheets-formula-ui, found by booting that variant too.
  await page.evaluate(() => window.S1.teardown());
  await openUniver(page, { variant: 'formula-ui' });
  const uiCommands = await page.evaluate(() => window.S1.listCommands());
  const onlyWithFormulaUi = Object.keys(uiCommands).filter((id) => !(id in lldCommands));
  result.checks.registeredCommandCount = { lld: Object.keys(lldCommands).length, formulaUi: Object.keys(uiCommands).length };
  result.checks.commandsOnlyWithFormulaPlugins = onlyWithFormulaUi;
  // Ids that belong to the plugins LLD §12.1 leaves out (filter, sort, data validation, conditional formatting,
  // numfmt-ui, drawing, thread-comment, hyper-link). The base sheets package keeps `sheet.mutation.set.numfmt`,
  // `sheet.mutation.remove.numfmt` and `sheet.command.reorder-range`, which are not in this list.
  const excluded = /filter|sort-range|data-validation|conditional|hyper-?link|drawing|comment|numfmt\.(set|open|add|remove)\.|sheet\.operation\.open\.numfmt/i;
  const allIds = Object.keys(uiCommands);
  // These ids live in the base @univerjs/sheets package (they only mark formula dependencies dirty).
  const inBasePackage = new Set([
    'sheet.mutation.set.numfmt',
    'sheet.mutation.remove.numfmt',
    'sheet.mutation.mark-dirty-filter-change',
    'sheet.mutation.data-validation-formula-mark-dirty',
  ]);
  result.checks.excludedPluginCommandsInBaseSheetsPackage = allIds.filter((id) => excluded.test(id) && inBasePackage.has(id));
  result.checks.excludedPluginCommandsPresent = allIds.filter((id) => excluded.test(id) && !inBasePackage.has(id));
  expect(result.checks.excludedPluginCommandsPresent).toEqual([]);
  expect(onlyWithFormulaUi.length).toBeGreaterThan(0);
});

test('LLD plugin set: typing into a cell does nothing, because the cell editor never mounts', async ({ page }) => {
  await openUniver(page, { variant: 'lld' });
  await page.evaluate(() => window.S1.startRecorder());
  await clickCell(page, 2, 1);
  await page.keyboard.type('abc', { delay: 20 });
  await page.keyboard.press('Enter');
  await page.waitForTimeout(400);
  const events = await page.evaluate(() => window.S1.stopRecorder());
  const cellAfter = await readCell(page, 2, 1);
  const state = await page.evaluate(() => {
    const S = window.S1;
    const es = S.state.injector.get(S.IEditorService);
    const rm = S.state.injector.get(S.IRenderManagerService);
    return {
      editorsRegistered: [...es._editors.keys()],
      renderUnits: [...rm._renderMap.keys()],
      editorContainerInDom: document.querySelectorAll('[data-u-comp="editor"]').length,
      contentEditableInDom: document.querySelectorAll('[contenteditable="true"]').length,
      formulaBarEditorComponent: Boolean(
        S.state.injector.get(S.IEditorService).getEditor('__INTERNAL_EDITOR__DOCS_FORMULA_BAR'),
      ),
    };
  });
  result.checks.lldTyping = {
    typed: 'abc',
    cellAfter,
    editorState: state,
    docMutationsSeen: events.filter((e) => e.id.startsWith('doc.')).length,
    setRangeValuesSeen: events.filter((e) => e.id.includes('set-range-values')).length,
    why: "sheets-ui's EditorContainer renders componentManager.get('EMBEDDING_FORMULA_EDITOR_COMPONENT_KEY'); only @univerjs/sheets-formula-ui registers it",
  };
  expect(cellAfter.raw).toBeNull();
  expect(state.editorsRegistered).toEqual([]);
  expect(state.contentEditableInDom).toBe(0);
});

test('{ v, f } shows v and no recalculation happens (notExecuteFormula: true), LLD set and formula-ui set', async ({ page }) => {
  for (const variant of ['lld', 'formula-ui']) {
    await openUniver(page, { variant });
    const a2 = await readCell(page, 1, 0);
    const c1 = await readCell(page, 0, 2);
    // A1 = 10 through a local set-range-values (as a user edit would do). SUM(A1:B1) would now be 12.
    await page.evaluate(() => {
      const S = window.S1;
      S.state.api.syncExecuteCommand('sheet.mutation.set-range-values', {
        unitId: 'wb-s1',
        subUnitId: 'sh1',
        cellValue: { 0: { 0: { v: 10, t: 2 } } },
      });
    });
    await page.waitForTimeout(500);
    const a1 = await readCell(page, 0, 0);
    const a2After = await readCell(page, 1, 0);
    const c1After = await readCell(page, 0, 2);
    result.checks[`noRecalc_${variant}`] = { a2Initial: a2, c1Initial: c1, a1After: a1, a2After, c1After };
    expect(a2.display).toBe('99');
    expect(a2.raw.f).toBe('=SUM(A1:B1)');
    expect(a2After.display).toBe('99');
    expect(c1After.display).toBe('3');
    await page.evaluate(() => window.S1.teardown());
  }
});

test('control: engine not disabled (notExecuteFormula: false, formula-ui set) recalculates', async ({ page }) => {
  await openUniver(page, { variant: 'formula-ui', notExecuteFormula: false });
  await page.waitForTimeout(1500);
  const a2Initial = await readCell(page, 1, 0);
  await page.evaluate(() => {
    window.S1.state.api.syncExecuteCommand('sheet.mutation.set-range-values', {
      unitId: 'wb-s1',
      subUnitId: 'sh1',
      cellValue: { 0: { 0: { v: 10, t: 2 } } },
    });
  });
  await page.waitForTimeout(1500);
  const a2After = await readCell(page, 1, 0);
  const c1After = await readCell(page, 0, 2);
  result.checks.controlEngineExecuting = { a2Initial, a2After, c1After };
  // Editing A1 makes SUM(A1:B1) dirty; with the engine on it recalculates to 12.
  expect(a2After.raw.v === 12 || a2After.display === '12').toBe(true);
});

test('the formula bar shows f for a { v, f } cell (formula-ui set); the LLD set has no formula bar editor', async ({ page }) => {
  await openUniver(page, { variant: 'lld' });
  await clickCell(page, 1, 0); // A2 = { v: 99, f: SUM(A1:B1) }
  await page.waitForTimeout(500);
  result.checks.formulaBar_lld = { text: await formulaBarText(page) };
  await page.evaluate(() => window.S1.teardown());

  await openUniver(page, { variant: 'formula-ui' });
  await clickCell(page, 1, 0);
  await page.waitForTimeout(600);
  const withF = await formulaBarText(page);
  await clickCell(page, 0, 0); // A1: plain number
  await page.waitForTimeout(600);
  const plain = await formulaBarText(page);
  await clickCell(page, 0, 3); // D1: text
  await page.waitForTimeout(600);
  const text = await formulaBarText(page);
  result.checks.formulaBar_formulaUi = { a2: withF, a1: plain, d1: text };
  await page.screenshot({ path: 'test-results/formula-bar-a2.png' });
  expect(withF).toBe('=SUM(A1:B1)');
  expect(plain).toBe('1');
  expect(text).toBe('hello');
});

test('f stored without the leading "=" (our model) is shown as text, so the bridge must add and strip "="', async ({ page }) => {
  const workbook = {
    id: 'wb-eq',
    name: 'eq',
    appVersion: '1.5.2',
    locale: 'enUS',
    styles: {},
    sheetOrder: ['sh1'],
    sheets: {
      sh1: {
        id: 'sh1',
        name: 'Sheet1',
        rowCount: 10,
        columnCount: 6,
        cellData: { 0: { 0: { v: 3, f: 'A1+B1' }, 1: { v: 3, f: '=A1+B1' } } },
      },
    },
  };
  await openUniver(page, { variant: 'formula-ui', workbook });
  await clickCell(page, 0, 0);
  await page.waitForTimeout(500);
  const noEq = await formulaBarText(page);
  await clickCell(page, 0, 1);
  await page.waitForTimeout(500);
  const withEq = await formulaBarText(page);
  result.checks.leadingEquals = { fWithoutEquals_formulaBar: noEq, fWithEquals_formulaBar: withEq };
  expect(withEq).toBe('=A1+B1');
  // Without "=", the formula bar shows f verbatim, i.e. "A1+B1" without the equals sign.
  expect(noEq).toBe('A1+B1');
});

test('setEditable(false) blocks editing, but a fromCollab mutation still applies', async ({ page }) => {
  await openUniver(page, { variant: 'formula-ui' });
  await page.evaluate(() => window.S1.state.api.getActiveWorkbook().setEditable(false));
  await page.waitForTimeout(300);
  // 1. UI typing
  await clickCell(page, 2, 1);
  await page.keyboard.type('zzz', { delay: 20 });
  await page.keyboard.press('Enter');
  await page.waitForTimeout(500);
  const afterTyping = await readCell(page, 2, 1);
  // 2. command
  const commandResult = await page.evaluate(async () => {
    const S = window.S1;
    const api = S.state.api;
    const r = await api.executeCommand('sheet.command.set-range-values', {
      unitId: 'wb-s1',
      subUnitId: 'sh1',
      range: { startRow: 3, endRow: 3, startColumn: 1, endColumn: 1 },
      value: { v: 'cmd' },
    });
    return r;
  });
  const afterCommand = await readCell(page, 3, 1);
  // 3. the same change as a remote (fromCollab) mutation
  await page.evaluate(() => {
    window.S1.state.api.syncExecuteCommand(
      'sheet.mutation.set-range-values',
      { unitId: 'wb-s1', subUnitId: 'sh1', cellValue: { 3: { 1: { v: 'remote', t: 1 } } } },
      { fromCollab: true },
    );
  });
  const afterRemote = await readCell(page, 3, 1);
  // 4. a local mutation executed directly (no command), as a bridge bug would do
  await page.evaluate(() => {
    window.S1.state.api.syncExecuteCommand('sheet.mutation.set-range-values', {
      unitId: 'wb-s1',
      subUnitId: 'sh1',
      cellValue: { 4: { 1: { v: 'direct', t: 1 } } },
    });
  });
  const afterDirectMutation = await readCell(page, 4, 1);
  result.checks.setEditableFalse = { afterTyping, commandResult, afterCommand, afterRemote, afterDirectMutation };
  expect(afterTyping.raw).toBeNull();
  expect(afterCommand.raw).toBeNull();
  expect(afterRemote.raw.v).toBe('remote');
});

test('univer.dispose() removes the whole React tree, and a second boot works', async ({ page }) => {
  const { errors } = await openUniver(page, { variant: 'formula-ui' });
  const before = await page.evaluate(() => ({
    hostChildren: document.getElementById('univer-host').children.length,
    elementsInHost: document.getElementById('univer-host').querySelectorAll('*').length,
    bodyChildren: document.body.children.length,
  }));
  const rootsBefore = await page.evaluate(() => document.querySelectorAll('[data-u-comp="workbench-layout"]').length);
  const info = await page.evaluate(() => {
    const host = document.getElementById('univer-host');
    const bodyBefore = [...document.body.children].map((e) => e.tagName + '#' + e.id);
    const r = window.S1.teardown();
    return { r, bodyBefore, bodyAfter: [...document.body.children].map((e) => e.tagName + '#' + e.id), hostChildrenAfterTeardown: host.children.length };
  });
  await page.waitForTimeout(300);
  const after = await page.evaluate(() => ({
    workbenches: document.querySelectorAll('[data-u-comp="workbench-layout"]').length,
    canvases: document.querySelectorAll('canvas').length,
    contentEditable: document.querySelectorAll('[contenteditable]').length,
    univerSelectionContainers: document.querySelectorAll('[id^="univer-doc-selection-container"]').length,
    radixPortals: document.querySelectorAll('[data-radix-popper-content-wrapper]').length,
  }));
  // A second Univer in the same page: proves nothing global is left over.
  await page.evaluate(() => window.S1.boot({ variant: 'formula-ui' }));
  await page.waitForTimeout(800);
  const second = await page.evaluate(() => ({ workbenches: document.querySelectorAll('[data-u-comp="workbench-layout"]').length }));
  const secondErrors = errors.slice();
  result.checks.dispose = { before, rootsBefore, info, after, secondBoot: second, consoleErrorsDuringRun: secondErrors };
  expect(info.r.elementsAfter).toBe(0);
  expect(after.workbenches).toBe(0);
  expect(after.canvases).toBe(0);
  expect(second.workbenches).toBe(1);
});

test('layout probe for cellXY helper', async ({ page }) => {
  await openUniver(page, { variant: 'lld' });
  await clickCell(page, 2, 3);
  await page.waitForTimeout(300);
  const sel = await page.evaluate(() => {
    const r = window.S1.state.api.getActiveWorkbook().getActiveRange().getRange();
    return { r: r.startRow, c: r.startColumn };
  });
  result.checks.cellXY = { clicked: cellXY(2, 3), selected: sel };
  expect(sel).toEqual({ r: 2, c: 3 });
});
