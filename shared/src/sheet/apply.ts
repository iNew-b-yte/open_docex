/**
 * Applying sheet ops (LLD Part 1 §9.4).
 *
 * Each op applies fully or is dropped, and `apply` never throws. Updates are copy-on-write
 * (sheet → row maps), so the input workbook stays untouched and unchanged parts are shared with
 * the result. A name collision never drops an op (§9.5 NC).
 *
 * An op is dropped for: an unknown `sheetId`, an out-of-bounds index or patch, an unknown style
 * id in a patch, a row or column count that would pass the maximum, a delete that would leave 0
 * rows or columns, `removeSheet` of the last sheet, `mergeCells` that intersects an existing
 * merge, and a duplicate `addSheet` id.
 */
import { shiftFormulaReferences } from './shift.js';
import type { FormulaChange } from './shift.js';
import {
  compareRects,
  compareSheets,
  copyDict,
  isEmptyDict,
  newDict,
  rectsEqual,
  rectsIntersect,
} from './internal.js';
import type { Dict } from './internal.js';
import { MAX_COLS, MAX_ROWS } from './limits.js';
import { setCellsTarget, sheetIndex } from './model.js';
import type { Cell, CellValue, RangeRect, Sheet, Workbook } from './model.js';
import type { SheetOp, StructuralOp } from './ops.js';
import { deleteIndex, insertIndex, overlapWithPrefix, shiftRect } from './range.js';

type Op<T extends SheetOp['type']> = Extract<SheetOp, { type: T }>;

function replaceSheet(wb: Workbook, index: number, sheet: Sheet): Workbook {
  return { sheets: wb.sheets.map((s, i) => (i === index ? sheet : s)), styles: wb.styles };
}

function copyValue(v: CellValue): CellValue {
  return typeof v === 'object' ? { e: v.e } : v;
}

/** An empty sheet for `addSheet`. */
function emptySheet(s: Op<'addSheet'>['sheet']): Sheet {
  return {
    id: s.id,
    name: s.name,
    order: s.order,
    rowCount: s.rowCount,
    colCount: s.colCount,
    cells: newDict<Dict<Cell>>(),
    merges: [],
    colWidths: newDict<number>(),
    rowHeights: newDict<number>(),
    frozen: { rows: 0, cols: 0 },
  };
}

// ---------------------------------------------------------------------------------------------
// Formulas
// ---------------------------------------------------------------------------------------------

/**
 * Rewrites the formula of every cell of `sheet` with `fn`. Only a row or cell whose formula
 * changes is copied; the rest is shared.
 */
function mapFormulas(sheet: Sheet, fn: (f: string) => string): Sheet {
  let cells: Dict<Dict<Cell>> | null = null;
  for (const rk of Object.keys(sheet.cells)) {
    const row = sheet.cells[rk] as Dict<Cell>;
    let newRow: Dict<Cell> | null = null;
    for (const ck of Object.keys(row)) {
      const cell = row[ck] as Cell;
      if (cell.f === undefined) continue;
      const f = fn(cell.f);
      if (f === cell.f) continue;
      if (cells === null) cells = copyDict(sheet.cells);
      if (newRow === null) {
        newRow = copyDict(row);
        cells[rk] = newRow;
      }
      newRow[ck] = { ...cell, f };
    }
  }
  return cells === null ? sheet : { ...sheet, cells };
}

/** Rewrites every formula of the workbook. `fn` gets the formula and the id of its own sheet. */
function rewriteAll(wb: Workbook, fn: (f: string, hostId: string) => string): Workbook {
  let sheets: Sheet[] | null = null;
  for (let i = 0; i < wb.sheets.length; i++) {
    const s = wb.sheets[i] as Sheet;
    const next = mapFormulas(s, (f) => fn(f, s.id));
    if (next === s) continue;
    sheets ??= wb.sheets.slice();
    sheets[i] = next;
  }
  return sheets === null ? wb : { sheets, styles: wb.styles };
}

function rewriteFormulas(wb: Workbook, change: FormulaChange, targetName: string, targetId: string): Workbook {
  return rewriteAll(wb, (f, hostId) => shiftFormulaReferences(f, change, { sheetName: targetName, sameSheet: hostId === targetId }));
}

