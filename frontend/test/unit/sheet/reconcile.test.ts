/**
 * `reconcile.ts`: `reconcileDerived` and `reconcileSheets`, one `describe` each (LLD Part 3 §12.4).
 * A headless Univer is put out of step with the model, and the reconcile must bring it back.
 */
import { describe, expect, it } from 'vitest';
import { CellValueType } from '@univerjs/core';
import { SheetOtType } from '@open-docex/shared/sheet';
import type { SheetOp, Workbook } from '@open-docex/shared/sheet';
import { VALUE_WRITE_OPTIONS, type ExecuteFn } from '../../../src/sheet/apply.js';
import { reconcileDerived, reconcileSheets, type ReconcileEnv } from '../../../src/sheet/reconcile.js';
import { fixtureModel, headless, plain, type Headless } from './helpers.js';

interface Spy {
  env: ReconcileEnv;
  ids(): string[];
}

/** An env that runs on the headless Univer and remembers the ids it executed; every call must be `fromCollab`. */
function envFor(h: Headless, shadow: Workbook): Spy {
  const calls: string[] = [];
  const execute: ExecuteFn = (id, params, options) => {
    // Remote and derived value writes are also onlyLocal, so that sheets-formula keeps the cached value (apply.ts).
    expect(options, id).toEqual(id === 'sheet.mutation.set-range-values' ? VALUE_WRITE_OPTIONS : { fromCollab: true });
    calls.push(id);
    return h.api.syncExecuteCommand(id, params, options);
  };
  return { env: { unitId: 'wb-s1', shadow, univer: h.reader, execute }, ids: () => calls };
}

const applyModel = (ops: SheetOp[]): Workbook => SheetOtType.apply(fixtureModel(), ops).snapshot;
const raw = (h: Headless, sheet: string, r: number, c: number): unknown => plain(h.workbook.getSheetBySheetId(sheet)?.getCellRaw(r, c));

describe('reconcileDerived (§12.4)', () => {
  it('writes the shifted formulas of every sheet, the merges and the freeze, which Univer does not move on a remote structural mutation (S1)', () => {
    const model = applyModel([
      { type: 'setFrozen', sheetId: 'sh1', rows: 2, cols: 0 },
      { type: 'insertRows', sheetId: 'sh1', sheetName: 'Sheet1', at: 0, count: 2 },
    ]);
    const h = headless(fixtureModel());
    // What Univer does alone: the two mutations, with no formula shift and no freeze change.
    h.api.syncExecuteCommand('sheet.mutation.insert-row', { unitId: 'wb-s1', subUnitId: 'sh1', range: { startRow: 0, endRow: 1, startColumn: 0, endColumn: 11 } }, { fromCollab: true });
    expect(raw(h, 'sh1', 6, 1)).toMatchObject({ f: '=A5' });
    const spy = envFor(h, model);
    reconcileDerived(spy.env, ['sh1']);
    expect(raw(h, 'sh1', 6, 1)).toMatchObject({ v: 5, f: '=A7' });
    expect(raw(h, 'sh2', 0, 0)).toMatchObject({ v: 3, f: '=Sheet1!C3' });
    expect(plain(h.workbook.getSheetBySheetId('sh1')?.getFreeze())).toMatchObject({ ySplit: 4 }); // frozen rows 2 + the 2 inserted above them (Part 1 §9.4)
    h.dispose();
  });
  it('fixes a merge that Univer did not extend when rows were inserted inside it (S1)', () => {
    const model = applyModel([{ type: 'insertRows', sheetId: 'sh1', sheetName: 'Sheet1', at: 1, count: 2 }]);
    const h = headless(fixtureModel());
    h.api.syncExecuteCommand('sheet.mutation.insert-row', { unitId: 'wb-s1', subUnitId: 'sh1', range: { startRow: 1, endRow: 2, startColumn: 0, endColumn: 11 } }, { fromCollab: true });
    const spy = envFor(h, model);
    reconcileDerived(spy.env, ['sh1']);
    expect(plain(h.workbook.getSheetBySheetId('sh1')?.getMergeData())).toEqual(plain(model.sheets[0]?.merges.map((m) => ({ startRow: m.r0, endRow: m.r1, startColumn: m.c0, endColumn: m.c1 }))));
    h.dispose();
  });
  it('writes nothing when Univer already shows the model', () => {
    const h = headless(fixtureModel());
    const spy = envFor(h, fixtureModel());
    reconcileDerived(spy.env, ['sh1', 'sh2', 'sh3']);
    expect(spy.ids()).toEqual([]);
    h.dispose();
  });
  it('leaves the cached value alone: it only writes `f` (CL-16)', () => {
    const model = applyModel([{ type: 'insertRows', sheetId: 'sh1', sheetName: 'Sheet1', at: 0, count: 1 }]);
    const h = headless(fixtureModel());
    h.api.syncExecuteCommand('sheet.mutation.insert-row', { unitId: 'wb-s1', subUnitId: 'sh1', range: { startRow: 0, endRow: 0, startColumn: 0, endColumn: 11 } }, { fromCollab: true });
    reconcileDerived(envFor(h, model).env, []);
    expect(raw(h, 'sh1', 1, 1)).toEqual({ v: 2, t: CellValueType.NUMBER });
    expect(raw(h, 'sh1', 1, 2)).toEqual({ v: 3, t: CellValueType.NUMBER, f: '=A2+B2' });
    h.dispose();
  });
  it('restores the cached value that sheets-formula cleared when it rewrote a formula after a local insert or delete (seen in the browser, CL-16)', () => {
    const h = headless(fixtureModel());
    // A write of `f` with options that do not skip sheets-formula: the plugin clears `v` and `t`.
    h.api.syncExecuteCommand('sheet.mutation.set-range-values', { unitId: 'wb-s1', subUnitId: 'sh1', cellValue: { 0: { 2: { f: '=A1+B1', si: null } } } }, { fromCollab: true });
    expect(raw(h, 'sh1', 0, 2)).not.toHaveProperty('v');
    const spy = envFor(h, fixtureModel());
    reconcileDerived(spy.env, []);
    expect(raw(h, 'sh1', 0, 2)).toEqual({ v: 3, t: CellValueType.NUMBER, f: '=A1+B1' });
    expect(spy.ids()).toEqual(['sheet.mutation.set-range-values']);
    h.dispose();
  });
  it('skips a sheet Univer does not have, and ids the model does not have', () => {
    const h = headless(fixtureModel());
    const model = applyModel([{ type: 'removeSheet', sheetId: 'sh3', name: 'Sheet3' }]);
    expect(() => reconcileDerived(envFor(h, model).env, ['sh3', 'nope'])).not.toThrow();
    h.dispose();
  });
});

