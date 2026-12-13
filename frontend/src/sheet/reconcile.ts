/**
 * `reconcileDerived` and `reconcileSheets` (LLD Part 3 §12.4): the two ways the bridge makes
 * Univer show the model again. Both write with `{ fromCollab: true }`, so nothing they do is sent.
 *
 * - {@link reconcileDerived} runs after every structural op, local or remote. Univer does not
 *   shift formula references for those (S1), does not extend a merge when rows are inserted into
 *   it and does not move the freeze, so the model (already shifted by the shared `SheetOtType.apply`)
 *   is written back where it differs.
 * - {@link reconcileSheets} is the slow repair path, after a cancelled mutation or a dropped op:
 *   it rewrites the cells, merges, sizes and freeze of the named sheets from the model.
 *
 * @module
 */
import { mergeWorksheetSnapshotWithDefault } from '@univerjs/core';
import type { ICellData, IRange } from '@univerjs/core';
import type { Cell, Sheet, Style, Workbook } from '@open-docex/shared/sheet';
import { VALUE_WRITE_OPTIONS, type ExecuteFn } from './apply.js';
import {
  cellToUniver,
  formulaToUniver,
  freezeToUniver,
  ptToPx,
  rangeToUniver,
  sameCellValue,
  styleKey,
  styleToUniver,
  univerToStyle,
  valueFromUniver,
  valueToUniver,
} from './mapping.js';
import type { WorkbookReader, WorksheetReader } from './univerPorts.js';

/** Everything the reconcile functions need. */
export interface ReconcileEnv {
  readonly unitId: string;
  /** The model: what Univer should show. */
  readonly shadow: Workbook;
  readonly univer: WorkbookReader;
  readonly execute: ExecuteFn;
}

const sameRange = (a: Readonly<IRange>, b: Readonly<IRange>): boolean =>
  a.startRow === b.startRow && a.endRow === b.endRow && a.startColumn === b.startColumn && a.endColumn === b.endColumn;

/**
 * Writes the formula cells of the model that Univer shows differently, in every sheet (references
 * cross sheets): a different `f`, or a different cached value. The value matters because a
 * local insert or delete makes `sheets-formula` rewrite every shifted formula and, with it, clear
 * its `v` (S1 `formula-ui/row-insert-above`; confirmed in the browser), while the model keeps it
 * (CL-16: a shift changes `f` and not `v`).
 */
function reconcileFormulas(env: ReconcileEnv): void {
  for (const sheet of env.shadow.sheets) {
    const ws = env.univer.getSheet(sheet.id);
    if (ws === null) continue;
    const cellValue: Record<number, Record<number, ICellData>> = {};
    let any = false;
    for (const [rk, row] of Object.entries(sheet.cells)) {
      for (const [ck, cell] of Object.entries(row)) {
        if (cell.f === undefined) continue;
        const want = formulaToUniver(cell.f);
        const raw = ws.getCellRaw(Number(rk), Number(ck));
        const sameValue = cell.v === undefined || (raw !== null && raw !== undefined && sameCellValue(valueFromUniver(raw, cell.v), cell.v));
        if (raw?.f === want && sameValue) continue;
        const entry: ICellData = { f: want, si: null };
        if (cell.v !== undefined) {
          const value = valueToUniver(cell.v);
          entry.v = value.v;
          entry.t = value.t;
        }
        (cellValue[Number(rk)] ??= {})[Number(ck)] = entry;
        any = true;
      }
    }
    if (any) env.execute('sheet.mutation.set-range-values', { unitId: env.unitId, subUnitId: sheet.id, cellValue }, VALUE_WRITE_OPTIONS);
  }
}

