/**
 * `apply.ts`: `patchToUniver` and `applyRemoteOps`, one `describe` each (LLD Part 3 §12.4; §0.5 S-54).
 * Every row of the §12.4 table is checked twice: the call it makes (`syncExecuteCommand(id, params,
 * { fromCollab: true })`), and, on a headless Univer, what the grid holds afterwards.
 */
import { describe, expect, it } from 'vitest';
import { BooleanNumber, CellValueType } from '@univerjs/core';
import { SheetOtType } from '@open-docex/shared/sheet';
import type { SheetOp, Workbook } from '@open-docex/shared/sheet';
import { applyRemoteOps, patchToUniver, type ExecuteFn } from '../../../src/sheet/apply.js';
import { StyleBook } from '../../../src/sheet/capture.js';
import { CLIENT_ID, fixtureModel, harness, headless, plain } from './helpers.js';

interface Call {
  id: string;
  params: Record<string, unknown>;
  options: { fromCollab?: boolean; onlyLocal?: boolean };
}

/** `applyRemoteOps` on a headless Univer, with a recording `execute` that does not touch it. */
function record(ops: SheetOp[]): { calls: Call[]; result: ReturnType<typeof applyRemoteOps>; styles: StyleBook } {
  const model = fixtureModel();
  const h = headless(model);
  const calls: Call[] = [];
  const execute: ExecuteFn = (id, params, options) => {
    calls.push({ id, params: params as Record<string, unknown>, options });
    return true;
  };
  const styles = new StyleBook(CLIENT_ID);
  styles.rebuild(model.styles);
  const shadow: Workbook = SheetOtType.apply(model, ops).snapshot;
  const result = applyRemoteOps(ops, { unitId: 'wb-s1', shadow, univer: h.reader, styles, execute });
  h.dispose();
  return { calls, result, styles };
}

const FROM_COLLAB = { fromCollab: true };

describe('patchToUniver (§12.4 setCells: explicit nulls, S1)', () => {
  it('writes only the fields the patch names, typed, with `p` and `si` cleared with them', () => {
    expect(patchToUniver({ r: 0, c: 0, v: 5 }, {})).toEqual({ v: 5, t: CellValueType.NUMBER, p: null });
    expect(patchToUniver({ r: 0, c: 0, f: 'A1+B1' }, {})).toEqual({ f: '=A1+B1', si: null });
    expect(patchToUniver({ r: 0, c: 0, s: 'st1' }, { st1: { font: { bold: true } } })).toEqual({ s: { bl: BooleanNumber.TRUE } });
  });
  it('clears a field with an explicit null', () => {
    expect(patchToUniver({ r: 0, c: 0, v: null, f: null, s: null }, {})).toEqual({ v: null, p: null, f: null, si: null, s: null });
  });
  it('types a string a number could be read from as text, and an error as its code in text', () => {
    expect(patchToUniver({ r: 0, c: 0, v: '00123' }, {}).t).toBe(CellValueType.STRING);
    expect(patchToUniver({ r: 0, c: 0, v: { e: '#REF!' } }, {})).toMatchObject({ v: '#REF!', t: CellValueType.STRING });
    expect(patchToUniver({ r: 0, c: 0, v: false }, {})).toMatchObject({ v: false, t: CellValueType.BOOLEAN });
  });
  it('an unknown style id clears the style (the model never has one, apply drops such a patch)', () => {
    expect(patchToUniver({ r: 0, c: 0, s: 'gone' }, {})).toEqual({ s: null });
  });
  it('an empty patch writes nothing', () => {
    expect(patchToUniver({ r: 0, c: 0 }, {})).toEqual({});
  });
});