describe('reconcileSheets (§12.4 slow repair)', () => {
  it('rewrites the cells that differ and clears the ones the model does not have, leaving the others alone', () => {
    const h = headless(fixtureModel());
    h.api.syncExecuteCommand('sheet.mutation.set-range-values', { unitId: 'wb-s1', subUnitId: 'sh1', cellValue: { 0: { 0: { v: 'changed', t: 1 } }, 20: { 3: { v: 'stray', t: 1 } } } }, { fromCollab: true });
    const spy = envFor(h, fixtureModel());
    reconcileSheets(spy.env, ['sh1']);
    expect(raw(h, 'sh1', 0, 0)).toEqual({ v: 1, t: CellValueType.NUMBER });
    expect(raw(h, 'sh1', 20, 3)).toBeUndefined();
    expect(raw(h, 'sh1', 0, 2)).toEqual({ v: 3, t: CellValueType.NUMBER, f: '=A1+B1' });
    expect(spy.ids().filter((id) => id === 'sheet.mutation.set-range-values')).toHaveLength(1);
    h.dispose();
  });
  it('restores a style, a formula and a value in one cell', () => {
    const h = headless(fixtureModel());
    h.api.syncExecuteCommand('sheet.mutation.set-range-values', { unitId: 'wb-s1', subUnitId: 'sh1', cellValue: { 1: { 1: { s: null, f: '=A1', v: 7, t: 2 } } } }, { fromCollab: true });
    reconcileSheets(envFor(h, fixtureModel()).env, ['sh1']);
    expect(raw(h, 'sh1', 1, 1)).toMatchObject({ v: 'styled', t: CellValueType.STRING });
    expect((raw(h, 'sh1', 1, 1) as { f?: string }).f).toBeUndefined();
    expect(h.workbook.getStyles().getStyleByCell(h.workbook.getSheetBySheetId('sh1')?.getCellRaw(1, 1) ?? {})).toMatchObject({ bl: 1, bg: { rgb: '#ffff00' } });
    h.dispose();
  });
  it('restores merges, sizes (pt → px), the freeze, the name and the counts', () => {
    const h = headless(fixtureModel());
    const u = { unitId: 'wb-s1', subUnitId: 'sh1' };
    h.api.syncExecuteCommand('sheet.mutation.remove-worksheet-merge', { ...u, ranges: [{ startRow: 0, endRow: 1, startColumn: 4, endColumn: 5 }] }, { fromCollab: true });
    h.api.syncExecuteCommand('sheet.mutation.add-worksheet-merge', { ...u, ranges: [{ startRow: 8, endRow: 9, startColumn: 0, endColumn: 1 }] }, { fromCollab: true });
    h.api.syncExecuteCommand('sheet.mutation.set-worksheet-col-width', { ...u, ranges: [{ startRow: 0, endRow: 29, startColumn: 6, endColumn: 6 }], colWidth: 50 }, { fromCollab: true });
    h.api.syncExecuteCommand('sheet.mutation.set-worksheet-col-width', { ...u, ranges: [{ startRow: 0, endRow: 29, startColumn: 1, endColumn: 1 }], colWidth: 50 }, { fromCollab: true });
    h.api.syncExecuteCommand('sheet.mutation.set-worksheet-row-height', { ...u, ranges: [{ startRow: 3, endRow: 3, startColumn: 0, endColumn: 11 }], rowHeight: 60 }, { fromCollab: true });
    h.api.syncExecuteCommand('sheet.mutation.set-frozen', { ...u, startRow: 3, startColumn: -1, ySplit: 3, xSplit: 0 }, { fromCollab: true });
    h.api.syncExecuteCommand('sheet.mutation.set-worksheet-name', { ...u, name: 'Other', oldName: 'Sheet1' }, { fromCollab: true });
    h.api.syncExecuteCommand('sheet.mutation.set-worksheet-row-count', { ...u, rowCount: 40 }, { fromCollab: true });
    h.api.syncExecuteCommand('sheet.mutation.set-worksheet-column-count', { ...u, columnCount: 3 }, { fromCollab: true });
    reconcileSheets(envFor(h, fixtureModel()).env, ['sh1']);
    const ws = h.workbook.getSheetBySheetId('sh1');
    expect(plain(ws?.getMergeData())).toEqual([{ startRow: 0, endRow: 1, startColumn: 4, endColumn: 5 }]);
    expect(ws?.getColumnWidth(6)).toBe(140);
    expect(ws?.getColumnWidth(1)).toBe(ws?.getConfig().defaultColumnWidth);
    expect(ws?.getRowHeight(3)).toBe(ws?.getConfig().defaultRowHeight);
    expect(plain(ws?.getFreeze())).toMatchObject({ xSplit: 0, ySplit: 0 });
    expect(ws?.getName()).toBe('Sheet1');
    expect(ws?.getRowCount()).toBe(30);
    expect(ws?.getColumnCount()).toBe(12);
    h.dispose();
  });
  it('removes a sheet the model lacks, and adds one Univer lacks with its content', () => {
    const h = headless(fixtureModel());
    h.api.syncExecuteCommand('sheet.mutation.remove-sheet', { unitId: 'wb-s1', subUnitId: 'sh2', subUnitName: 'Sheet2' }, { fromCollab: true });
    const model = applyModel([{ type: 'removeSheet', sheetId: 'sh3', name: 'Sheet3' }]);
    reconcileSheets(envFor(h, model).env, ['sh2', 'sh3']);
    expect(h.workbook.getSheets().map((s) => s.getSheetId())).toEqual(['sh1', 'sh2']);
    expect(raw(h, 'sh2', 0, 0)).toEqual({ v: 3, t: CellValueType.NUMBER, f: '=Sheet1!C1' });
    h.dispose();
  });
  it('writes nothing when Univer already shows the model', () => {
    const h = headless(fixtureModel());
    const spy = envFor(h, fixtureModel());
    reconcileSheets(spy.env, ['sh1', 'sh2', 'sh3']);
    expect(spy.ids()).toEqual([]);
    h.dispose();
  });
  it('leaves sheets that are not named alone, and ignores an unknown id', () => {
    const h = headless(fixtureModel());
    h.api.syncExecuteCommand('sheet.mutation.set-range-values', { unitId: 'wb-s1', subUnitId: 'sh2', cellValue: { 0: { 0: { v: 'x', t: 1 } } } }, { fromCollab: true });
    reconcileSheets(envFor(h, fixtureModel()).env, ['sh1', 'unknown']);
    expect(raw(h, 'sh2', 0, 0)).toMatchObject({ v: 'x' });
    h.dispose();
  });
});
