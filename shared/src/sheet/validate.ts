/**
 * Validation of sheet ops and snapshots (LLD Part 1 §9.3). These are format-validity limits,
 * not per-user change limits (B9 is V6).
 *
 * `validateOps` checks each op's shape without state, copies only the known fields (unknown
 * ones are dropped, as L7 requires) and throws `PROTOCOL_OP_REJECTED`. `validateWorkbook`
 * deep-checks a snapshot and rebuilds its dictionaries with a null prototype. Checks that need
 * the workbook (a sheet that exists, an index inside the sheet) are made in `apply`.
 */
import { OpenDocexError } from '../errors/index.js';
import { compareRects, compareSheets, hasOwn, isPlainObject, newDict, rectsIntersect } from './internal.js';
import type { Dict } from './internal.js';
import {
  MAX_COLS,
  MAX_COL_WIDTH,
  MAX_FONT_SIZE,
  MAX_FORMULA_LENGTH,
  MAX_NUM_FMT_LENGTH,
  MAX_ROWS,
  MAX_ROW_HEIGHT,
  MAX_SHEET_NAME_LENGTH,
  MAX_STRING_LENGTH,
  MIN_FONT_SIZE,
} from './limits.js';
import type { BorderStyle, Cell, CellErrorCode, CellValue, RangeRect, Sheet, Style, Workbook } from './model.js';
import type { CellPatch, SheetOp } from './ops.js';

/** The reason a value was rejected. Wrapped into an `OpenDocexError` by the callers. */
class Invalid extends Error {}

function bad(detail: string): never {
  throw new Invalid(detail);
}

// ---------------------------------------------------------------------------------------------
// Scalars
// ---------------------------------------------------------------------------------------------

const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const ORDER_RE = /^[0-9A-Za-z]{1,64}$/;
/** Same rule as the `text_style` font family (§8.1). */
const FONT_FAMILY_RE = /^[\p{L}\p{N} _.\-()&+]{1,64}$/u;
/** Same rule as the `text_style` colour (§8.1). */
const COLOR_RE = /^#[0-9a-f]{6}$/;
const DECIMAL_KEY_RE = /^(0|[1-9][0-9]*)$/;
const SHEET_NAME_FORBIDDEN = /[\\/?*[\]:]/;

const ERROR_CODES: ReadonlySet<string> = new Set<CellErrorCode>(['#NULL!', '#DIV/0!', '#VALUE!', '#REF!', '#NAME?', '#NUM!', '#N/A']);
const BORDER_STYLES: ReadonlySet<string> = new Set<BorderStyle>(['thin', 'medium', 'thick', 'dashed', 'dotted', 'double']);
const H_ALIGNS: ReadonlySet<string> = new Set(['left', 'center', 'right', 'justify']);
const V_ALIGNS: ReadonlySet<string> = new Set(['top', 'middle', 'bottom']);

function intIn(v: unknown, min: number, max: number, what: string): number {
  if (typeof v !== 'number' || !Number.isSafeInteger(v) || v < min || v > max) bad(what);
  return v;
}

/** An index, a count or a size: a safe integer of at least `min`. */
function safeInt(v: unknown, min: number, what: string): number {
  return intIn(v, min, Number.MAX_SAFE_INTEGER, what);
}

function finiteIn(v: unknown, min: number, max: number, what: string): number {
  if (typeof v !== 'number' || !Number.isFinite(v) || v < min || v > max) bad(what);
  return v;
}

function bool(v: unknown, what: string): boolean {
  if (typeof v !== 'boolean') bad(what);
  return v;
}

function plain(v: unknown, what: string): Record<string, unknown> {
  if (!isPlainObject(v)) bad(what);
  return v;
}

function id(v: unknown, what: string): string {
  if (typeof v !== 'string' || !ID_RE.test(v)) bad(what);
  return v;
}

function orderKey(v: unknown, what: string): string {
  if (typeof v !== 'string' || !ORDER_RE.test(v)) bad(what);
  return v;
}

/**
 * True for a valid sheet name: 1–31 characters, none of `\ / ? * [ ] :`, and not starting or
 * ending with `'`. Uniqueness is not checked here: it is case-insensitive, and the model
 * tolerates duplicates that concurrent renames can still produce (§9.5 NC).
 */
export function isValidSheetName(v: unknown): v is string {
  return (
    typeof v === 'string' &&
    v.length >= 1 &&
    v.length <= MAX_SHEET_NAME_LENGTH &&
    !SHEET_NAME_FORBIDDEN.test(v) &&
    !v.startsWith("'") &&
    !v.endsWith("'")
  );
}

function sheetName(v: unknown, what: string): string {
  if (!isValidSheetName(v)) bad(what);
  return v;
}