/** Removes the merges Univer has and the model has not, and adds the ones it lacks. */
function reconcileMerges(env: ReconcileEnv, sheet: Sheet, ws: WorksheetReader): void {
  const want = sheet.merges.map(rangeToUniver);
  const have = ws.getMergeData();
  const stale = have.filter((h) => !want.some((w) => sameRange(h, w)));
  const missing = want.filter((w) => !have.some((h) => sameRange(h, w)));
  if (stale.length > 0) env.execute('sheet.mutation.remove-worksheet-merge', { unitId: env.unitId, subUnitId: sheet.id, ranges: stale }, { fromCollab: true });
  if (missing.length > 0) env.execute('sheet.mutation.add-worksheet-merge', { unitId: env.unitId, subUnitId: sheet.id, ranges: missing }, { fromCollab: true });
}

/** Writes the frozen pane when it differs. */
function reconcileFreeze(env: ReconcileEnv, sheet: Sheet, ws: WorksheetReader): void {
  const f = ws.getFreeze();
  if (f.ySplit === sheet.frozen.rows && f.xSplit === sheet.frozen.cols) return;
  env.execute(
    'sheet.mutation.set-frozen',
    { unitId: env.unitId, subUnitId: sheet.id, ...freezeToUniver(sheet.frozen.rows, sheet.frozen.cols) },
    { fromCollab: true },
  );
}

/**
 * After a structural op (§12.4): formulas of every sheet, and the merges and freeze of the
 * touched sheets, are written from the model where Univer differs. Cost is O(formula cells + merges).
 */
export function reconcileDerived(env: ReconcileEnv, sheetIds: readonly string[]): void {
  reconcileFormulas(env);
  for (const id of sheetIds) {
    const sheet = env.shadow.sheets.find((s) => s.id === id);
    const ws = env.univer.getSheet(id);
    if (sheet === undefined || ws === null) continue;
    reconcileMerges(env, sheet, ws);
    reconcileFreeze(env, sheet, ws);
  }
}

/** Whether Univer's stored cell already is the model's cell. */
function cellMatches(raw: ICellData | null | undefined, cell: Cell, style: Style | undefined, univer: WorkbookReader): boolean {
  if (raw === null || raw === undefined) return false;
  if (!sameCellValue(valueFromUniver(raw, cell.v), cell.v)) return false;
  if ((typeof raw.f === 'string' && raw.f !== '' ? raw.f : undefined) !== (cell.f === undefined ? undefined : formulaToUniver(cell.f))) return false;
  const resolved = raw.s === undefined || raw.s === null ? undefined : univer.styleOf(raw);
  const have = resolved === undefined || resolved === null ? null : styleKeyOf(univerToStyle(resolved));
  const want = style === undefined ? null : styleKey(style);
  return have === want || (have === null && want === null);
}

/** The key of a style read from Univer; an empty style counts as none. */
function styleKeyOf(s: Style): string | null {
  return Object.keys(s).length === 0 ? null : styleKey(s);
}

/** Rewrites the cells of one sheet that differ, and clears the ones the model does not have. */
function reconcileCells(env: ReconcileEnv, sheet: Sheet, ws: WorksheetReader): void {
  const cellValue: Record<number, Record<number, ICellData | null>> = {};
  let any = false;
  const wanted = new Set<string>();
  for (const [rk, row] of Object.entries(sheet.cells)) {
    for (const [ck, cell] of Object.entries(row)) {
      wanted.add(`${rk},${ck}`);
      const style = cell.s === undefined ? undefined : env.shadow.styles[cell.s];
      if (cellMatches(ws.getCellRaw(Number(rk), Number(ck)), cell, style, env.univer)) continue;
      (cellValue[Number(rk)] ??= {})[Number(ck)] = cellToUniver(cell, style === undefined ? null : styleToUniver(style));
      any = true;
    }
  }
  for (const [r, c] of ws.populatedCells()) {
    if (wanted.has(`${String(r)},${String(c)}`)) continue;
    (cellValue[r] ??= {})[c] = null;
    any = true;
  }
  if (any) {
    env.execute('sheet.mutation.set-range-values', { unitId: env.unitId, subUnitId: sheet.id, cellValue, isOverrideStyle: true }, VALUE_WRITE_OPTIONS);
  }
}

