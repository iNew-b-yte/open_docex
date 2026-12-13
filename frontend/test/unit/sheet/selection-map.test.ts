/**
 * `selectionMap.ts`: one `describe` per exported function (LLD Part 3 §12.5).
 */
import { describe, expect, it } from 'vitest';
import type { IRange } from '@univerjs/core';
import type { SheetOp } from '@open-docex/shared/sheet';
import { NO_SELECTION, editedCellDeleted, mapRangeThroughOp, mapSelection, type SheetSelection } from '../../../src/sheet/selectionMap.js';

const R = (startRow: number, endRow: number, startColumn = 0, endColumn = 0): IRange => ({ startRow, endRow, startColumn, endColumn });
const insRows = (at: number, count = 1, sheetId = 's1'): SheetOp => ({ type: 'insertRows', sheetId, sheetName: 'S', at, count });
const delRows = (at: number, count = 1, sheetId = 's1'): SheetOp => ({ type: 'deleteRows', sheetId, sheetName: 'S', at, count });
const insCols = (at: number, count = 1, sheetId = 's1'): SheetOp => ({ type: 'insertCols', sheetId, sheetName: 'S', at, count });
const delCols = (at: number, count = 1, sheetId = 's1'): SheetOp => ({ type: 'deleteCols', sheetId, sheetName: 'S', at, count });

describe('mapRangeThroughOp (§12.5 table)', () => {
  it('insertRows: rows at or after `at` shift down', () => {
    expect(mapRangeThroughOp(R(5, 6), 's1', insRows(2, 3))).toEqual(R(8, 9));
    expect(mapRangeThroughOp(R(5, 6), 's1', insRows(5, 3))).toEqual(R(8, 9));
  });
  it('insertRows: rows above `at` stay, and a range that spans `at` grows', () => {
    expect(mapRangeThroughOp(R(1, 2), 's1', insRows(5, 3))).toEqual(R(1, 2));
    expect(mapRangeThroughOp(R(4, 6), 's1', insRows(5, 3))).toEqual(R(4, 9));
  });
  it('deleteRows: rows below the block shift up, rows above stay', () => {
    expect(mapRangeThroughOp(R(8, 9), 's1', delRows(2, 3))).toEqual(R(5, 6));
    expect(mapRangeThroughOp(R(0, 1), 's1', delRows(2, 3))).toEqual(R(0, 1));
  });
  it('deleteRows: deleted rows leave the range', () => {
    expect(mapRangeThroughOp(R(1, 4), 's1', delRows(3, 5))).toEqual(R(1, 2));
    expect(mapRangeThroughOp(R(4, 9), 's1', delRows(2, 4))).toEqual(R(2, 5));
    expect(mapRangeThroughOp(R(1, 8), 's1', delRows(3, 2))).toEqual(R(1, 6));
  });
  it('deleteRows: a range wholly inside the block collapses to the row where the block was', () => {
    expect(mapRangeThroughOp(R(3, 4), 's1', delRows(2, 5))).toEqual(R(2, 2));
  });
  it('columns follow the same rules', () => {
    expect(mapRangeThroughOp(R(0, 0, 5, 6), 's1', insCols(2, 2))).toEqual(R(0, 0, 7, 8));
    expect(mapRangeThroughOp(R(0, 0, 4, 6), 's1', insCols(5, 1))).toEqual(R(0, 0, 4, 7));
    expect(mapRangeThroughOp(R(0, 0, 8, 9), 's1', delCols(2, 3))).toEqual(R(0, 0, 5, 6));
    expect(mapRangeThroughOp(R(0, 0, 3, 4), 's1', delCols(2, 5))).toEqual(R(0, 0, 2, 2));
  });
  it('row ops do not move columns, and column ops do not move rows', () => {
    expect(mapRangeThroughOp(R(1, 2, 3, 4), 's1', insRows(0, 5))).toEqual(R(6, 7, 3, 4));
    expect(mapRangeThroughOp(R(1, 2, 3, 4), 's1', insCols(0, 5))).toEqual(R(1, 2, 8, 9));
  });
  it('an op on another sheet changes nothing', () => {
    const r = R(5, 6);
    expect(mapRangeThroughOp(r, 's1', insRows(0, 3, 's2'))).toBe(r);
    expect(mapRangeThroughOp(r, 's1', delCols(0, 3, 's2'))).toBe(r);
  });
  it('removeSheet of the sheet gives null (no range is restored), of another sheet nothing', () => {
    expect(mapRangeThroughOp(R(1, 1), 's1', { type: 'removeSheet', sheetId: 's1', name: 'S' })).toBeNull();
    const r = R(1, 1);
    expect(mapRangeThroughOp(r, 's1', { type: 'removeSheet', sheetId: 's2', name: 'S' })).toBe(r);
  });
  it('every other op leaves the range as it was, and other fields of the range are kept', () => {
    const r: IRange = { ...R(1, 1), rangeType: 1, unitId: 'u', sheetId: 's1' };
    expect(mapRangeThroughOp(r, 's1', { type: 'setCells', sheetId: 's1', cells: [] })).toBe(r);
    expect(mapRangeThroughOp(r, 's1', { type: 'renameSheet', sheetId: 's1', name: 'A', prevName: 'B' })).toBe(r);
    expect(mapRangeThroughOp(r, 's1', insRows(0, 1))).toEqual({ ...R(2, 2), rangeType: 1, unitId: 'u', sheetId: 's1' });
  });
});

