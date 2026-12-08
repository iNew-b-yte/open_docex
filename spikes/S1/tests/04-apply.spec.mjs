// LLD P3 §12.4 SheetOp -> Univer (remote, fromCollab): each row of the table is applied with
// syncExecuteCommand(id, params, { fromCollab: true }) using the LLD's param shapes. Follow-up mutations that run
// during and after the call are recorded with their options.
import { expect, test } from '@playwright/test';
import { openUniver, probeResults, record } from './helpers.mjs';

const result = probeResults('04-apply', { univer: '1.5.2' });

const sheet = (page, id = 'sh1') => page.evaluate((id) => window.S1.sheetState(id), id);
const remote = (page, id, params) =>
  page.evaluate(
    ([id, params]) => window.S1.state.api.syncExecuteCommand(id, params, { fromCollab: true }),
    [id, params],
  );
const U = { unitId: 'wb-s1', subUnitId: 'sh1' };

const followUps = (events, ownId) =>
  events
    .filter((e) => e.phase === 'before' && !(e.id === ownId && e.depth === 0) && e.type !== 'OPERATION')
    .map((e) => ({ id: e.id, type: e.type, options: e.options, depth: e.depth }));
const operations = (events) => [...new Set(events.filter((e) => e.type === 'OPERATION').map((e) => e.id))];

for (const variant of ['lld', 'formula-ui']) {
  test(`${variant}: setCells with explicit nulls clears stale f, s, p, si; a null cell deletes the cell`, async ({ page }) => {
    const workbook = {
      id: 'wb-s1',
      name: 'nulls',
      appVersion: '1.5.2',
      locale: 'enUS',
      styles: { st1: { it: 1, bg: { rgb: '#00ff00' } } },
      sheetOrder: ['sh1'],
      sheets: {
        sh1: {
          id: 'sh1',
          name: 'Sheet1',
          rowCount: 10,
          columnCount: 6,
          cellData: {
            0: {
              0: { v: 1, t: 2, f: '=B1', s: 'st1', si: 'abc', p: { id: 'd', documentStyle: {}, body: { dataStream: 'ab\r\n', textRuns: [], paragraphs: [{ startIndex: 2 }] } } },
              1: { v: 2, t: 2, f: '=A1', s: 'st1' },
              2: { v: 3, t: 2, s: 'st1' },
              3: { v: 4, t: 2, s: 'st1' },
            },
          },
        },
      },
    };
    await openUniver(page, { variant, workbook });
    const before = await sheet(page);
    // LLD §12.4 row `setCells`: explicit nulls, isOverrideStyle: true.
    await remote(page, 'sheet.mutation.set-range-values', {
      ...U,
      isOverrideStyle: true,
      cellValue: { 0: { 0: { v: 'x', f: null, s: null, p: null, si: null } } },
    });
    // The same patch without the nulls (what a naive mapping would send).
    await remote(page, 'sheet.mutation.set-range-values', { ...U, isOverrideStyle: true, cellValue: { 0: { 1: { v: 'y' } } } });
    // A new style object with isOverrideStyle true: replaces the style, does not merge.
    await remote(page, 'sheet.mutation.set-range-values', {
      ...U,
      isOverrideStyle: true,
      cellValue: { 0: { 2: { v: 3, s: { bl: 1 } } } },
    });
    // Same without isOverrideStyle: merges the style.
    await remote(page, 'sheet.mutation.set-range-values', {
      ...U,
      cellValue: { 0: { 3: { v: 4, s: { bl: 1 } } } },
    });
    // A null cell.
    await remote(page, 'sheet.mutation.set-range-values', { ...U, cellValue: { 0: { 4: null } } });
    const after = await page.evaluate(() => {
      const S = window.S1;
      const wb = S.state.api.getActiveWorkbook().getWorkbook();
      const ws = wb.getSheetBySheetId('sh1');
      const j = (v) => JSON.parse(JSON.stringify(v ?? null));
      const out = {};
      for (const c of [0, 1, 2, 3, 4]) {
        const raw = ws.getCellRaw(0, c);
        out[`A${c}`] = { raw: j(raw), style: raw ? j(wb.getStyles().getStyleByCell(raw)) : null };
      }
      return out;
    });
    result.checks[`${variant}_explicitNulls`] = { before: before.cellData[0], after };
    expect(after.A0.raw).toEqual({ v: 'x', t: 1 }); // f, s, p, si all gone; Univer infers t from the JS type of v
    if (variant === 'lld') expect(after.A1.raw.f).toBe('=A1'); // without explicit nulls, f is kept (formula-ui: see the recorded result)
    expect(after.A4.raw).toBeNull();
  });
}

