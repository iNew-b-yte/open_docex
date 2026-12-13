// Spreadsheet helpers for the integration suite: build a workbook, make ops, and read the workbook
// back from a load. The fake codec's file is the workbook model as JSON (`fixtures/suite-env.mjs`).
import type { Chunk } from '@open-docex/shared/ot';
import { SheetOtType, type Cell, type CellPatch, type SheetOp, type Workbook } from '@open-docex/shared/sheet';
import type { Loaded } from '../test-client.js';

/** The sheet id of the workbooks built here. */
export const SHEET = 'sheet-one';
/** Its name. */
export const SHEET_NAME = 'Data';

/** A workbook with one sheet (`SHEET`, `SHEET_NAME`) of 20 × 10 cells, holding `cells[row][col]`. */
export function workbookWith(cells: Record<number, Record<number, Cell>> = {}, styles: Record<string, unknown> = {}): Workbook {
  return SheetOtType.deserializeSnapshot({
    sheets: [
      {
        id: SHEET,
        name: SHEET_NAME,
        order: 'a',
        rowCount: 20,
        colCount: 10,
        cells,
        merges: [],
        colWidths: {},
        rowHeights: {},
        frozen: { rows: 0, cols: 0 },
      },
    ],
    styles,
  });
}

/** A `setCells` op on `SHEET`. */
export function setCells(...cells: CellPatch[]): SheetOp {
  return { type: 'setCells', sheetId: SHEET, cells };
}

/** An `insertRows` op on `SHEET`. */
export function insertRows(at: number, count = 1): SheetOp {
  return { type: 'insertRows', sheetId: SHEET, sheetName: SHEET_NAME, at, count };
}

/** The cell at `r`, `c` of sheet `sheetId` (default `SHEET`), or `undefined`. */
export function cellAt(wb: Workbook, r: number, c: number, sheetId = SHEET): Cell | undefined {
  return wb.sheets.find((s) => s.id === sheetId)?.cells[String(r)]?.[String(c)];
}

/** The workbook a load carried. */
export function loadedWorkbook(loaded: Loaded): Workbook {
  return SheetOtType.assemble(loaded.chunkMessages as Array<Chunk<never>>);
}
