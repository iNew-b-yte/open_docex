/**
 * The spreadsheet model (LLD Part 1 §9.1, HLD §8.2). It is our own model, not Univer's.
 *
 * Dictionaries (`cells`, `colWidths`, `rowHeights`, `styles`) have a null prototype in
 * memory, so an untrusted key such as `__proto__` is an ordinary key. All indices are
 * 0-based and all lengths are in pt.
 */
import { hasOwn } from './internal.js';
import type { SheetOp } from './ops.js';

/** An error value a cell can hold. */
export type CellErrorCode = '#NULL!' | '#DIV/0!' | '#VALUE!' | '#REF!' | '#NAME?' | '#NUM!' | '#N/A';

/** The cached value of a cell. Numbers are finite. */
export type CellValue = number | string | boolean | { e: CellErrorCode };

/**
 * One cell. `f` is the A1 formula without a leading `=`. `s` is a style id. `v` is the last
 * saved value (no recalculation before V6, PO-19).
 */
export interface Cell {
  v?: CellValue;
  f?: string;
  s?: string;
}

/** A cell range, inclusive, with `r0 ≤ r1` and `c0 ≤ c1`. */
export interface RangeRect {
  r0: number;
  c0: number;
  r1: number;
  c1: number;
}

/** One sheet. `order` is a fractional sort key (§9.6). */
export interface Sheet {
  id: string;
  name: string;
  order: string;
  rowCount: number;
  colCount: number;
  /** row → col → cell, with decimal string keys. Only populated cells exist. */
  cells: Record<string, Record<string, Cell>>;
  /** Merged ranges, in the canonical order `(r0, c0, r1, c1)`. They never overlap. */
  merges: RangeRect[];
  /** Column widths in pt. A missing key means the editor default. */
  colWidths: Record<string, number>;
  /** Row heights in pt. A missing key means the editor default. */
  rowHeights: Record<string, number>;
  frozen: { rows: number; cols: number };
}

/** A workbook. `sheets` are sorted by `(order, id)`. */
export interface Workbook {
  sheets: Sheet[];
  styles: Record<string, Style>;
}

/** A border line style. */
export type BorderStyle = 'thin' | 'medium' | 'thick' | 'dashed' | 'dotted' | 'double';

/**
 * A cell style (PO-15). Styles are immutable (LLD choice): a style id is `newRandomId()`,
 * and changing a format means defining a new style and setting `s`.
 */
export interface Style {
  font?: {
    family?: string;
    size?: number;
    bold?: boolean;
    italic?: boolean;
    underline?: boolean;
    strike?: boolean;
    color?: string;
  };
  fill?: { color: string };
  border?: Partial<Record<'top' | 'right' | 'bottom' | 'left', { style: BorderStyle; color: string }>>;
  align?: { h?: 'left' | 'center' | 'right' | 'justify'; v?: 'top' | 'middle' | 'bottom'; wrap?: boolean };
  /** A number format code, needed to show cached dates and numbers (PO-15). */
  numFmt?: string;
}

/** The index of the sheet with this id, or -1. */
export function sheetIndex(wb: Workbook, sheetId: string): number {
  return wb.sheets.findIndex((s) => s.id === sheetId);
}

/**
 * The sheet a `setCells` op would write to, or `null` when `apply` would drop the op: the
 * sheet is unknown, a patch is out of bounds, or a patch names an unknown style (§9.4).
 */
export function setCellsTarget(wb: Workbook, op: Extract<SheetOp, { type: 'setCells' }>): Sheet | null {
  const sheet = wb.sheets[sheetIndex(wb, op.sheetId)];
  if (sheet === undefined) return null;
  for (const p of op.cells) {
    if (!Number.isSafeInteger(p.r) || p.r < 0 || p.r >= sheet.rowCount) return null;
    if (!Number.isSafeInteger(p.c) || p.c < 0 || p.c >= sheet.colCount) return null;
    if (typeof p.s === 'string' && !hasOwn(wb.styles, p.s)) return null;
  }
  return sheet;
}

/** A copy of a cell that shares nothing with the original. */
export function copyCell(c: Cell): Cell {
  const out: Cell = {};
  if (c.v !== undefined) out.v = typeof c.v === 'object' ? { e: c.v.e } : c.v;
  if (c.f !== undefined) out.f = c.f;
  if (c.s !== undefined) out.s = c.s;
  return out;
}

/**
 * The cells a `setCells` op would overwrite, for the audit event (HLD §7 Audit, §8.3, LLD
 * Part 2 §15). There is one entry for each cell the op names, in patch order, and `before`
 * is the cell as it is now, or `null` when the cell is empty. A cell named twice appears
 * once. An op that `apply` would drop supersedes nothing, so it gives an empty list.
 */
export function supersededValues(
  wb: Workbook,
  op: Extract<SheetOp, { type: 'setCells' }>,
): Array<{ sheetId: string; r: number; c: number; before: Cell | null }> {
  const sheet = setCellsTarget(wb, op);
  if (sheet === null) return [];
  const out: Array<{ sheetId: string; r: number; c: number; before: Cell | null }> = [];
  const seen = new Set<string>();
  for (const p of op.cells) {
    const key = `${String(p.r)},${String(p.c)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const cell = sheet.cells[String(p.r)]?.[String(p.c)];
    out.push({ sheetId: op.sheetId, r: p.r, c: p.c, before: cell === undefined ? null : copyCell(cell) });
  }
  return out;
}