test('lld: row and column mutations from §12.4 (shift, merges, heights, freeze)', async ({ page }) => {
  await openUniver(page, { variant: 'lld' });
  // Row 2 gets a height first so the shift of rowData is visible. Freeze 2 rows.
  await remote(page, 'sheet.mutation.set-worksheet-row-height', { ...U, ranges: [{ startRow: 1, endRow: 1, startColumn: 0, endColumn: 11 }], rowHeight: 50 });
  await remote(page, 'sheet.mutation.set-frozen', { ...U, startRow: 2, startColumn: -1, ySplit: 2, xSplit: 0 });
  const before = await sheet(page);
  const insert = await record(page, () =>
    remote(page, 'sheet.mutation.insert-row', { ...U, range: { startRow: 1, endRow: 2, startColumn: 0, endColumn: 11 } }),
  );
  const afterInsert = await sheet(page);
  const del = await record(page, () =>
    remote(page, 'sheet.mutation.remove-rows', { ...U, range: { startRow: 1, endRow: 2, startColumn: 0, endColumn: 11 } }),
  );
  const afterDelete = await sheet(page);
  const insCol = await record(page, () =>
    remote(page, 'sheet.mutation.insert-col', { ...U, range: { startRow: 0, endRow: 29, startColumn: 1, endColumn: 1 } }),
  );
  const afterInsCol = await sheet(page);
  const delCol = await record(page, () =>
    remote(page, 'sheet.mutation.remove-col', { ...U, range: { startRow: 0, endRow: 29, startColumn: 1, endColumn: 1 } }),
  );
  const afterDelCol = await sheet(page);
  const pick = (s) => ({ rowCount: s.rowCount, columnCount: s.columnCount, cellRows: Object.keys(s.cellData ?? {}), mergeData: s.mergeData, rowData: s.rowData, columnData: s.columnData, freeze: s.freeze, cellA1Row1: s.cellData?.[1]?.[0] ?? null, cellA1Row3: s.cellData?.[3]?.[0] ?? null, b5f: s.cellData?.[4]?.[1]?.f ?? s.cellData?.[6]?.[1]?.f ?? null });
  result.checks.rowColMutations = {
    before: pick(before),
    insertRows: { result: insert.result, state: pick(afterInsert), followUps: followUps(insert.events, 'sheet.mutation.insert-row'), operations: operations(insert.events) },
    deleteRows: { result: del.result, state: pick(afterDelete), followUps: followUps(del.events, 'sheet.mutation.remove-rows'), operations: operations(del.events) },
    insertCols: { result: insCol.result, state: pick(afterInsCol), followUps: followUps(insCol.events, 'sheet.mutation.insert-col'), operations: operations(insCol.events) },
    deleteCols: { result: delCol.result, state: pick(afterDelCol), followUps: followUps(delCol.events, 'sheet.mutation.remove-col'), operations: operations(delCol.events) },
  };
  expect(insert.result).toBe(true);
  expect(afterInsert.rowCount).toBe(32);
  expect(afterDelete.rowCount).toBe(30);
  expect(afterInsCol.columnCount).toBe(13);
  expect(afterDelCol.columnCount).toBe(12);
});

