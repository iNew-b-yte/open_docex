/**
 * Shared fixtures for the sheet tests: small builders and the two-sheet workbook that the TP1
 * enumeration and the laws use.
 */
import { canonicalJson } from '../../src/util/index.js';
import type { Cell, RangeRect, Sheet, Style, Workbook } from '../../src/sheet/model.js';
import type { SheetOp } from '../../src/sheet/ops.js';

export type Dict<T> = Record<string, T>;

/** A null-prototype dictionary, like the ones the model builds. */
export function dict<T>(entries: Record<string, T> = {}): Dict<T> {
  return Object.assign(Object.create(null) as Dict<T>, entries);
}

/** A sheet from the short form `{ 'row,col': cell }`. */
export function sheet(
  id: string,
  name: string,
  order: string,
  rowCount: number,
  colCount: number,
  cells: Record<string, Cell> = {},
  extra: Partial<Pick<Sheet, 'merges' | 'colWidths' | 'rowHeights' | 'frozen'>> = {},
): Sheet {
  const rows = dict<Dict<Cell>>();
  for (const [key, cell] of Object.entries(cells)) {
    const [r, c] = key.split(',') as [string, string];
    (rows[r] ??= dict<Cell>())[c] = cell;
  }
  return {
    id,
    name,
    order,
    rowCount,
    colCount,
    cells: rows,
    merges: extra.merges ?? [],
    colWidths: dict(extra.colWidths ?? {}),
    rowHeights: dict(extra.rowHeights ?? {}),
    frozen: extra.frozen ?? { rows: 0, cols: 0 },
  };
}

export function workbook(sheets: Sheet[], styles: Record<string, Style> = {}): Workbook {
  return { sheets, styles: dict(styles) };
}

export const rect = (r0: number, c0: number, r1: number, c1: number): RangeRect => ({ r0, c0, r1, c1 });

/** The canonical form of a workbook, for exact comparison (keys sorted, null prototypes ignored). */
export function canon(wb: Workbook): string {
  return canonicalJson(wb);
}

/** A formula cell with a cached value. */
export const fcell = (f: string, v?: number): Cell => (v === undefined ? { f } : { f, v });

export const STYLE_BOLD: Style = { font: { bold: true } };
export const STYLE_FILL: Style = { fill: { color: '#ffcc00' } };

/**
 * The base state of the TP1 enumeration: two sheets of 5 × 5, with values, styles, formulas that
 * refer to each other (single cells, ranges, whole columns, absolute and quoted references),
 * a merge, column widths, row heights and frozen panes in each.
 */
export function tp1Base(): Workbook {
  const alpha = sheet(
    'sa',
    'Alpha',
    'a',
    5,
    5,
    {
      '0,0': { v: 1 },
      '0,1': { v: 2, s: 'st1' },
      '1,1': fcell('SUM(A1:B1)', 3),
      '1,3': { v: 'text', s: 'st2' },
      '2,2': fcell("'Beta Sheet'!B2*2", 4),
      '3,3': fcell('D1+Alpha!A5', 5),
      '4,0': fcell('SUM(A:A)', 6),
      '4,4': fcell('SUM($A$1:$E$4)', 7),
      '2,4': fcell('A3:C3', 0),
      '3,0': fcell('#REF!+A2', 0),
    },
    { merges: [rect(0, 0, 1, 1)], colWidths: { '1': 80 }, rowHeights: { '2': 30 }, frozen: { rows: 1, cols: 1 } },
  );
  const beta = sheet(
    'sb',
    'Beta Sheet',
    'b',
    5,
    5,
    {
      '0,0': { v: 'x' },
      '1,1': fcell('Alpha!A1+A2', 1),
      '2,2': fcell('SUM(Alpha!A1:C3)', 2),
      '3,1': fcell('SUM(B1:B4)', 3),
      '4,4': fcell("'Beta Sheet'!A1&Alpha!E5", 4),
    },
    { merges: [rect(3, 3, 4, 4)], colWidths: { '2': 60 }, rowHeights: { '1': 25 }, frozen: { rows: 2, cols: 0 } },
  );
  return workbook([alpha, beta], { st1: STYLE_BOLD, st2: STYLE_FILL });
}

/** Builds the common ops with less noise. */
export const op = {
  set: (sheetId: string, ...cells: Extract<SheetOp, { type: 'setCells' }>['cells']): SheetOp => ({ type: 'setCells', sheetId, cells }),
  insRows: (sheetId: string, sheetName: string, at: number, count = 1): SheetOp => ({ type: 'insertRows', sheetId, sheetName, at, count }),
  delRows: (sheetId: string, sheetName: string, at: number, count = 1): SheetOp => ({ type: 'deleteRows', sheetId, sheetName, at, count }),
  insCols: (sheetId: string, sheetName: string, at: number, count = 1): SheetOp => ({ type: 'insertCols', sheetId, sheetName, at, count }),
  delCols: (sheetId: string, sheetName: string, at: number, count = 1): SheetOp => ({ type: 'deleteCols', sheetId, sheetName, at, count }),
  add: (id: string, name: string, order = 'c', rowCount = 3, colCount = 3): SheetOp => ({
    type: 'addSheet',
    sheet: { id, name, order, rowCount, colCount },
  }),
  remove: (sheetId: string, name: string): SheetOp => ({ type: 'removeSheet', sheetId, name }),
  rename: (sheetId: string, name: string, prevName: string): SheetOp => ({ type: 'renameSheet', sheetId, name, prevName }),
  move: (sheetId: string, order: string): SheetOp => ({ type: 'moveSheet', sheetId, order }),
  merge: (sheetId: string, range: RangeRect): SheetOp => ({ type: 'mergeCells', sheetId, range }),
  unmerge: (sheetId: string, ...ranges: RangeRect[]): SheetOp => ({ type: 'unmergeCells', sheetId, ranges }),
  colW: (sheetId: string, col: number, width: number | null): SheetOp => ({ type: 'setColWidth', sheetId, col, width }),
  rowH: (sheetId: string, row: number, height: number | null): SheetOp => ({ type: 'setRowHeight', sheetId, row, height }),
  frozen: (sheetId: string, rows: number, cols: number): SheetOp => ({ type: 'setFrozen', sheetId, rows, cols }),
  style: (styleId: string, style: Style): SheetOp => ({ type: 'defineStyle', styleId, style }),
};
