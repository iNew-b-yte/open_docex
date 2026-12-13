/**
 * The selection through remote ops (LLD Part 3 §12.5). Univer 1.5.2 does not move the selection
 * on `fromCollab` mutations (S1 F8), so the bridge captures it before a remote batch, maps it
 * through the ops and puts it back. {@link mapSelection} is `SheetSyncDeps.mapSelection` (§0.5 S-56).
 *
 * @module
 */
import type { IRange, ISelectionCell } from '@univerjs/core';
import type { SheetOp } from '@open-docex/shared/sheet';

/** One selected range of the active sheet: Univer's range, its primary (active) cell and its style, kept as Univer gave them. */
export interface SelectionEntry {
  readonly range: IRange;
  readonly primary: ISelectionCell | null;
  /** Univer's selection style (colours); it is only carried along. */
  readonly style?: unknown;
}

/**
 * The selection the bridge captures (`SheetBridge<Sel>`'s `Sel`): the active sheet, its size
 * (to clamp a collapsed range) and the selected ranges.
 */
export interface SheetSelection {
  /** The active sheet's id, or null when there is no selection to restore. */
  readonly sheetId: string | null;
  readonly rowCount: number;
  readonly colCount: number;
  readonly selections: readonly SelectionEntry[];
}

/** An empty selection: nothing to restore. */
export const NO_SELECTION: SheetSelection = Object.freeze({ sheetId: null, rowCount: 0, colCount: 0, selections: [] });

/** `lo..hi` after rows or columns `[at, at + n)` were inserted (`rangeInsert`, Part 1 §9.5 rule P). */
function insertAxis(lo: number, hi: number, at: number, n: number): [number, number] {
  return [lo >= at ? lo + n : lo, hi >= at ? hi + n : hi];
}

/**
 * `lo..hi` after rows or columns `[at, at + n)` were deleted (`rangeDelete`, §9.7): deleted
 * indices leave the range. A range that lay wholly inside the deleted block collapses to the
 * index `at`, where the rows below moved to; the caller clamps it to the new size.
 */
function deleteAxis(lo: number, hi: number, at: number, n: number): [number, number] {
  if (lo >= at && hi < at + n) return [at, at];
  const lo2 = lo < at ? lo : lo < at + n ? at : lo - n;
  const hi2 = hi < at ? hi : hi < at + n ? at - 1 : hi - n;
  return [lo2, hi2];
}

/**
 * Maps one range of sheet `sheetId` through one op (§12.5). Rows and columns shift for inserts
 * and deletes on that sheet, a range that spans an insert grows, deleted rows leave the range,
 * and a range inside a deleted block collapses to the row (or column) where the block was.
 * Returns null when the sheet itself was removed: no range is restored. Every other op leaves
 * the range as it was. Other fields of `r` (type, unit and sheet id) are kept.
 */
export function mapRangeThroughOp(r: IRange, sheetId: string, op: SheetOp): IRange | null {
  switch (op.type) {
    case 'removeSheet':
      return op.sheetId === sheetId ? null : r;
    case 'insertRows':
    case 'deleteRows': {
      if (op.sheetId !== sheetId) return r;
      const [startRow, endRow] = (op.type === 'insertRows' ? insertAxis : deleteAxis)(r.startRow, r.endRow, op.at, op.count);
      return { ...r, startRow, endRow };
    }
    case 'insertCols':
    case 'deleteCols': {
      if (op.sheetId !== sheetId) return r;
      const [startColumn, endColumn] = (op.type === 'insertCols' ? insertAxis : deleteAxis)(r.startColumn, r.endColumn, op.at, op.count);
      return { ...r, startColumn, endColumn };
    }
    default:
      return r;
  }
}

/** A cell by sheet, row and column. */
export interface CellLocation {
  readonly sheetId: string;
  readonly row: number;
  readonly col: number;
}

/**
 * Whether remote ops delete the cell where the cell editor is open (§12.5): a `deleteRows` or
 * `deleteCols` that contains it, or a `removeSheet` of its sheet. The cell is followed through
 * the ops in order, so an insert or delete above it first moves it. The editor does not close
 * by itself in that case, and a later Enter would commit into whatever cell is then at that
 * index (S1), so the bridge closes it.
 */