test('lld: merges, column width, row height, frozen, with the LLD param shapes', async ({ page }) => {
  await openUniver(page, { variant: 'lld' });
  const out = {};
  out.addMerge = await remote(page, 'sheet.mutation.add-worksheet-merge', { ...U, ranges: [{ startRow: 4, endRow: 5, startColumn: 0, endColumn: 1 }] });
  out.afterAddMerge = (await sheet(page)).mergeData;
  out.removeMerge = await remote(page, 'sheet.mutation.remove-worksheet-merge', { ...U, ranges: [{ startRow: 4, endRow: 5, startColumn: 0, endColumn: 1 }] });
  out.afterRemoveMerge = (await sheet(page)).mergeData;
  // The merge that exists from load (E1:F2) removed with the exact range.
  out.removeLoadedMerge = await remote(page, 'sheet.mutation.remove-worksheet-merge', { ...U, ranges: [{ startRow: 0, endRow: 1, startColumn: 4, endColumn: 5 }] });
  out.afterRemoveLoadedMerge = (await sheet(page)).mergeData;
  // Column width / row height. The ranges must span the sheet's other dimension.
  out.colWidth = await remote(page, 'sheet.mutation.set-worksheet-col-width', { ...U, ranges: [{ startRow: 0, endRow: 29, startColumn: 1, endColumn: 1 }], colWidth: 120 });
  out.colWidthShortRange = await remote(page, 'sheet.mutation.set-worksheet-col-width', { ...U, ranges: [{ startRow: 0, endRow: 0, startColumn: 2, endColumn: 2 }], colWidth: 130 });
  out.rowHeight = await remote(page, 'sheet.mutation.set-worksheet-row-height', { ...U, ranges: [{ startRow: 2, endRow: 2, startColumn: 0, endColumn: 11 }], rowHeight: 48 });
  out.rowHeightShortRange = await remote(page, 'sheet.mutation.set-worksheet-row-height', { ...U, ranges: [{ startRow: 3, endRow: 3, startColumn: 0, endColumn: 0 }], rowHeight: 40 });
  out.sizes = await page.evaluate(() => {
    const ws = window.S1.state.api.getActiveWorkbook().getWorkbook().getSheetBySheetId('sh1');
    return {
      colWidths: [0, 1, 2, 3, 6].map((c) => ws.getColumnWidth(c)),
      rowHeights: [0, 1, 2, 3, 4].map((r) => ws.getRowHeight(r)),
      defaults: { col: ws.getConfig().defaultColumnWidth, row: ws.getConfig().defaultRowHeight },
      snapshotColumnData: JSON.parse(JSON.stringify(ws.getSnapshot().columnData)),
      snapshotRowData: JSON.parse(JSON.stringify(ws.getSnapshot().rowData)),
    };
  });
  // Frozen: LLD shape for rows = 2, cols = 1, then rows = 0, cols = 0.
  out.freeze21 = await remote(page, 'sheet.mutation.set-frozen', { ...U, startRow: 2, startColumn: 1, ySplit: 2, xSplit: 1 });
  out.afterFreeze21 = (await sheet(page)).freeze;
  out.freezeRowsOnly = await remote(page, 'sheet.mutation.set-frozen', { ...U, startRow: 3, startColumn: 0, ySplit: 3, xSplit: 0 });
  out.afterFreezeRowsOnly = (await sheet(page)).freeze;
  out.freeze00 = await remote(page, 'sheet.mutation.set-frozen', { ...U, startRow: 0, startColumn: 0, ySplit: 0, xSplit: 0 });
  out.afterFreeze00 = (await sheet(page)).freeze;
  out.freezeCancelShape = await remote(page, 'sheet.mutation.set-frozen', { ...U, startRow: -1, startColumn: -1, ySplit: 0, xSplit: 0 });
  out.afterFreezeCancelShape = (await sheet(page)).freeze;
  result.checks.mergesSizesFreeze = out;
  expect(out.afterAddMerge.length).toBe(2);
  expect(out.sizes.colWidths[1]).toBe(120);
});