describe('applyRemoteOps: the mutation of every §12.4 row', () => {
  it('setCells → set-range-values with isOverrideStyle, the cells keyed by row and column, fromCollab', () => {
    const { calls } = record([{ type: 'setCells', sheetId: 'sh1', cells: [{ r: 7, c: 1, v: 'x', f: null, s: 'st1' }, { r: 7, c: 2, v: null }] }]);
    expect(calls[0]).toEqual({
      id: 'sheet.mutation.set-range-values',
      params: {
        unitId: 'wb-s1',
        subUnitId: 'sh1',
        isOverrideStyle: true,
        cellValue: {
          7: {
            1: { v: 'x', t: CellValueType.STRING, p: null, f: null, si: null, s: { bl: BooleanNumber.TRUE, bg: { rgb: '#ffff00' } } },
            2: { v: null, p: null },
          },
        },
      },
      options: { fromCollab: true, onlyLocal: true },
    });
  });
  it('defineStyle → no mutation (styles are inlined by setCells), the style index learns of it', () => {
    const { calls, styles } = record([{ type: 'defineStyle', styleId: 'new1', style: { font: { italic: true } } }]);
    expect(calls).toEqual([]);
    expect(styles.lookup({ font: { italic: true } })).toBe('new1');
  });
  it('insertRows and deleteRows → insert-row and remove-rows over the whole width of the sheet', () => {
    const { calls } = record([
      { type: 'insertRows', sheetId: 'sh1', sheetName: 'Sheet1', at: 3, count: 2 },
      { type: 'deleteRows', sheetId: 'sh1', sheetName: 'Sheet1', at: 0, count: 1 },
    ]);
    expect(calls.slice(0, 2)).toEqual([
      { id: 'sheet.mutation.insert-row', params: { unitId: 'wb-s1', subUnitId: 'sh1', range: { startRow: 3, endRow: 4, startColumn: 0, endColumn: 11 } }, options: FROM_COLLAB },
      { id: 'sheet.mutation.remove-rows', params: { unitId: 'wb-s1', subUnitId: 'sh1', range: { startRow: 0, endRow: 0, startColumn: 0, endColumn: 11 } }, options: FROM_COLLAB },
    ]);
  });
  it('insertCols and deleteCols → insert-col and remove-col over the whole height of the sheet', () => {
    const { calls } = record([
      { type: 'insertCols', sheetId: 'sh2', sheetName: 'Sheet2', at: 1, count: 1 },
      { type: 'deleteCols', sheetId: 'sh2', sheetName: 'Sheet2', at: 0, count: 2 },
    ]);
    expect(calls.slice(0, 2)).toEqual([
      { id: 'sheet.mutation.insert-col', params: { unitId: 'wb-s1', subUnitId: 'sh2', range: { startRow: 0, endRow: 19, startColumn: 1, endColumn: 1 } }, options: FROM_COLLAB },
      { id: 'sheet.mutation.remove-col', params: { unitId: 'wb-s1', subUnitId: 'sh2', range: { startRow: 0, endRow: 19, startColumn: 0, endColumn: 1 } }, options: FROM_COLLAB },
    ]);
  });
  it('mergeCells and unmergeCells → add-worksheet-merge and remove-worksheet-merge with the ranges', () => {
    const { calls } = record([
      { type: 'mergeCells', sheetId: 'sh1', range: { r0: 8, c0: 0, r1: 9, c1: 1 } },
      { type: 'unmergeCells', sheetId: 'sh1', ranges: [{ r0: 0, c0: 4, r1: 1, c1: 5 }] },
    ]);
    expect(calls[0]).toEqual({
      id: 'sheet.mutation.add-worksheet-merge',
      params: { unitId: 'wb-s1', subUnitId: 'sh1', ranges: [{ startRow: 8, endRow: 9, startColumn: 0, endColumn: 1 }] },
      options: FROM_COLLAB,
    });
    expect(calls[1]).toMatchObject({ id: 'sheet.mutation.remove-worksheet-merge', params: { ranges: [{ startRow: 0, endRow: 1, startColumn: 4, endColumn: 5 }] } });
  });
  it('setColWidth → set-worksheet-col-width in px (pt × 4/3), and null → the sheet’s default width', () => {
    const { calls } = record([
      { type: 'setColWidth', sheetId: 'sh1', col: 2, width: 96 },
      { type: 'setColWidth', sheetId: 'sh1', col: 3, width: null },
    ]);
    expect(calls[0]).toEqual({
      id: 'sheet.mutation.set-worksheet-col-width',
      params: { unitId: 'wb-s1', subUnitId: 'sh1', ranges: [{ startRow: 0, endRow: 29, startColumn: 2, endColumn: 2 }], colWidth: 128 },
      options: FROM_COLLAB,
    });
    expect(calls[1]?.params.colWidth).toBe(88);
  });
  it('setRowHeight → set-worksheet-row-height in px, then marks the row as not auto-fit (S1: set-row-height always does)', () => {
    const { calls } = record([{ type: 'setRowHeight', sheetId: 'sh1', row: 4, height: 31.5 }, { type: 'setRowHeight', sheetId: 'sh1', row: 5, height: null }]);
    const ranges = [{ startRow: 4, endRow: 4, startColumn: 0, endColumn: 11 }];
    expect(calls[0]).toEqual({ id: 'sheet.mutation.set-worksheet-row-height', params: { unitId: 'wb-s1', subUnitId: 'sh1', ranges, rowHeight: 42 }, options: FROM_COLLAB });
    expect(calls[1]).toEqual({
      id: 'sheet.mutation.set-worksheet-row-is-auto-height',
      params: { unitId: 'wb-s1', subUnitId: 'sh1', ranges, autoHeightInfo: BooleanNumber.FALSE },
      options: FROM_COLLAB,
    });
    expect(calls[2]?.params.rowHeight).toBe(24);
    expect(calls[3]?.params.autoHeightInfo).toBe(BooleanNumber.TRUE);
  });
  it('setFrozen → set-frozen with -1 for a split of 0, as Univer writes it (S1)', () => {
    const { calls } = record([{ type: 'setFrozen', sheetId: 'sh1', rows: 3, cols: 0 }, { type: 'setFrozen', sheetId: 'sh1', rows: 0, cols: 0 }]);
    expect(calls[0]).toEqual({
      id: 'sheet.mutation.set-frozen',
      params: { unitId: 'wb-s1', subUnitId: 'sh1', startRow: 3, startColumn: -1, ySplit: 3, xSplit: 0 },
      options: FROM_COLLAB,
    });
    expect(calls[1]?.params).toMatchObject({ startRow: -1, startColumn: -1, ySplit: 0, xSplit: 0 });
  });
  it('addSheet → insert-sheet with a complete sheet (mergeWorksheetSnapshotWithDefault: without freeze the mutation throws, S1 F4) at its index', () => {
    const { calls } = record([{ type: 'addSheet', sheet: { id: 'sh4', name: 'New', order: 'b5', rowCount: 50, colCount: 9 } }]);
    const call = calls[0];
    expect(call?.id).toBe('sheet.mutation.insert-sheet');
    expect(call?.options).toEqual(FROM_COLLAB);
    expect(call?.params.index).toBe(2);
    expect(call?.params.sheet).toMatchObject({ id: 'sh4', name: 'New', rowCount: 50, columnCount: 9, freeze: { xSplit: 0, ySplit: 0 } });
  });
  it('removeSheet → remove-sheet with the sheet’s current name, renameSheet → set-worksheet-name', () => {
    const { calls } = record([
      { type: 'renameSheet', sheetId: 'sh2', name: 'Data', prevName: 'Sheet2' },
      { type: 'removeSheet', sheetId: 'sh3', name: 'Sheet3' },
    ]);
    expect(calls[0]).toEqual({ id: 'sheet.mutation.set-worksheet-name', params: { unitId: 'wb-s1', subUnitId: 'sh2', name: 'Data', oldName: 'Sheet2' }, options: FROM_COLLAB });
    expect(calls[1]).toEqual({ id: 'sheet.mutation.remove-sheet', params: { unitId: 'wb-s1', subUnitId: 'sh3', subUnitName: 'Sheet3' }, options: FROM_COLLAB });
  });
  it('moveSheet → set-worksheet-order from the sheet’s index to its index in the model', () => {
    const { calls } = record([{ type: 'moveSheet', sheetId: 'sh3', order: 'I' }]);
    expect(calls[0]).toEqual({ id: 'sheet.mutation.set-worksheet-order', params: { unitId: 'wb-s1', subUnitId: 'sh3', fromOrder: 2, toOrder: 0 }, options: FROM_COLLAB });
  });
  it('writes nothing for a sheet Univer does not have', () => {
    const { calls } = record([{ type: 'insertRows', sheetId: 'nope', sheetName: 'x', at: 0, count: 1 }, { type: 'setColWidth', sheetId: 'nope', col: 0, width: 5 }]);
    expect(calls).toEqual([]);
  });
});