describe('mapSelection (SheetSyncDeps.mapSelection, §0.5 S-56)', () => {
  const sel = (ranges: IRange[], rowCount = 20, colCount = 8): SheetSelection => ({
    sheetId: 's1',
    rowCount,
    colCount,
    selections: ranges.map((range) => ({
      range,
      primary: { startRow: range.startRow, endRow: range.startRow, startColumn: range.startColumn, endColumn: range.startColumn, actualRow: range.startRow, actualColumn: range.startColumn, isMerged: false, isMergedMainCell: false },
    })),
  });

  it('maps every range and its primary cell through the ops, in order', () => {
    const out = mapSelection(sel([R(5, 6, 1, 2)]), [insRows(0, 2), insCols(0, 1)]);
    expect(out.selections[0]?.range).toEqual(R(7, 8, 2, 3));
    expect(out.selections[0]?.primary).toMatchObject({ startRow: 7, actualRow: 7, startColumn: 2, actualColumn: 2 });
    expect(out.rowCount).toBe(22);
    expect(out.colCount).toBe(9);
  });
  it('returns the same selection when nothing applies', () => {
    const s = sel([R(1, 1)]);
    expect(mapSelection(s, [])).toBe(s);
    expect(mapSelection(s, [{ type: 'setCells', sheetId: 's1', cells: [{ r: 0, c: 0, v: 1 }] }]).selections[0]?.range).toEqual(R(1, 1));
  });
  it('clamps a range that collapsed past the end to min(at, rowCount − 1)', () => {
    const out = mapSelection(sel([R(8, 9)], 10), [delRows(8, 2)]);
    expect(out.rowCount).toBe(8);
    expect(out.selections[0]?.range).toEqual(R(7, 7));
    expect(out.selections[0]?.primary).toMatchObject({ startRow: 7, actualRow: 7 });
  });
  it('keeps a collapsed range at `at` when rows remain below', () => {
    expect(mapSelection(sel([R(3, 4)], 20), [delRows(2, 5)]).selections[0]?.range).toEqual(R(2, 2));
  });
  it('clamps columns the same way', () => {
    const out = mapSelection(sel([R(0, 0, 6, 7)], 20, 8), [delCols(6, 2)]);
    expect(out.colCount).toBe(6);
    expect(out.selections[0]?.range).toEqual(R(0, 0, 5, 5));
  });
  it('maps several ranges, and ignores ops on other sheets', () => {
    const out = mapSelection(sel([R(1, 1), R(10, 12)]), [insRows(5, 1), insRows(0, 9, 's2')]);
    expect(out.selections.map((s) => s.range)).toEqual([R(1, 1), R(11, 13)]);
    expect(out.rowCount).toBe(21);
  });
  it('removeSheet of the active sheet leaves nothing to restore', () => {
    const out = mapSelection(sel([R(1, 1)]), [{ type: 'removeSheet', sheetId: 's1', name: 'S' }]);
    expect(out.sheetId).toBeNull();
    expect(out.selections).toEqual([]);
  });
  it('an empty selection stays empty', () => {
    expect(mapSelection(NO_SELECTION, [insRows(0, 1)])).toBe(NO_SELECTION);
  });
  it('carries the selection style along', () => {
    const s: SheetSelection = { sheetId: 's1', rowCount: 5, colCount: 5, selections: [{ range: R(1, 1), primary: null, style: { stroke: 'red' } }] };
    expect(mapSelection(s, [insRows(0, 1)]).selections[0]).toEqual({ range: R(2, 2), primary: null, style: { stroke: 'red' } });
  });
});

describe('editedCellDeleted (§12.5 cell editor)', () => {
  const cell = { sheetId: 's1', row: 5, col: 3 };
  it('is true when a deleteRows contains the edited row, or a deleteCols the column', () => {
    expect(editedCellDeleted(cell, [delRows(4, 2)])).toBe(true);
    expect(editedCellDeleted(cell, [delCols(3, 1)])).toBe(true);
  });
  it('is false when the delete is above, below or on another sheet', () => {
    expect(editedCellDeleted(cell, [delRows(0, 2), delRows(6, 2), delCols(0, 1), delRows(5, 1, 's2')])).toBe(false);
  });
  it('follows the cell through earlier ops: an insert above moves it out of a later delete', () => {
    expect(editedCellDeleted(cell, [insRows(0, 3), delRows(5, 1)])).toBe(false);
    expect(editedCellDeleted(cell, [insRows(0, 3), delRows(8, 1)])).toBe(true);
    expect(editedCellDeleted(cell, [delRows(0, 2), delRows(3, 1)])).toBe(true);
    expect(editedCellDeleted(cell, [insCols(0, 2), delCols(5, 1)])).toBe(true);
  });
  it('is true when its sheet is removed, false for another sheet', () => {
    expect(editedCellDeleted(cell, [{ type: 'removeSheet', sheetId: 's1', name: 'S' }])).toBe(true);
    expect(editedCellDeleted(cell, [{ type: 'removeSheet', sheetId: 's2', name: 'S' }])).toBe(false);
  });
  it('ignores ops that cannot delete a cell', () => {
    expect(editedCellDeleted(cell, [{ type: 'setCells', sheetId: 's1', cells: [] }, { type: 'defineStyle', styleId: 'a', style: {} }])).toBe(false);
    expect(editedCellDeleted(cell, [{ type: 'addSheet', sheet: { id: 's9', name: 'N', order: 'z', rowCount: 1, colCount: 1 } }])).toBe(false);
  });
});