test('lld: sheet mutations from §12.4 (insert, rename, move, remove), minimal sheet data', async ({ page }) => {
  await openUniver(page, { variant: 'lld' });
  const out = {};
  const info = () =>
    page.evaluate(() => {
      const wb = window.S1.state.api.getActiveWorkbook();
      const w = wb.getWorkbook();
      return {
        order: JSON.parse(JSON.stringify(w.getConfig().sheetOrder)),
        names: wb.getSheets().map((s) => s.getSheetName()),
        active: wb.getActiveSheet().getSheetId(),
      };
    });
  out.before = await info();
  // addSheet with the minimal sheet the LLD's `emptyWorksheetData(...)` would hold.
  out.insertMinimalError = await page.evaluate(() => {
    try {
      window.S1.state.api.syncExecuteCommand(
        'sheet.mutation.insert-sheet',
        { unitId: 'wb-s1', index: 1, sheet: { id: 'shMin', name: 'Min', rowCount: 15, columnCount: 7 } },
        { fromCollab: true },
      );
      return null;
    } catch (e) {
      return String(e).slice(0, 200);
    }
  });
  out.sheetsAfterFailedMinimal = (await info()).names;
  // The fix: complete the sheet data with mergeWorksheetSnapshotWithDefault (exported by @univerjs/core).
  out.insertMinimal = await page.evaluate(() =>
    window.S1.state.api.syncExecuteCommand(
      'sheet.mutation.insert-sheet',
      { unitId: 'wb-s1', index: 1, sheet: window.S1.mergeWorksheetSnapshotWithDefault({ id: 'shNew', name: 'New', rowCount: 15, columnCount: 7 }) },
      { fromCollab: true },
    ),
  );
  out.afterInsert = await info();
  out.newSheetState = await page.evaluate(() => {
    const ws = window.S1.state.api.getActiveWorkbook().getWorkbook().getSheetBySheetId('shNew');
    const s = JSON.parse(JSON.stringify(ws.getSnapshot()));
    return { keys: Object.keys(s), rowCount: s.rowCount, columnCount: s.columnCount, hasCellData: s.cellData !== undefined };
  });
  // The new sheet must be usable: activate it, write a cell, read it.
  out.activate = await page.evaluate(() => {
    const wb = window.S1.state.api.getActiveWorkbook();
    wb.setActiveSheet(wb.getSheetBySheetId('shNew'));
    window.S1.state.api.syncExecuteCommand(
      'sheet.mutation.set-range-values',
      { unitId: 'wb-s1', subUnitId: 'shNew', cellValue: { 0: { 0: { v: 'hi', t: 1 } } } },
      { fromCollab: true },
    );
    return wb.getSheetBySheetId('shNew').getRange(0, 0).getValue();
  });
  out.rename = await remote(page, 'sheet.mutation.set-worksheet-name', { unitId: 'wb-s1', subUnitId: 'shNew', name: 'Renamed' });
  out.afterRename = await info();
  out.renameWithOldName = await remote(page, 'sheet.mutation.set-worksheet-name', { unitId: 'wb-s1', subUnitId: 'shNew', name: 'Renamed2', oldName: 'Renamed' });
  out.move = await remote(page, 'sheet.mutation.set-worksheet-order', { unitId: 'wb-s1', subUnitId: 'sh3', fromOrder: 3, toOrder: 0 });
  out.afterMove = await info();
  out.removeActive = await remote(page, 'sheet.mutation.remove-sheet', { unitId: 'wb-s1', subUnitId: 'shNew', subUnitName: 'Renamed2' });
  out.afterRemoveActive = await info();
  result.checks.sheetMutations = out;
  expect(out.insertMinimal).toBe(true);
  expect(out.activate).toBe('hi');
});

