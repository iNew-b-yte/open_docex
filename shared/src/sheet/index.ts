/**
 * `@open-docex/shared/sheet`: the spreadsheet model (LLD Part 1 §9): model, ops, validation,
 * apply-with-drop, transform, formula reference shifting, order keys, chunking and
 * `SheetOtType`.
 */
export { supersededValues } from './model.js';
export type { BorderStyle, Cell, CellErrorCode, CellValue, RangeRect, Sheet, Style, Workbook } from './model.js';
export type { CellPatch, SheetOp } from './ops.js';
export { validateWorkbook } from './validate.js';
export { isShiftableFormula, shiftFormulaReferences } from './shift.js';
export type { FormulaChange, FormulaTarget } from './shift.js';
export { quoteSheetName } from './a1.js';
export { transformSheetOp, xformSheetOps } from './transform.js';
export type { Side } from './transform.js';
export { orderKeyBetween } from './order-key.js';
export type { SheetChunkData, SheetMeta } from './chunk.js';
export { SheetOtType } from './ot-type.js';