export function editedCellDeleted(cell: CellLocation, ops: readonly SheetOp[]): boolean {
  let { row, col } = cell;
  for (const op of ops) {
    if (op.type === 'removeSheet') {
      if (op.sheetId === cell.sheetId) return true;
      continue;
    }
    if (op.type === 'addSheet' || op.type === 'defineStyle' || op.sheetId !== cell.sheetId) continue;
    if (op.type === 'insertRows' && row >= op.at) row += op.count;
    else if (op.type === 'insertCols' && col >= op.at) col += op.count;
    else if (op.type === 'deleteRows') {
      if (row >= op.at && row < op.at + op.count) return true;
      if (row >= op.at + op.count) row -= op.count;
    } else if (op.type === 'deleteCols') {
      if (col >= op.at && col < op.at + op.count) return true;
      if (col >= op.at + op.count) col -= op.count;
    }
  }
  return false;
}

const clamp = (n: number, max: number): number => Math.max(0, Math.min(n, max));

/** A range clamped into a sheet of `rowCount` × `colCount`. */
function clampRange(r: IRange, rowCount: number, colCount: number): IRange {
  return {
    ...r,
    startRow: clamp(r.startRow, rowCount - 1),
    endRow: clamp(r.endRow, rowCount - 1),
    startColumn: clamp(r.startColumn, colCount - 1),
    endColumn: clamp(r.endColumn, colCount - 1),
  };
}

/** The primary cell mapped like a range: its own cell and the merge it sits in. */
function mapPrimary(p: ISelectionCell, sheetId: string, op: SheetOp, rowCount: number, colCount: number): ISelectionCell | null {
  const merged = mapRangeThroughOp(
    { startRow: p.startRow, endRow: p.endRow, startColumn: p.startColumn, endColumn: p.endColumn },
    sheetId,
    op,
  );
  const cell = mapRangeThroughOp(
    { startRow: p.actualRow, endRow: p.actualRow, startColumn: p.actualColumn, endColumn: p.actualColumn },
    sheetId,
    op,
  );
  if (merged === null || cell === null) return null;
  const m = clampRange(merged, rowCount, colCount);
  const c = clampRange(cell, rowCount, colCount);
  return {
    ...p,
    startRow: m.startRow,
    endRow: m.endRow,
    startColumn: m.startColumn,
    endColumn: m.endColumn,
    actualRow: c.startRow,
    actualColumn: c.startColumn,
  };
}

/**
 * Maps a captured selection through remote ops, in order (§12.5). `SheetSyncDeps.mapSelection`.
 * The active sheet's size follows the inserts and deletes, so a collapsed range stays inside
 * the sheet (`min(at, rowCount − 1)`). When the active sheet is removed the result has no
 * selection: Univer activates the next sheet and selects A1 (S1), and nothing is restored.
 */
export function mapSelection(sel: SheetSelection, ops: readonly SheetOp[]): SheetSelection {
  let cur = sel;
  for (const op of ops) {
    const sheetId = cur.sheetId;
    if (sheetId === null || cur.selections.length === 0) return cur;
    let rowCount = cur.rowCount;
    let colCount = cur.colCount;
    if (op.type !== 'removeSheet' && op.type !== 'addSheet' && op.type !== 'defineStyle' && op.sheetId === sheetId) {
      if (op.type === 'insertRows') rowCount += op.count;
      else if (op.type === 'deleteRows') rowCount = Math.max(1, rowCount - op.count);
      else if (op.type === 'insertCols') colCount += op.count;
      else if (op.type === 'deleteCols') colCount = Math.max(1, colCount - op.count);
    }
    const selections: SelectionEntry[] = [];
    for (const entry of cur.selections) {
      const range = mapRangeThroughOp(entry.range, sheetId, op);
      if (range === null) return { sheetId: null, rowCount, colCount, selections: [] };
      const primary = entry.primary === null ? null : mapPrimary(entry.primary, sheetId, op, rowCount, colCount);
      selections.push({
        range: clampRange(range, rowCount, colCount),
        primary,
        ...(entry.style !== undefined ? { style: entry.style } : {}),
      });
    }
    cur = { sheetId, rowCount, colCount, selections };
  }
  return cur;
}