test('lld: follow-up mutations and operations around remote ops (applying-remote window)', async ({ page }) => {
  await openUniver(page, { variant: 'lld' });
  const table = {};
  const cases = [
    ['setCells-wrapped-text', 'sheet.mutation.set-range-values', { ...U, isOverrideStyle: true, cellValue: { 0: { 3: { v: 'a long text that needs several lines to be shown', s: { tb: 3 } } } } }],
    ['setCells-plain', 'sheet.mutation.set-range-values', { ...U, cellValue: { 6: { 0: { v: 'p', t: 1 } } } }],
    ['insertRows', 'sheet.mutation.insert-row', { ...U, range: { startRow: 2, endRow: 2, startColumn: 0, endColumn: 11 } }],
    ['deleteRows', 'sheet.mutation.remove-rows', { ...U, range: { startRow: 2, endRow: 2, startColumn: 0, endColumn: 11 } }],
    ['insertCols', 'sheet.mutation.insert-col', { ...U, range: { startRow: 0, endRow: 29, startColumn: 2, endColumn: 2 } }],
    ['deleteCols', 'sheet.mutation.remove-col', { ...U, range: { startRow: 0, endRow: 29, startColumn: 2, endColumn: 2 } }],
    ['colWidth', 'sheet.mutation.set-worksheet-col-width', { ...U, ranges: [{ startRow: 0, endRow: 29, startColumn: 1, endColumn: 1 }], colWidth: 100 }],
    ['rowHeight', 'sheet.mutation.set-worksheet-row-height', { ...U, ranges: [{ startRow: 2, endRow: 2, startColumn: 0, endColumn: 11 }], rowHeight: 60 }],
    ['merge', 'sheet.mutation.add-worksheet-merge', { ...U, ranges: [{ startRow: 10, endRow: 11, startColumn: 0, endColumn: 1 }] }],
    ['frozen', 'sheet.mutation.set-frozen', { ...U, startRow: 1, startColumn: -1, ySplit: 1, xSplit: 0 }],
    ['insertSheet', 'sheet.mutation.insert-sheet', { unitId: 'wb-s1', index: 3, sheet: 'MERGED' }],
    ['renameSheet', 'sheet.mutation.set-worksheet-name', { unitId: 'wb-s1', subUnitId: 'shX', name: 'X2' }],
    ['moveSheet', 'sheet.mutation.set-worksheet-order', { unitId: 'wb-s1', subUnitId: 'shX', fromOrder: 3, toOrder: 0 }],
    ['removeSheet', 'sheet.mutation.remove-sheet', { unitId: 'wb-s1', subUnitId: 'shX', subUnitName: 'X2' }],
  ];
  for (const [name, id, rawParams] of cases) {
    const params = rawParams.sheet === 'MERGED'
      ? { ...rawParams, sheet: await page.evaluate(() => window.S1.mergeWorksheetSnapshotWithDefault({ id: 'shX', name: 'X', rowCount: 10, columnCount: 5 })) }
      : rawParams;
    const sync = await record(page, () => remote(page, id, params));
    // `record` waits 400 ms after the call; events after the first microtask are the asynchronous follow-ups.
    const own = sync.events.findIndex((e) => e.phase === 'after' && e.id === id && e.depth === 0);
    table[name] = {
      mutation: id,
      result: sync.result,
      followUpsInsideCall: followUps(sync.events.slice(0, own + 1), id),
      eventsAfterCallReturned: sync.events.slice(own + 1).filter((e) => e.type !== 'OPERATION').map((e) => ({ id: e.id, type: e.type, options: e.options })),
      operations: operations(sync.events),
    };
  }
  result.checks.followUps = table;
  for (const v of Object.values(table)) expect(v.result).toBe(true);
});

test('formula-ui: follow-ups for remote insert-row; formulas are not shifted by a remote mutation', async ({ page }) => {
  await openUniver(page, { variant: 'formula-ui' });
  const before = await sheet(page);
  const ins = await record(page, () =>
    remote(page, 'sheet.mutation.insert-row', { ...U, range: { startRow: 0, endRow: 0, startColumn: 0, endColumn: 11 } }),
  );
  const after = await sheet(page);
  result.checks.formulaUiRemoteInsertRow = {
    followUps: followUps(ins.events, 'sheet.mutation.insert-row'),
    afterEvents: ins.events.filter((e) => e.type !== 'OPERATION' && e.phase === 'before').map((e) => ({ id: e.id, options: e.options })),
    c1Before: before.cellData[0][2],
    c1AfterShiftedRow: after.cellData[1]?.[2],
    b5Before: before.cellData[4][1],
    b5After: after.cellData[5]?.[1],
  };
  // A formula's f is NOT rewritten by a remote mutation, even with sheets-formula registered (it listens to commands).
  expect(after.cellData[5][1].f).toBe(before.cellData[4][1].f);
});