function formula(v: unknown): string {
  if (typeof v !== 'string' || v.length > MAX_FORMULA_LENGTH || v.startsWith('=')) bad('formula');
  return v;
}

function cellValue(v: unknown): CellValue {
  if (typeof v === 'number') {
    if (!Number.isFinite(v)) bad('value');
    return v;
  }
  if (typeof v === 'string') {
    if (v.length > MAX_STRING_LENGTH) bad('value');
    return v;
  }
  if (typeof v === 'boolean') return v;
  if (isPlainObject(v) && typeof v.e === 'string' && ERROR_CODES.has(v.e)) return { e: v.e as CellErrorCode };
  return bad('value');
}

// ---------------------------------------------------------------------------------------------
// Styles
// ---------------------------------------------------------------------------------------------

function color(v: unknown, what: string): string {
  if (typeof v !== 'string' || !COLOR_RE.test(v)) bad(what);
  return v;
}

function validateFont(x: unknown): NonNullable<Style['font']> {
  const j = plain(x, 'font');
  const out: NonNullable<Style['font']> = {};
  if (j.family !== undefined) {
    if (typeof j.family !== 'string' || !FONT_FAMILY_RE.test(j.family)) bad('font family');
    out.family = j.family;
  }
  if (j.size !== undefined) out.size = finiteIn(j.size, MIN_FONT_SIZE, MAX_FONT_SIZE, 'font size');
  if (j.bold !== undefined) out.bold = bool(j.bold, 'font bold');
  if (j.italic !== undefined) out.italic = bool(j.italic, 'font italic');
  if (j.underline !== undefined) out.underline = bool(j.underline, 'font underline');
  if (j.strike !== undefined) out.strike = bool(j.strike, 'font strike');
  if (j.color !== undefined) out.color = color(j.color, 'font colour');
  return out;
}

function validateBorder(x: unknown): NonNullable<Style['border']> {
  const j = plain(x, 'border');
  const out: NonNullable<Style['border']> = {};
  for (const side of ['top', 'right', 'bottom', 'left'] as const) {
    const s = j[side];
    if (s === undefined) continue;
    const line = plain(s, 'border side');
    if (typeof line.style !== 'string' || !BORDER_STYLES.has(line.style)) bad('border style');
    out[side] = { style: line.style as BorderStyle, color: color(line.color, 'border colour') };
  }
  return out;
}

function validateAlign(x: unknown): NonNullable<Style['align']> {
  const j = plain(x, 'align');
  const out: NonNullable<Style['align']> = {};
  if (j.h !== undefined) {
    if (typeof j.h !== 'string' || !H_ALIGNS.has(j.h)) bad('align h');
    out.h = j.h as 'left' | 'center' | 'right' | 'justify';
  }
  if (j.v !== undefined) {
    if (typeof j.v !== 'string' || !V_ALIGNS.has(j.v)) bad('align v');
    out.v = j.v as 'top' | 'middle' | 'bottom';
  }
  if (j.wrap !== undefined) out.wrap = bool(j.wrap, 'align wrap');
  return out;
}

