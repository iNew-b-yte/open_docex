/**
 * The narrow read access to Univer that the bridge's logic uses, and its adapters over the real
 * `Workbook` and `Worksheet` (LLD Part 3 §12.3, §12.4). The capture, the remote apply and the
 * reconcile code read Univer only through these interfaces, so tests can drive them with a
 * recorded sequence and a plain object as well as with a real, headless Univer.
 *
 * @module
 */
import type { ICellData, IFreeze, IRange, IStyleData, Workbook as UniverWorkbook, Worksheet } from '@univerjs/core';

/** The parts of a Univer `Worksheet` the bridge reads. */
export interface WorksheetReader {
  /** The stored cell (L9, S1): `undefined` for an empty cell. */
  getCellRaw(row: number, col: number): ICellData | null | undefined;
  getRowCount(): number;
  getColumnCount(): number;
  /** Column width in px (the default when none was set). */
  getColumnWidth(col: number): number;
  /** Row height in px (the default when none was set). */
  getRowHeight(row: number): number;
  getName(): string;
  getDefaultColumnWidth(): number;
  getDefaultRowHeight(): number;
  getMergeData(): readonly IRange[];
  getFreeze(): Readonly<IFreeze>;
  /** `[row, col]` of every stored cell. */
  populatedCells(): Array<[number, number]>;
  /** Columns that have a width of their own. */
  explicitColumns(): number[];
  /** Rows that have a height of their own. */
  explicitRows(): number[];
}

/** The parts of a Univer `Workbook` the bridge reads. */
export interface WorkbookReader {
  getSheet(sheetId: string): WorksheetReader | null;
  /** Sheet ids in Univer's order. */
  sheetIds(): string[];
  /** The cell's resolved style (`getStyles().getStyleByCell`), for both forms of `s` (S1). */
  styleOf(raw: ICellData): Readonly<IStyleData> | null | undefined;
}

/** A {@link WorksheetReader} over a real `Worksheet`. */
export function worksheetReader(ws: Worksheet): WorksheetReader {
  return {
    getCellRaw: (r, c) => ws.getCellRaw(r, c) as ICellData | null | undefined,
    getRowCount: () => ws.getRowCount(),
    getColumnCount: () => ws.getColumnCount(),
    getColumnWidth: (c) => ws.getColumnWidth(c),
    getRowHeight: (r) => ws.getRowHeight(r),
    getName: () => ws.getName(),
    getDefaultColumnWidth: () => ws.getConfig().defaultColumnWidth,
    getDefaultRowHeight: () => ws.getConfig().defaultRowHeight,
    getMergeData: () => ws.getMergeData(),
    getFreeze: () => ws.getFreeze(),
    populatedCells: () => {
      const out: Array<[number, number]> = [];
      ws.getCellMatrix().forValue((r, c) => {
        out.push([r, c]);
      });
      return out;
    },
    explicitColumns: () => Object.keys(ws.getConfig().columnData ?? {}).map(Number),
    explicitRows: () => Object.keys(ws.getConfig().rowData ?? {}).map(Number),
  };
}

/** A {@link WorkbookReader} over a real `Workbook`. */
export function workbookReader(wb: UniverWorkbook): WorkbookReader {
  return {
    getSheet: (id) => {
      const ws = wb.getSheetBySheetId(id);
      return ws === null || ws === undefined ? null : worksheetReader(ws);
    },
    sheetIds: () => wb.getSheets().map((s) => s.getSheetId()),
    styleOf: (raw) => wb.getStyles().getStyleByCell(raw) as IStyleData | null | undefined,
  };
}