describe('applyRemoteOps: the result and the local auto-height (§0.5 S-54)', () => {
  it('reports a structural batch and the sheets touched, in order of first use', () => {
    const r = record([
      { type: 'setCells', sheetId: 'sh2', cells: [{ r: 0, c: 0, v: 1 }] },
      { type: 'insertRows', sheetId: 'sh1', sheetName: 'Sheet1', at: 0, count: 1 },
      { type: 'defineStyle', styleId: 'a', style: {} },
      { type: 'setCells', sheetId: 'sh2', cells: [{ r: 1, c: 0, v: 1 }] },
    ]);
    expect(r.result).toEqual({ structural: true, sheetIds: ['sh2', 'sh1'] });
    expect(record([{ type: 'setCells', sheetId: 'sh1', cells: [{ r: 0, c: 0, v: 1 }] }]).result.structural).toBe(false);
  });
  it('after a remote setCells it marks the touched rows dirty for a local auto-height: onlyLocal, so it is never sent', () => {
    const { calls } = record([{ type: 'setCells', sheetId: 'sh1', cells: [{ r: 9, c: 0, v: 'a long text' }, { r: 3, c: 1, v: 'b' }, { r: 9, c: 2, v: 'c' }] }]);
    const mark = calls.find((c) => c.id === 'sheet.operation.mark-dirty-row-auto-height');
    expect(mark?.options).toEqual({ onlyLocal: true });
    expect(mark?.params).toMatchObject({
      unitId: 'wb-s1',
      subUnitId: 'sh1',
      ranges: [
        { startRow: 3, endRow: 3, startColumn: 0, endColumn: 0 },
        { startRow: 9, endRow: 9, startColumn: 0, endColumn: 0 },
      ],
    });
    expect(typeof mark?.params.id).toBe('string');
  });
  it('does not mark rows for ops other than setCells', () => {
    const { calls } = record([{ type: 'insertRows', sheetId: 'sh1', sheetName: 'Sheet1', at: 0, count: 1 }]);
    expect(calls.some((c) => c.id === 'sheet.operation.mark-dirty-row-auto-height')).toBe(false);
  });
});