// ---------------------------------------------------------------------------------------------
// setCells
// ---------------------------------------------------------------------------------------------

function applySetCells(wb: Workbook, op: Op<'setCells'>): Workbook | null {
  const index = sheetIndex(wb, op.sheetId);
  const sheet = setCellsTarget(wb, op);
  if (sheet === null) return null;
  const cells = copyDict(sheet.cells);
  const copiedRows = new Set<string>();
  for (const p of op.cells) {
    const rk = String(p.r);
    const ck = String(p.c);
    let row = cells[rk];
    if (row === undefined) {
      row = newDict<Cell>();
      cells[rk] = row;
      copiedRows.add(rk);
    } else if (!copiedRows.has(rk)) {
      row = copyDict(row);
      cells[rk] = row;
      copiedRows.add(rk);
    }
    const prev = row[ck];
    const next: Cell = prev === undefined ? {} : { ...prev };
    if (p.v !== undefined) {
      if (p.v === null) delete next.v;
      else next.v = copyValue(p.v);
    }
    if (p.f !== undefined) {
      if (p.f === null) delete next.f;
      else next.f = p.f;
    }
    if (p.s !== undefined) {
      if (p.s === null) delete next.s;
      else next.s = p.s;
    }
    if (next.v === undefined && next.f === undefined && next.s === undefined) {
      delete row[ck];
      if (isEmptyDict(row)) {
        delete cells[rk];
        copiedRows.delete(rk);
      }
    } else {
      row[ck] = next;
    }
  }
  return replaceSheet(wb, index, { ...sheet, cells });
}

// ---------------------------------------------------------------------------------------------
// Insert and delete rows and columns
// ---------------------------------------------------------------------------------------------

/** Re-keys a dictionary of indices after an insert or a delete. Values are shared. */
function shiftKeys<T>(d: Dict<T>, insert: boolean, at: number, count: number): Dict<T> {
  const out = newDict<T>();
  for (const k of Object.keys(d)) {
    const i = Number(k);
    const j = insert ? insertIndex(i, at, count) : deleteIndex(i, at, count);
    if (j !== null) out[String(j)] = d[k] as T;
  }
  return out;
}

/** Moves cells for an insert or a delete of rows. Whole row maps are shared. */
function shiftCellRows(cells: Dict<Dict<Cell>>, insert: boolean, at: number, count: number): Dict<Dict<Cell>> {
  return shiftKeys(cells, insert, at, count);
}

/** Moves cells for an insert or a delete of columns. A row map is copied only when it changes. */
function shiftCellCols(cells: Dict<Dict<Cell>>, insert: boolean, at: number, count: number): Dict<Dict<Cell>> {
  const out = newDict<Dict<Cell>>();
  for (const rk of Object.keys(cells)) {
    const row = cells[rk] as Dict<Cell>;
    const moved = shiftKeys(row, insert, at, count);
    if (!isEmptyDict(moved)) out[rk] = moved;
  }
  return out;
}

function shiftMerges(merges: RangeRect[], axis: 'row' | 'col', insert: boolean, at: number, count: number): RangeRect[] {
  const out: RangeRect[] = [];
  for (const m of merges) {
    const s = shiftRect(m, axis, insert ? 'insert' : 'delete', at, count);
    if (s !== null) out.push(s);
  }
  return out.sort(compareRects);
}