/** Checks a style and returns a copy with only the known fields. */
function validateStyle(x: unknown): Style {
  const j = plain(x, 'style');
  const out: Style = {};
  if (j.font !== undefined) out.font = validateFont(j.font);
  if (j.fill !== undefined) out.fill = { color: color(plain(j.fill, 'fill').color, 'fill colour') };
  if (j.border !== undefined) out.border = validateBorder(j.border);
  if (j.align !== undefined) out.align = validateAlign(j.align);
  if (j.numFmt !== undefined) {
    if (typeof j.numFmt !== 'string' || j.numFmt.length > MAX_NUM_FMT_LENGTH) bad('numFmt');
    out.numFmt = j.numFmt;
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// Ops
// ---------------------------------------------------------------------------------------------

function patchOf(x: unknown): CellPatch {
  const j = plain(x, 'cell patch');
  const out: CellPatch = { r: safeInt(j.r, 0, 'patch r'), c: safeInt(j.c, 0, 'patch c') };
  if (j.v !== undefined) out.v = j.v === null ? null : cellValue(j.v);
  if (j.f !== undefined) out.f = j.f === null ? null : formula(j.f);
  if (j.s !== undefined) out.s = j.s === null ? null : id(j.s, 'patch s');
  return out;
}

/** A normalized range. `multi` asks for at least 2 cells, as `mergeCells` needs. */
function rangeOf(x: unknown, multi: boolean): RangeRect {
  const j = plain(x, 'range');
  const r: RangeRect = {
    r0: safeInt(j.r0, 0, 'range r0'),
    c0: safeInt(j.c0, 0, 'range c0'),
    r1: safeInt(j.r1, 0, 'range r1'),
    c1: safeInt(j.c1, 0, 'range c1'),
  };
  if (r.r0 > r.r1 || r.c0 > r.c1) bad('range is not normalized');
  if (multi && r.r0 === r.r1 && r.c0 === r.c1) bad('range has fewer than 2 cells');
  return r;
}

function arrayOf(x: unknown, what: string): unknown[] {
  if (!Array.isArray(x)) bad(what);
  return x as unknown[];
}

function opOf(x: unknown): SheetOp {
  const j = plain(x, 'op');
  switch (j.type) {
    case 'setCells':
      return { type: 'setCells', sheetId: id(j.sheetId, 'sheetId'), cells: arrayOf(j.cells, 'cells').map(patchOf) };
    case 'insertRows':
    case 'deleteRows':
    case 'insertCols':
    case 'deleteCols':
      return {
        type: j.type,
        sheetId: id(j.sheetId, 'sheetId'),
        sheetName: sheetName(j.sheetName, 'sheetName'),
        at: safeInt(j.at, 0, 'at'),
        count: safeInt(j.count, 1, 'count'),
      };
    case 'addSheet': {
      const s = plain(j.sheet, 'sheet');
      return {
        type: 'addSheet',
        sheet: {
          id: id(s.id, 'sheet id'),
          name: sheetName(s.name, 'sheet name'),
          order: orderKey(s.order, 'sheet order'),
          rowCount: intIn(s.rowCount, 1, MAX_ROWS, 'rowCount'),
          colCount: intIn(s.colCount, 1, MAX_COLS, 'colCount'),
        },
      };
    }
    case 'removeSheet':
      return { type: 'removeSheet', sheetId: id(j.sheetId, 'sheetId'), name: sheetName(j.name, 'name') };
    case 'renameSheet':
      return {
        type: 'renameSheet',
        sheetId: id(j.sheetId, 'sheetId'),
        name: sheetName(j.name, 'name'),
        prevName: sheetName(j.prevName, 'prevName'),
      };
    case 'moveSheet':
      return { type: 'moveSheet', sheetId: id(j.sheetId, 'sheetId'), order: orderKey(j.order, 'order') };
    case 'mergeCells':
      return { type: 'mergeCells', sheetId: id(j.sheetId, 'sheetId'), range: rangeOf(j.range, true) };
    case 'unmergeCells':
      return {
        type: 'unmergeCells',
        sheetId: id(j.sheetId, 'sheetId'),
        ranges: arrayOf(j.ranges, 'ranges').map((r) => rangeOf(r, false)),
      };
    case 'setColWidth':
      return {
        type: 'setColWidth',
        sheetId: id(j.sheetId, 'sheetId'),
        col: safeInt(j.col, 0, 'col'),
        width: j.width === null ? null : finiteIn(j.width, 0, MAX_COL_WIDTH, 'width'),
      };
    case 'setRowHeight':
      return {
        type: 'setRowHeight',
        sheetId: id(j.sheetId, 'sheetId'),
        row: safeInt(j.row, 0, 'row'),
        height: j.height === null ? null : finiteIn(j.height, 0, MAX_ROW_HEIGHT, 'height'),
      };
    case 'setFrozen':
      return {
        type: 'setFrozen',
        sheetId: id(j.sheetId, 'sheetId'),
        rows: safeInt(j.rows, 0, 'frozen rows'),
        cols: safeInt(j.cols, 0, 'frozen cols'),
      };
    case 'defineStyle':
      return { type: 'defineStyle', styleId: id(j.styleId, 'styleId'), style: validateStyle(j.style) };
    default:
      return bad('type');
  }
}

/**
 * Checks untrusted ops without state and returns them normalized: only the known fields are
 * copied. Throws `PROTOCOL_OP_REJECTED` for a value that is not a non-empty array of valid
 * ops. Whether an op fits the workbook (a sheet that exists, an index in range, a style that
 * is defined) is decided in `apply`.
 */
export function validateSheetOps(x: unknown): SheetOp[] {
  try {
    if (!Array.isArray(x) || x.length === 0) bad('not a non-empty array');
    return (x as unknown[]).map(opOf);
  } catch (e) {
    if (e instanceof Invalid) throw new OpenDocexError('PROTOCOL_OP_REJECTED', `Invalid sheet op: ${e.message}`);
    throw e;
  }
}

// ---------------------------------------------------------------------------------------------
// Snapshots
// ---------------------------------------------------------------------------------------------

/** A decimal key that holds an index below `limit`. */
function indexKey(k: string, limit: number, what: string): number {
  if (!DECIMAL_KEY_RE.test(k)) bad(what);
  const n = Number(k);
  if (!Number.isSafeInteger(n) || n >= limit) bad(what);
  return n;
}

function cellOf(x: unknown, styles: Dict<Style>): Cell | null {
  const j = plain(x, 'cell');
  const out: Cell = {};
  if (j.v !== undefined) out.v = cellValue(j.v);
  if (j.f !== undefined) out.f = formula(j.f);
  if (j.s !== undefined) {
    const s = id(j.s, 'cell style');
    if (!hasOwn(styles, s)) bad('cell style is not defined');
    out.s = s;
  }
  return out.v === undefined && out.f === undefined && out.s === undefined ? null : out;
}

function sheetOf(x: unknown, styles: Dict<Style>): Sheet {
  const j = plain(x, 'sheet');
  const rowCount = intIn(j.rowCount, 1, MAX_ROWS, 'rowCount');
  const colCount = intIn(j.colCount, 1, MAX_COLS, 'colCount');

  const cells = newDict<Dict<Cell>>();
  const jc = plain(j.cells, 'cells');
  for (const rk of Object.keys(jc)) {
    indexKey(rk, rowCount, 'row key');
    const jr = plain(jc[rk], 'row');
    const row = newDict<Cell>();
    let any = false;
    for (const ck of Object.keys(jr)) {
      indexKey(ck, colCount, 'column key');
      const cell = cellOf(jr[ck], styles);
      if (cell !== null) {
        row[ck] = cell;
        any = true;
      }
    }
    if (any) cells[rk] = row;
  }

  const merges = arrayOf(j.merges, 'merges').map((m) => {
    const r = rangeOf(m, true);
    if (r.r1 >= rowCount || r.c1 >= colCount) bad('merge is outside the sheet');
    return r;
  });
  merges.sort(compareRects);
  // After sorting by r0, a merge can overlap only an earlier one that is still open.
  let open: RangeRect[] = [];
  for (const m of merges) {
    open = open.filter((o) => o.r1 >= m.r0);
    if (open.some((o) => rectsIntersect(o, m))) bad('merges overlap');
    open.push(m);
  }

  const colWidths = newDict<number>();
  const jw = plain(j.colWidths, 'colWidths');
  for (const k of Object.keys(jw)) {
    indexKey(k, colCount, 'colWidths key');
    colWidths[k] = finiteIn(jw[k], 0, MAX_COL_WIDTH, 'column width');
  }
  const rowHeights = newDict<number>();
  const jh = plain(j.rowHeights, 'rowHeights');
  for (const k of Object.keys(jh)) {
    indexKey(k, rowCount, 'rowHeights key');
    rowHeights[k] = finiteIn(jh[k], 0, MAX_ROW_HEIGHT, 'row height');
  }

  const jf = plain(j.frozen, 'frozen');
  const frozen = { rows: intIn(jf.rows, 0, rowCount, 'frozen rows'), cols: intIn(jf.cols, 0, colCount, 'frozen cols') };

  return {
    id: id(j.id, 'sheet id'),
    name: sheetName(j.name, 'sheet name'),
    order: orderKey(j.order, 'sheet order'),
    rowCount,
    colCount,
    cells,
    merges,
    colWidths,
    rowHeights,
    frozen,
  };
}

/**
 * Checks a snapshot and returns it with the dictionaries rebuilt (null prototype), only the
 * known fields copied, empty cells and rows dropped, merges in canonical order and sheets
 * sorted by `(order, id)`. Throws `Invalid`. Used by `validateWorkbook` and by `assemble`,
 * which report it with their own error codes.
 */
export function parseWorkbook(j: unknown): Workbook {
  const root = plain(j, 'workbook');
  const styles = newDict<Style>();
  const js = plain(root.styles, 'styles');
  for (const k of Object.keys(js)) styles[id(k, 'style id')] = validateStyle(js[k]);
  const jsheets = arrayOf(root.sheets, 'sheets');
  if (jsheets.length === 0) bad('a workbook needs at least one sheet');
  const sheets = jsheets.map((s) => sheetOf(s, styles));
  if (new Set(sheets.map((s) => s.id)).size !== sheets.length) bad('duplicate sheet id');
  sheets.sort(compareSheets);
  return { sheets, styles };
}

/** True when `e` is the internal rejection of this module. */
export function isInvalid(e: unknown): e is Error {
  return e instanceof Invalid;
}

/**
 * Deep-checks a snapshot against the limits of §9.3 and returns a workbook with null-prototype
 * dictionaries. Throws `DOCUMENT_FAULTED` (a corrupt local snapshot), as
 * `SheetOtType.deserializeSnapshot` does.
 */
export function validateWorkbook(j: unknown): Workbook {
  try {
    return parseWorkbook(j);
  } catch (e) {
    if (e instanceof Invalid) throw new OpenDocexError('DOCUMENT_FAULTED', `Corrupt sheet snapshot: ${e.message}`);
    throw e;
  }
}