describe('applyRemoteOps on a headless Univer: what the grid holds afterwards', () => {
  it('keeps the cached value of a formula cell although sheets-formula clears it on a write of f (seen in the browser): fromCollab alone loses it, fromCollab with onlyLocal does not', () => {
    const lost = harness();
    lost.api.syncExecuteCommand('sheet.mutation.set-range-values', { unitId: 'wb-s1', subUnitId: 'sh1', cellValue: { 0: { 2: { f: '=A1+B1', si: null } } } }, { fromCollab: true });
    expect(plain(lost.workbook.getSheetBySheetId('sh1')?.getCellRaw(0, 2))).not.toHaveProperty('v');
    lost.dispose();
    const h = harness();
    h.remote([{ type: 'setCells', sheetId: 'sh1', cells: [{ r: 0, c: 2, v: 10, f: 'A1+B1' }] }]);
    expect(plain(h.workbook.getSheetBySheetId('sh1')?.getCellRaw(0, 2))).toEqual({ v: 10, t: CellValueType.NUMBER, f: '=A1+B1' });
    h.remote([{ type: 'insertRows', sheetId: 'sh1', sheetName: 'Sheet1', at: 0, count: 1 }]);
    expect(plain(h.workbook.getSheetBySheetId('sh1')?.getCellRaw(1, 2))).toEqual({ v: 10, t: CellValueType.NUMBER, f: '=A2+B2' });
    h.dispose();
  });
  const univerCell = (h: ReturnType<typeof harness>, sheet: string, r: number, c: number): unknown => plain(h.workbook.getSheetBySheetId(sheet)?.getCellRaw(r, c));

  it('setCells: a patch of v keeps f, a patch of f replaces it, null clears, a style patch keeps the value', () => {
    const h = harness();
    h.remote([{ type: 'setCells', sheetId: 'sh1', cells: [{ r: 0, c: 2, v: 10 }] }]);
    expect(univerCell(h, 'sh1', 0, 2)).toEqual({ v: 10, t: CellValueType.NUMBER, f: '=A1+B1' });
    h.remote([{ type: 'setCells', sheetId: 'sh1', cells: [{ r: 0, c: 2, f: null, v: 'now text' }] }]);
    expect(univerCell(h, 'sh1', 0, 2)).toEqual({ v: 'now text', t: CellValueType.STRING });
    h.remote([{ type: 'setCells', sheetId: 'sh1', cells: [{ r: 0, c: 0, s: 'st2' }] }]);
    expect(univerCell(h, 'sh1', 0, 0)).toMatchObject({ v: 1, t: CellValueType.NUMBER });
    expect(h.workbook.getStyles().getStyleByCell(h.workbook.getSheetBySheetId('sh1')?.getCellRaw(0, 0) ?? {})).toMatchObject({ ff: 'Arial', fs: 14 });
    h.remote([{ type: 'setCells', sheetId: 'sh1', cells: [{ r: 1, c: 1, v: null, f: null, s: null }] }]);
    expect(univerCell(h, 'sh1', 1, 1)).toBeUndefined();
    h.remote([{ type: 'setCells', sheetId: 'sh1', cells: [{ r: 0, c: 3, v: '00123' }, { r: 0, c: 4, v: true }, { r: 0, c: 5, v: { e: '#REF!' } }] }]);
    expect(univerCell(h, 'sh1', 0, 3)).toEqual({ v: '00123', t: CellValueType.STRING });
    expect(univerCell(h, 'sh1', 0, 4)).toEqual({ v: 1, t: CellValueType.BOOLEAN });
    expect(univerCell(h, 'sh1', 0, 5)).toEqual({ v: '#REF!', t: CellValueType.STRING });
    expect(h.local).toEqual([]);
    h.dispose();
  });
  it('structural ops move the cells, and the bridge writes the shifted formulas, the merge and the freeze Univer does not move (S1 F-derived)', () => {
    const h = harness();
    h.remote([
      { type: 'setFrozen', sheetId: 'sh1', rows: 2, cols: 0 },
      { type: 'insertRows', sheetId: 'sh1', sheetName: 'Sheet1', at: 0, count: 2 },
    ]);
    const ws = h.workbook.getSheetBySheetId('sh1');
    expect(ws?.getRowCount()).toBe(32);
    expect(plain(ws?.getCellRaw(6, 1))).toMatchObject({ v: 5, f: '=A7' });
    expect(plain(h.workbook.getSheetBySheetId('sh2')?.getCellRaw(0, 0))).toMatchObject({ v: 3, f: '=Sheet1!C3' });
    expect(plain(ws?.getMergeData())).toEqual([{ startRow: 2, endRow: 3, startColumn: 4, endColumn: 5 }]);
    expect(plain(ws?.getFreeze())).toMatchObject({ ySplit: 4 });
    expect(h.local).toEqual([]);
    // Deleting the row of C3 turns the reference to it in Sheet2 into #REF!, and the cached value stays (PO-29, CL-16).
    h.remote([{ type: 'deleteRows', sheetId: 'sh1', sheetName: 'Sheet1', at: 2, count: 1 }]);
    expect(plain(h.workbook.getSheetBySheetId('sh2')?.getCellRaw(0, 0))).toMatchObject({ v: 3, f: '=Sheet1!#REF!' });
    h.dispose();
  });
  it('columns, merges, widths (pt → px), heights, the freeze and the sheet list', () => {
    const h = harness();
    h.remote([
      { type: 'insertCols', sheetId: 'sh1', sheetName: 'Sheet1', at: 0, count: 1 },
      { type: 'mergeCells', sheetId: 'sh1', range: { r0: 8, c0: 0, r1: 9, c1: 1 } },
      { type: 'setColWidth', sheetId: 'sh1', col: 1, width: 96 },
      { type: 'setRowHeight', sheetId: 'sh1', row: 4, height: 30 },
      { type: 'setFrozen', sheetId: 'sh1', rows: 1, cols: 1 },
      { type: 'renameSheet', sheetId: 'sh2', name: 'Data', prevName: 'Sheet2' },
    ]);
    const ws = h.workbook.getSheetBySheetId('sh1');
    expect(ws?.getColumnCount()).toBe(13);
    expect(plain(ws?.getMergeData())).toContainEqual({ startRow: 8, endRow: 9, startColumn: 0, endColumn: 1 });
    expect(ws?.getColumnWidth(1)).toBe(128);
    expect(ws?.getRowHeight(4)).toBe(40);
    expect(plain(ws?.getFreeze())).toMatchObject({ xSplit: 1, ySplit: 1, startRow: 1, startColumn: 1 });
    expect(h.workbook.getSheetBySheetId('sh2')?.getName()).toBe('Data');
    h.remote([
      { type: 'setColWidth', sheetId: 'sh1', col: 1, width: null },
      { type: 'unmergeCells', sheetId: 'sh1', ranges: [{ r0: 8, c0: 0, r1: 9, c1: 1 }] },
      { type: 'setFrozen', sheetId: 'sh1', rows: 0, cols: 0 },
    ]);
    expect(h.workbook.getSheetBySheetId('sh1')?.getColumnWidth(1)).toBe(88);
    expect(plain(h.workbook.getSheetBySheetId('sh1')?.getMergeData())).not.toContainEqual({ startRow: 8, endRow: 9, startColumn: 0, endColumn: 1 });
    expect(plain(h.workbook.getSheetBySheetId('sh1')?.getFreeze())).toMatchObject({ xSplit: 0, ySplit: 0 });
    h.dispose();
  });
  it('adds, moves and removes sheets, and keeps Univer’s order the model’s', () => {
    const h = harness();
    const order = (): string[] => h.workbook.getSheets().map((s) => s.getSheetId());
    h.remote([{ type: 'addSheet', sheet: { id: 'sh4', name: 'Four', order: 'b5', rowCount: 10, colCount: 4 } }]);
    expect(order()).toEqual(['sh1', 'sh2', 'sh4', 'sh3']);
    expect(h.workbook.getSheetBySheetId('sh4')?.getRowCount()).toBe(10);
    h.remote([{ type: 'moveSheet', sheetId: 'sh3', order: 'I' }]);
    expect(order()).toEqual(['sh3', 'sh1', 'sh2', 'sh4']);
    h.remote([{ type: 'removeSheet', sheetId: 'sh1', name: 'Sheet1' }]);
    expect(order()).toEqual(['sh3', 'sh2', 'sh4']);
    h.remote([
      { type: 'moveSheet', sheetId: 'sh2', order: 'J' },
      { type: 'moveSheet', sheetId: 'sh4', order: 'I5' },
    ]);
    expect(order()).toEqual(h.shadow().sheets.map((s) => s.id));
    h.dispose();
  });
});