function applyStructural(wb: Workbook, op: StructuralOp): Workbook | null {
  const index = sheetIndex(wb, op.sheetId);
  const sheet = wb.sheets[index];
  if (sheet === undefined) return null;
  const axis = op.type === 'insertRows' || op.type === 'deleteRows' ? 'row' : 'col';
  const insert = op.type === 'insertRows' || op.type === 'insertCols';
  const total = axis === 'row' ? sheet.rowCount : sheet.colCount;
  const max = axis === 'row' ? MAX_ROWS : MAX_COLS;
  const { at, count } = op;
  if (!Number.isSafeInteger(at) || !Number.isSafeInteger(count) || at < 0 || count < 1) return null;
  if (insert) {
    if (at > total || total + count > max) return null;
  } else if (at + count > total || total - count < 1) {
    return null;
  }

  const frozenLen = axis === 'row' ? sheet.frozen.rows : sheet.frozen.cols;
  const frozen = insert ? (at < frozenLen ? frozenLen + count : frozenLen) : frozenLen - overlapWithPrefix(at, count, frozenLen);
  const resized = insert ? total + count : total - count;
  const next: Sheet =
    axis === 'row'
      ? {
          ...sheet,
          rowCount: resized,
          cells: shiftCellRows(sheet.cells, insert, at, count),
          rowHeights: shiftKeys(sheet.rowHeights, insert, at, count),
          merges: shiftMerges(sheet.merges, 'row', insert, at, count),
          frozen: { rows: frozen, cols: sheet.frozen.cols },
        }
      : {
          ...sheet,
          colCount: resized,
          cells: shiftCellCols(sheet.cells, insert, at, count),
          colWidths: shiftKeys(sheet.colWidths, insert, at, count),
          merges: shiftMerges(sheet.merges, 'col', insert, at, count),
          frozen: { rows: sheet.frozen.rows, cols: frozen },
        };
  // Every formula in every sheet; the sheet's current name is authoritative.
  return rewriteFormulas(replaceSheet(wb, index, next), { kind: op.type, at, count }, sheet.name, sheet.id);
}

// ---------------------------------------------------------------------------------------------
// The other ops
// ---------------------------------------------------------------------------------------------

function applyAddSheet(wb: Workbook, op: Op<'addSheet'>): Workbook | null {
  const s = op.sheet;
  if (sheetIndex(wb, s.id) >= 0) return null;
  if (!Number.isSafeInteger(s.rowCount) || s.rowCount < 1 || s.rowCount > MAX_ROWS) return null;
  if (!Number.isSafeInteger(s.colCount) || s.colCount < 1 || s.colCount > MAX_COLS) return null;
  return { sheets: [...wb.sheets, emptySheet(s)].sort(compareSheets), styles: wb.styles };
}

function applyRemoveSheet(wb: Workbook, op: Op<'removeSheet'>): Workbook | null {
  const index = sheetIndex(wb, op.sheetId);
  const sheet = wb.sheets[index];
  if (sheet === undefined || wb.sheets.length < 2) return null;
  const rest: Workbook = { sheets: wb.sheets.filter((_, i) => i !== index), styles: wb.styles };
  return rewriteFormulas(rest, { kind: 'removeSheet' }, sheet.name, sheet.id);
}

function applyRenameSheet(wb: Workbook, op: Op<'renameSheet'>): Workbook | null {
  const index = sheetIndex(wb, op.sheetId);
  const sheet = wb.sheets[index];
  if (sheet === undefined) return null;
  const renamed = replaceSheet(wb, index, { ...sheet, name: op.name });
  return rewriteFormulas(renamed, { kind: 'renameSheet', newName: op.name }, sheet.name, sheet.id);
}

function applyMoveSheet(wb: Workbook, op: Op<'moveSheet'>): Workbook | null {
  const index = sheetIndex(wb, op.sheetId);
  const sheet = wb.sheets[index];
  if (sheet === undefined) return null;
  return { sheets: replaceSheet(wb, index, { ...sheet, order: op.order }).sheets.sort(compareSheets), styles: wb.styles };
}

function applyMerge(wb: Workbook, op: Op<'mergeCells'>): Workbook | null {
  const index = sheetIndex(wb, op.sheetId);
  const sheet = wb.sheets[index];
  if (sheet === undefined) return null;
  const r = op.range;
  const ints = [r.r0, r.c0, r.r1, r.c1].every((n) => Number.isSafeInteger(n) && n >= 0);
  if (!ints || r.r0 > r.r1 || r.c0 > r.c1 || r.r1 >= sheet.rowCount || r.c1 >= sheet.colCount) return null;
  if (r.r0 === r.r1 && r.c0 === r.c1) return null;
  if (sheet.merges.some((m) => rectsIntersect(m, r))) return null;
  const merges = [...sheet.merges, { r0: r.r0, c0: r.c0, r1: r.r1, c1: r.c1 }].sort(compareRects);
  return replaceSheet(wb, index, { ...sheet, merges });
}

