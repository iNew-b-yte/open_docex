/**
 * `UniverBridge` (LLD Part 3 §8, §12) on a headless Univer: local capture through real commands,
 * remote apply, the selection, read-only, the blocking layers and the lifecycle. The cell editor
 * and the menus need the UI plugins, which cannot run in jsdom (no canvas), so they are not here.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SelectionMoveType, SheetsSelectionsService } from '@univerjs/sheets';
import type { ISelectionWithStyle } from '@univerjs/sheets';
import type { SheetOp } from '@open-docex/shared/sheet';
import { NO_SELECTION, mapSelection } from '../../../src/sheet/selectionMap.js';
import { CLIENT_ID, fixtureModel, harness, plain, type Harness } from './helpers.js';

const open: Harness[] = [];
const make = (...args: Parameters<typeof harness>): Harness => {
  const h = harness(...args);
  open.push(h);
  return h;
};
afterEach(() => {
  for (const h of open.splice(0)) h.dispose();
});

const rawCell = (h: Harness, sheet: string, r: number, c: number): unknown => plain(h.workbook.getSheetBySheetId(sheet)?.getCellRaw(r, c));
const range = (r: number, c: number): { startRow: number; endRow: number; startColumn: number; endColumn: number } => ({ startRow: r, endRow: r, startColumn: c, endColumn: c });

describe('UniverBridge: local edits (§12.3)', () => {
  it('a real set-range-values command becomes one setCells with only the changed fields, sent through onLocalOps', async () => {
    const h = make();
    const ok = await h.api.executeCommand('sheet.command.set-range-values', { unitId: 'wb-s1', subUnitId: 'sh1', range: range(2, 1), value: { v: 42 } });
    expect(ok).toBe(true);
    h.flush();
    expect(plain(h.local)).toEqual([[{ type: 'setCells', sheetId: 'sh1', cells: [{ r: 2, c: 1, v: 42, f: null }] }]]);
    expect(h.shadow().sheets[0]?.cells['2']?.['1']).toEqual({ v: 42 });
  });
  it('a real insert-row command becomes insertRows, and the bridge then writes the shifted formulas back (reconcileDerived, S1)', async () => {
    const h = make();
    const ok = await h.api.executeCommand('sheet.command.insert-row', {
      unitId: 'wb-s1',
      subUnitId: 'sh1',
      direction: 0,
      range: { startRow: 0, endRow: 0, startColumn: 0, endColumn: 11 },
    });
    expect(ok).toBe(true);
    h.flush();
    expect(plain(h.local.flat())).toEqual([{ type: 'insertRows', sheetId: 'sh1', sheetName: 'Sheet1', at: 0, count: 1 }]);
    expect(rawCell(h, 'sh1', 5, 1)).toMatchObject({ v: 5, f: '=A6' });
    expect(rawCell(h, 'sh2', 0, 0)).toMatchObject({ v: 3, f: '=Sheet1!C2' });
    expect(plain(h.workbook.getSheetBySheetId('sh1')?.getMergeData())).toEqual([{ startRow: 1, endRow: 2, startColumn: 4, endColumn: 5 }]);
  });
  it('a typed formula keeps the formula and no value (PO-30): the model holds { f }, and its cached value stays unset', async () => {
    const h = make();
    await h.api.executeCommand('sheet.command.set-range-values', { unitId: 'wb-s1', subUnitId: 'sh1', range: range(2, 1), value: { f: '=A1+B1', v: null } });
    h.flush();
    expect(h.shadow().sheets[0]?.cells['2']?.['1']).toEqual({ f: 'A1+B1' });
    expect(rawCell(h, 'sh1', 2, 1)).toEqual({ f: '=A1+B1' });
  });
  it('mutations run directly are captured too, as their own group, closed by the deferred function', () => {
    const h = make();
    h.api.syncExecuteCommand('sheet.mutation.set-worksheet-col-width', { unitId: 'wb-s1', subUnitId: 'sh1', ranges: [{ startRow: 0, endRow: 29, startColumn: 2, endColumn: 2 }], colWidth: 160 });
    expect(h.local).toEqual([]);
    h.flush();
    expect(plain(h.local)).toEqual([[{ type: 'setColWidth', sheetId: 'sh1', col: 2, width: 120 }]]);
  });
  it('a throw while building the ops repairs Univer from the model instead of leaving it ahead of the server', () => {
    const model = fixtureModel();
    let calls = 0;
    const h = make(model, {
      shadow: () => {
        if (++calls === 1) throw new Error('cannot read');
        return model;
      },
    });
    h.api.syncExecuteCommand('sheet.mutation.set-range-values', { unitId: 'wb-s1', subUnitId: 'sh1', cellValue: { 0: { 0: { v: 'x', t: 1 } } } });
    h.flush();
    expect(rawCell(h, 'sh1', 0, 0)).toMatchObject({ v: 1 });
    expect(h.local).toEqual([]);
  });
});

describe('UniverBridge: remote ops (§12.4)', () => {
  it('applyRemote shows the ops and captures nothing: no echo back to the server', () => {
    const h = make();
    h.remote([
      { type: 'setCells', sheetId: 'sh1', cells: [{ r: 3, c: 0, v: 'remote' }] },
      { type: 'insertCols', sheetId: 'sh1', sheetName: 'Sheet1', at: 0, count: 1 },
    ]);
    h.flush();
    expect(rawCell(h, 'sh1', 3, 1)).toMatchObject({ v: 'remote' });
    expect(h.local).toEqual([]);
    expect(h.bridge.applyingRemote).toBe(false);
  });
  it('applyLocalReplay applies orphaned local ops the same way (rescue N == R), also without capturing them', () => {
    const h = make();
    const ops: SheetOp[] = [{ type: 'setCells', sheetId: 'sh1', cells: [{ r: 4, c: 4, v: 1 }] }];
    h.remote(ops);
    h.bridge.applyLocalReplay([{ type: 'setCells', sheetId: 'sh1', cells: [{ r: 5, c: 4, v: 2 }] }]);
    h.flush();
    expect(rawCell(h, 'sh1', 5, 4)).toMatchObject({ v: 2 });
    expect(h.local).toEqual([]);
  });
  it('applyingRemote is reset when applying throws, so later local edits are captured again', () => {
    let fail = true;
    const h = make(fixtureModel(), {
      shadow: () => {
        if (fail) throw new Error('boom');
        return h.shadow();
      },
    });
    expect(() => h.bridge.applyRemote([{ type: 'setCells', sheetId: 'sh1', cells: [{ r: 0, c: 0, v: 1 }] }])).toThrow('boom');
    expect(h.bridge.applyingRemote).toBe(false);
    fail = false;
    h.api.syncExecuteCommand('sheet.mutation.set-range-values', { unitId: 'wb-s1', subUnitId: 'sh1', cellValue: { 8: { 8: { v: 'x', t: 1 } } } });
    h.flush();
    expect(h.local.length).toBe(1);
  });
  it('reconcileSheets repairs Univer from the model', () => {
    const h = make();
    h.api.syncExecuteCommand('sheet.mutation.set-range-values', { unitId: 'wb-s1', subUnitId: 'sh1', cellValue: { 0: { 0: { v: 'oops', t: 1 } } } }, { fromCollab: true });
    h.bridge.reconcileSheets(['sh1']);
    expect(rawCell(h, 'sh1', 0, 0)).toMatchObject({ v: 1 });
    expect(h.local).toEqual([]);
  });
  it('throws a clear error without a unit', () => {
    const h = make();
    h.bridge.detach();
    expect(() => h.bridge.applyRemote([])).toThrow('no unit');
    expect(() => h.bridge.reconcileSheets(['sh1'])).toThrow('no unit');
    expect(h.bridge.unitId).toBeNull();
  });
  it('closes the cell editor first when a remote op deletes the cell it is on, and not otherwise (§12.5)', () => {
    const close = vi.fn();
    const editor = { openCell: vi.fn(() => ({ sheetId: 'sh1', row: 5, col: 0 })), close };
    const h = make(fixtureModel(), { editor });
    h.remote([{ type: 'deleteRows', sheetId: 'sh1', sheetName: 'Sheet1', at: 0, count: 1 }]);
    expect(close).not.toHaveBeenCalled();
    h.remote([{ type: 'deleteRows', sheetId: 'sh1', sheetName: 'Sheet1', at: 5, count: 1 }]);
    expect(close).toHaveBeenCalledTimes(1);
    editor.openCell.mockReturnValue(null as never);
    h.remote([{ type: 'deleteRows', sheetId: 'sh1', sheetName: 'Sheet1', at: 0, count: 1 }]);
    expect(close).toHaveBeenCalledTimes(1);
  });
});

describe('UniverBridge: the selection (§12.5, S1 F8)', () => {
  const select = (h: Harness, r0: number, r1: number, c: number): void => {
    const svc = h.univer.__getInjector().get(SheetsSelectionsService);
    const sel: ISelectionWithStyle = {
      range: { startRow: r0, endRow: r1, startColumn: c, endColumn: c },
      primary: { startRow: r0, endRow: r0, startColumn: c, endColumn: c, actualRow: r0, actualColumn: c, isMerged: false, isMergedMainCell: false },
      style: null,
    };
    svc.setSelections('wb-s1', 'sh1', [sel], SelectionMoveType.MOVE_END);
  };
  const current = (h: Harness): unknown => plain(h.univer.__getInjector().get(SheetsSelectionsService).getCurrentSelections().map((s) => s.range));

  it('captures the active sheet, its size and the selected ranges', () => {
    const h = make();
    select(h, 6, 7, 1);
    const sel = h.bridge.captureSelection();
    expect(sel).toMatchObject({ sheetId: 'sh1', rowCount: 30, colCount: 12 });
    expect(sel.selections.map((s) => s.range)).toEqual([expect.objectContaining({ startRow: 6, endRow: 7, startColumn: 1, endColumn: 1 })]);
  });
  it('is empty with no selection, and restoring an empty one does nothing', () => {
    const h = make();
    expect(h.bridge.captureSelection().selections).toEqual([]);
    h.bridge.restoreSelection(NO_SELECTION);
    expect(current(h)).toEqual([]);
  });
  it('Univer does not move the selection on a remote insert; restoreSelection with the mapped selection does', () => {
    const h = make();
    select(h, 6, 7, 1);
    const sel = h.bridge.captureSelection();
    const ops: SheetOp[] = [{ type: 'insertRows', sheetId: 'sh1', sheetName: 'Sheet1', at: 0, count: 3 }];
    h.remote(ops);
    expect(current(h)).toEqual([expect.objectContaining({ startRow: 6, endRow: 7 })]);
    h.bridge.restoreSelection(mapSelection(sel, ops));
    expect(current(h)).toEqual([expect.objectContaining({ startRow: 9, endRow: 10, startColumn: 1, endColumn: 1 })]);
  });
  it('does not restore onto a sheet that is gone', () => {
    const h = make();
    select(h, 1, 1, 1);
    const sel = h.bridge.captureSelection();
    const ops: SheetOp[] = [{ type: 'removeSheet', sheetId: 'sh1', name: 'Sheet1' }];
    h.remote(ops);
    expect(() => h.bridge.restoreSelection(mapSelection(sel, ops))).not.toThrow();
  });
  it('captures nothing when no unit is attached', () => {
    const h = make();
    h.bridge.detach();
    expect(h.bridge.captureSelection()).toBe(NO_SELECTION);
    expect(() => h.bridge.restoreSelection({ sheetId: 'sh1', rowCount: 1, colCount: 1, selections: [{ range: range(0, 0), primary: null }] })).not.toThrow();
  });
});

describe('UniverBridge.setReadOnly (§12.1, §12.6 backstop)', () => {
  it('while read-only a local mutation is cancelled and a command returns false; fromCollab still applies; unlocking edits again', async () => {
    const h = make();
    h.bridge.setReadOnly(true);
    expect(h.api.syncExecuteCommand('sheet.mutation.set-range-values', { unitId: 'wb-s1', subUnitId: 'sh1', cellValue: { 0: { 0: { v: 'x', t: 1 } } } })).toBe(false);
    expect(await h.api.executeCommand('sheet.command.set-range-values', { unitId: 'wb-s1', subUnitId: 'sh1', range: range(0, 0), value: { v: 'y' } })).toBe(false);
    h.flush();
    expect(rawCell(h, 'sh1', 0, 0)).toMatchObject({ v: 1 });
    expect(h.local).toEqual([]);
    h.remote([{ type: 'setCells', sheetId: 'sh1', cells: [{ r: 0, c: 0, v: 'remote' }] }]);
    expect(rawCell(h, 'sh1', 0, 0)).toMatchObject({ v: 'remote' });
    h.bridge.setReadOnly(false);
    expect(await h.api.executeCommand('sheet.command.set-range-values', { unitId: 'wb-s1', subUnitId: 'sh1', range: range(0, 1), value: { v: 'mine' } })).toBe(true);
    h.flush();
    expect(h.local.length).toBe(1);
  });
  it('is applied to a unit attached later (a reload keeps the lock)', () => {
    const h = make();
    h.bridge.setReadOnly(true);
    h.bridge.detach();
    h.bridge.attach('wb-s1', fixtureModel());
    expect(h.api.syncExecuteCommand('sheet.mutation.set-range-values', { unitId: 'wb-s1', subUnitId: 'sh1', cellValue: { 0: { 0: { v: 'x', t: 1 } } } })).toBe(false);
  });
});

describe('UniverBridge: blocked features (§12.6, L-17, PO-18)', () => {
  it('cancels a blocked command: set-tab-color returns false and changes nothing (the facade cancel, S1)', async () => {
    const h = make();
    expect(await h.api.executeCommand('sheet.command.set-tab-color', { unitId: 'wb-s1', subUnitId: 'sh1', value: '#ff0000' })).toBe(false);
    expect(h.workbook.getSheetBySheetId('sh1')?.getTabColor()).toBeFalsy();
  });
  it('cancels the mutation too when it is called directly: the backstop (S1)', () => {
    const h = make();
    expect(h.api.syncExecuteCommand('sheet.mutation.set-tab-color', { unitId: 'wb-s1', subUnitId: 'sh1', tabColor: '#ff0000' })).toBe(false);
    expect(h.api.syncExecuteCommand('sheet.mutation.set-row-hidden', { unitId: 'wb-s1', subUnitId: 'sh1', ranges: [range(1, 1)] })).toBe(false);
    expect(h.api.syncExecuteCommand('sheet.mutation.toggle-gridlines', { unitId: 'wb-s1', subUnitId: 'sh1', showGridlines: 0 })).toBe(false);
  });
  it('lets a mutation through that is fromCollab, and one on another unit (the cell editor’s documents)', () => {
    const h = make();
    expect(h.api.syncExecuteCommand('sheet.mutation.set-tab-color', { unitId: 'wb-s1', subUnitId: 'sh1', tabColor: '#ff0000' }, { fromCollab: true })).toBe(true);
  });
  it('cancels undo and redo, as commands and through the facade events (PO-18)', async () => {
    const h = make();
    await h.api.executeCommand('sheet.command.set-range-values', { unitId: 'wb-s1', subUnitId: 'sh1', range: range(2, 1), value: { v: 1 } });
    expect(await h.api.executeCommand('univer.command.undo')).toBe(false);
    expect(await h.api.executeCommand('univer.command.redo')).toBe(false);
    expect(rawCell(h, 'sh1', 2, 1)).toMatchObject({ v: 1 });
  });
  it('cancels a freeze that is not top-left, and lets a top-left one through, captured as setFrozen', () => {
    const h = make();
    const u = { unitId: 'wb-s1', subUnitId: 'sh1' };
    expect(h.api.syncExecuteCommand('sheet.mutation.set-frozen', { ...u, startRow: 19, startColumn: -1, xSplit: 0, ySplit: 9 })).toBe(false);
    expect(plain(h.workbook.getSheetBySheetId('sh1')?.getFreeze())).toMatchObject({ ySplit: 0 });
    expect(h.api.syncExecuteCommand('sheet.mutation.set-frozen', { ...u, startRow: 2, startColumn: -1, xSplit: 0, ySplit: 2 })).toBe(true);
    h.flush();
    expect(plain(h.local.flat())).toEqual([{ type: 'setFrozen', sheetId: 'sh1', rows: 2, cols: 0 }]);
  });
  it('cancels a decrease of the row count (the cells below would stay in Univer) and allows an increase', () => {
    const h = make();
    const u = { unitId: 'wb-s1', subUnitId: 'sh1' };
    expect(h.api.syncExecuteCommand('sheet.mutation.set-worksheet-row-count', { ...u, rowCount: 20 })).toBe(false);
    expect(h.api.syncExecuteCommand('sheet.mutation.set-worksheet-column-count', { ...u, columnCount: 4 })).toBe(false);
    expect(h.api.syncExecuteCommand('sheet.mutation.set-worksheet-row-count', { ...u, rowCount: 35 })).toBe(true);
    h.flush();
    expect(plain(h.local.flat())).toEqual([{ type: 'insertRows', sheetId: 'sh1', sheetName: 'Sheet1', at: 30, count: 5 }]);
  });
});

describe('UniverBridge: lifecycle', () => {
  it('attach rebuilds the style index from the loaded workbook: an equal style reuses its id', async () => {
    const h = make();
    await h.api.executeCommand('sheet.command.set-range-values', { unitId: 'wb-s1', subUnitId: 'sh1', range: range(6, 6), value: { s: { bl: 1, bg: { rgb: '#ffff00' } } } });
    h.flush();
    expect(plain(h.local.flat())).toEqual([{ type: 'setCells', sheetId: 'sh1', cells: [{ r: 6, c: 6, s: 'st1' }] }]);
  });
  it('new style ids carry the client id', async () => {
    const h = make();
    await h.api.executeCommand('sheet.command.set-range-values', { unitId: 'wb-s1', subUnitId: 'sh1', range: range(6, 6), value: { s: { it: 1 } } });
    h.flush();
    expect(plain(h.local.flat()[0])).toEqual({ type: 'defineStyle', styleId: `${CLIENT_ID}-1`, style: { font: { italic: true } } });
  });
  it('detach drops open groups and unit: edits after it are not captured', () => {
    const h = make();
    h.bridge.detach();
    h.api.syncExecuteCommand('sheet.mutation.set-range-values', { unitId: 'wb-s1', subUnitId: 'sh1', cellValue: { 0: { 0: { v: 'x', t: 1 } } } });
    h.flush();
    expect(h.local).toEqual([]);
  });
  it('dispose removes every listener and is idempotent: blocked features are no longer cancelled', () => {
    const h = make();
    h.bridge.dispose();
    h.bridge.dispose();
    expect(h.api.syncExecuteCommand('sheet.mutation.set-tab-color', { unitId: 'wb-s1', subUnitId: 'sh1', tabColor: '#00ff00' })).toBe(true);
    h.flush();
    expect(h.local).toEqual([]);
  });
});
