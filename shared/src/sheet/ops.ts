/**
 * Sheet ops (LLD Part 1 §9.2, HLD §8.3). Every op is JSON-safe.
 *
 * `sheetName`, `name` and `prevName` hold the sheet's name in the op's base state. Formula
 * rewriting in a stateless transform needs them. In `apply`, the current name from state is
 * authoritative.
 */
import type { CellValue, RangeRect, Style } from './model.js';

/**
 * One cell change. For each of `v`, `f` and `s`: absent means unchanged, `null` clears the
 * field and a value sets it.
 */
export interface CellPatch {
  r: number;
  c: number;
  v?: CellValue | null;
  f?: string | null;
  s?: string | null;
}

/** A sheet op. */
export type SheetOp =
  | { type: 'setCells'; sheetId: string; cells: CellPatch[] }
  | { type: 'insertRows' | 'deleteRows' | 'insertCols' | 'deleteCols'; sheetId: string; sheetName: string; at: number; count: number }
  | { type: 'addSheet'; sheet: { id: string; name: string; order: string; rowCount: number; colCount: number } }
  | { type: 'removeSheet'; sheetId: string; name: string }
  | { type: 'renameSheet'; sheetId: string; name: string; prevName: string }
  | { type: 'moveSheet'; sheetId: string; order: string }
  | { type: 'mergeCells'; sheetId: string; range: RangeRect }
  /** `ranges` are exact existing merges to remove. */
  | { type: 'unmergeCells'; sheetId: string; ranges: RangeRect[] }
  | { type: 'setColWidth'; sheetId: string; col: number; width: number | null }
  | { type: 'setRowHeight'; sheetId: string; row: number; height: number | null }
  | { type: 'setFrozen'; sheetId: string; rows: number; cols: number }
  | { type: 'defineStyle'; styleId: string; style: Style };

/** The four structural ops, which insert or delete rows or columns. */
export type StructuralOp = Extract<SheetOp, { type: 'insertRows' | 'deleteRows' | 'insertCols' | 'deleteCols' }>;