/** Sets the column widths and row heights that differ from the model (pt in the model, px in Univer). */
function reconcileSizes(env: ReconcileEnv, sheet: Sheet, ws: WorksheetReader): void {
  const cols = new Set<number>([...Object.keys(sheet.colWidths).map(Number), ...ws.explicitColumns()]);
  for (const c of cols) {
    const pt = sheet.colWidths[String(c)];
    const want = pt === undefined ? ws.getDefaultColumnWidth() : ptToPx(pt);
    if (Math.abs(ws.getColumnWidth(c) - want) < 0.01) continue;
    env.execute(
      'sheet.mutation.set-worksheet-col-width',
      { unitId: env.unitId, subUnitId: sheet.id, ranges: [{ startRow: 0, endRow: sheet.rowCount - 1, startColumn: c, endColumn: c }], colWidth: want },
      { fromCollab: true },
    );
  }
  const rows = new Set<number>([...Object.keys(sheet.rowHeights).map(Number), ...ws.explicitRows()]);
  for (const r of rows) {
    const pt = sheet.rowHeights[String(r)];
    const want = pt === undefined ? ws.getDefaultRowHeight() : ptToPx(pt);
    if (Math.abs(ws.getRowHeight(r) - want) < 0.01) continue;
    env.execute(
      'sheet.mutation.set-worksheet-row-height',
      { unitId: env.unitId, subUnitId: sheet.id, ranges: [{ startRow: r, endRow: r, startColumn: 0, endColumn: sheet.colCount - 1 }], rowHeight: want },
      { fromCollab: true },
    );
  }
}

/**
 * The slow repair path (§12.4): rewrites the named sheets in Univer from the model. A sheet the
 * model lacks is removed, and a sheet Univer lacks is added. Cells, merges, sizes, the frozen
 * pane, the name and the row and column counts are written where they differ.
 */
export function reconcileSheets(env: ReconcileEnv, sheetIds: readonly string[]): void {
  for (const id of sheetIds) {
    const sheet = env.shadow.sheets.find((s) => s.id === id);
    let ws = env.univer.getSheet(id);
    if (sheet === undefined) {
      if (ws !== null) env.execute('sheet.mutation.remove-sheet', { unitId: env.unitId, subUnitId: id, subUnitName: ws.getName() }, { fromCollab: true });
      continue;
    }
    if (ws === null) {
      env.execute(
        'sheet.mutation.insert-sheet',
        {
          unitId: env.unitId,
          index: env.shadow.sheets.findIndex((s) => s.id === id),
          sheet: mergeWorksheetSnapshotWithDefault({ id, name: sheet.name, rowCount: sheet.rowCount, columnCount: sheet.colCount }),
        },
        { fromCollab: true },
      );
      ws = env.univer.getSheet(id);
      if (ws === null) continue;
    }
    if (ws.getName() !== sheet.name) {
      env.execute('sheet.mutation.set-worksheet-name', { unitId: env.unitId, subUnitId: id, name: sheet.name, oldName: ws.getName() }, { fromCollab: true });
    }
    if (ws.getRowCount() !== sheet.rowCount) {
      env.execute('sheet.mutation.set-worksheet-row-count', { unitId: env.unitId, subUnitId: id, rowCount: sheet.rowCount }, { fromCollab: true });
    }
    if (ws.getColumnCount() !== sheet.colCount) {
      env.execute('sheet.mutation.set-worksheet-column-count', { unitId: env.unitId, subUnitId: id, columnCount: sheet.colCount }, { fromCollab: true });
    }
    reconcileCells(env, sheet, ws);
    reconcileMerges(env, sheet, ws);
    reconcileSizes(env, sheet, ws);
    reconcileFreeze(env, sheet, ws);
  }
}