function applyUnmerge(wb: Workbook, op: Op<'unmergeCells'>): Workbook | null {
  const index = sheetIndex(wb, op.sheetId);
  const sheet = wb.sheets[index];
  if (sheet === undefined) return null;
  const merges = sheet.merges.filter((m) => !op.ranges.some((r) => rectsEqual(m, r)));
  return replaceSheet(wb, index, { ...sheet, merges });
}

function applySetDimension(wb: Workbook, op: Op<'setColWidth'> | Op<'setRowHeight'>): Workbook | null {
  const index = sheetIndex(wb, op.sheetId);
  const sheet = wb.sheets[index];
  if (sheet === undefined) return null;
  const isCol = op.type === 'setColWidth';
  const at = isCol ? op.col : op.row;
  const value = isCol ? op.width : op.height;
  if (!Number.isSafeInteger(at) || at < 0 || at >= (isCol ? sheet.colCount : sheet.rowCount)) return null;
  const dict = copyDict(isCol ? sheet.colWidths : sheet.rowHeights);
  if (value === null) delete dict[String(at)];
  else dict[String(at)] = value;
  return replaceSheet(wb, index, isCol ? { ...sheet, colWidths: dict } : { ...sheet, rowHeights: dict });
}

function applySetFrozen(wb: Workbook, op: Op<'setFrozen'>): Workbook | null {
  const index = sheetIndex(wb, op.sheetId);
  const sheet = wb.sheets[index];
  if (sheet === undefined) return null;
  const { rows, cols } = op;
  if (!Number.isSafeInteger(rows) || !Number.isSafeInteger(cols) || rows < 0 || cols < 0) return null;
  if (rows > sheet.rowCount || cols > sheet.colCount) return null;
  return replaceSheet(wb, index, { ...sheet, frozen: { rows, cols } });
}

function applyDefineStyle(wb: Workbook, op: Op<'defineStyle'>): Workbook | null {
  if (typeof op.styleId !== 'string') return null;
  const styles = copyDict(wb.styles);
  styles[op.styleId] = op.style;
  return { sheets: wb.sheets, styles };
}

function applyOne(wb: Workbook, op: SheetOp): Workbook | null {
  switch (op.type) {
    case 'setCells':
      return applySetCells(wb, op);
    case 'insertRows':
    case 'deleteRows':
    case 'insertCols':
    case 'deleteCols':
      return applyStructural(wb, op);
    case 'addSheet':
      return applyAddSheet(wb, op);
    case 'removeSheet':
      return applyRemoveSheet(wb, op);
    case 'renameSheet':
      return applyRenameSheet(wb, op);
    case 'moveSheet':
      return applyMoveSheet(wb, op);
    case 'mergeCells':
      return applyMerge(wb, op);
    case 'unmergeCells':
      return applyUnmerge(wb, op);
    case 'setColWidth':
    case 'setRowHeight':
      return applySetDimension(wb, op);
    case 'setFrozen':
      return applySetFrozen(wb, op);
    case 'defineStyle':
      return applyDefineStyle(wb, op);
    default:
      return null;
  }
}

/**
 * Applies ops to a workbook, in order (§9.4). An op that does not fit the workbook is dropped
 * and the others still apply. Nothing here throws: an op that is not even well-formed is
 * dropped too.
 *
 * @returns the new workbook, the ops that applied and the number dropped;
 *   `applied.length + dropped == ops.length`.
 */
export function applySheetOps(wb: Workbook, ops: readonly SheetOp[]): { snapshot: Workbook; applied: SheetOp[]; dropped: number } {
  let cur = wb;
  const applied: SheetOp[] = [];
  let dropped = 0;
  for (const op of ops) {
    let next: Workbook | null;
    try {
      next = applyOne(cur, op);
    } catch {
      next = null;
    }
    if (next === null) {
      dropped += 1;
    } else {
      cur = next;
      applied.push(op);
    }
  }
  return { snapshot: cur, applied, dropped };
}
