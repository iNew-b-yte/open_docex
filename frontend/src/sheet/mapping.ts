/**
 * The mapping between our sheet model (`@open-docex/shared/sheet`) and Univer's data (LLD Part 3
 * §12.2; §0.5 S-54). Pure functions: nothing here touches a running Univer.
 *
 * - Loading: {@link workbookToUniver} builds the `IWorkbookData` that `createUnit` takes.
 * - Styles: {@link styleToUniver} and {@link univerToStyle} map every field of Part 1 §9.1 `Style`.
 *   Univer properties that `Style` has no field for are dropped, and colours become `#rrggbb`.
 * - Sizes: `Sheet.colWidths` and `rowHeights` are in pt and Univer measures in px. They convert at
 *   1 pt = 4/3 px ({@link ptToPx}, {@link pxToPt}).
 * - Cells: {@link cellFromUniver} reads a raw Univer cell as our `Cell`; {@link cellToUniver} writes one.
 *
 * @module
 */
import {
  BooleanNumber,
  BorderStyleTypes,
  CellValueType,
  HorizontalAlign,
  LocaleType,
  VerticalAlign,
  WrapStrategy,
  mergeWorksheetSnapshotWithDefault,
  type ICellData,
  type IRange,
  type IStyleData,
  type IWorkbookData,
  type IWorksheetData,
  type Nullable,
} from '@univerjs/core';

import type { BorderStyle, Cell, CellErrorCode, CellValue, RangeRect, Sheet, Style, Workbook } from '@open-docex/shared/sheet';

// --- units ---------------------------------------------------------------------------------------

/** Pixels per pt (§0.5 S-54). Univer measures widths and heights in px; the model stores pt. */
export const PX_PER_PT = 4 / 3;

/** pt → px. The multiplication comes first so common values stay exact (75 pt → 100 px). */
export const ptToPx = (pt: number): number => (pt * 4) / 3;

/** px → pt (the inverse of {@link ptToPx}). */
export const pxToPt = (px: number): number => (px * 3) / 4;

// --- colours -------------------------------------------------------------------------------------

/**
 * A Univer colour as `#rrggbb` in lower case, or undefined when it has no rgb part (a theme
 * colour) or cannot be read. `#rgb` and `rgb()`/`rgba()` are accepted; the alpha is dropped.
 * Named colours and `hsl()` are not parsed (S1).
 */
export function normaliseColour(c: Nullable<{ rgb?: Nullable<string> }>): string | undefined {
  const rgb = c?.rgb;
  if (typeof rgb !== 'string') return undefined;
  const text = rgb.trim();
  const hex = /^#([0-9a-f]{6})$/i.exec(text);
  if (hex?.[1] !== undefined) return `#${hex[1].toLowerCase()}`;
  const short = /^#([0-9a-f])([0-9a-f])([0-9a-f])$/i.exec(text);
  if (short?.[1] !== undefined && short[2] !== undefined && short[3] !== undefined) {
    return `#${short[1]}${short[1]}${short[2]}${short[2]}${short[3]}${short[3]}`.toLowerCase();
  }
  const fn = /^rgba?\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})\s*(?:,\s*[0-9.]+\s*)?\)$/i.exec(text);
  if (fn?.[1] !== undefined && fn[2] !== undefined && fn[3] !== undefined) {
    const parts = [fn[1], fn[2], fn[3]].map((n) => Math.min(255, Number(n)));
    return `#${parts.map((n) => n.toString(16).padStart(2, '0')).join('')}`;
  }
  return undefined;
}

// --- styles --------------------------------------------------------------------------------------

const BORDER_TO_UNIVER: Readonly<Record<BorderStyle, BorderStyleTypes>> = {
  thin: BorderStyleTypes.THIN,
  medium: BorderStyleTypes.MEDIUM,
  thick: BorderStyleTypes.THICK,
  dashed: BorderStyleTypes.DASHED,
  dotted: BorderStyleTypes.DOTTED,
  double: BorderStyleTypes.DOUBLE,
};
const BORDER_FROM_UNIVER = new Map<BorderStyleTypes, BorderStyle>(
  (Object.entries(BORDER_TO_UNIVER) as [BorderStyle, BorderStyleTypes][]).map(([name, value]) => [value, name]),
);
const H_TO_UNIVER = {
  left: HorizontalAlign.LEFT,
  center: HorizontalAlign.CENTER,
  right: HorizontalAlign.RIGHT,
  justify: HorizontalAlign.JUSTIFIED,
} as const;
const H_FROM_UNIVER = new Map<HorizontalAlign, keyof typeof H_TO_UNIVER>(
  (Object.entries(H_TO_UNIVER) as [keyof typeof H_TO_UNIVER, HorizontalAlign][]).map(([name, value]) => [value, name]),
);
const V_TO_UNIVER = { top: VerticalAlign.TOP, middle: VerticalAlign.MIDDLE, bottom: VerticalAlign.BOTTOM } as const;
const V_FROM_UNIVER = new Map<VerticalAlign, keyof typeof V_TO_UNIVER>(
  (Object.entries(V_TO_UNIVER) as [keyof typeof V_TO_UNIVER, VerticalAlign][]).map(([name, value]) => [value, name]),
);
const SIDES = [
  ['top', 't'],
  ['right', 'r'],
  ['bottom', 'b'],
  ['left', 'l'],
] as const;

const bool = (b: boolean): BooleanNumber => (b ? BooleanNumber.TRUE : BooleanNumber.FALSE);

/** Our `Style` as Univer's `IStyleData` (§12.2 table). Fields that are absent stay absent. */
export function styleToUniver(s: Style): IStyleData {
  const u: IStyleData = {};
  const f = s.font;
  if (f !== undefined) {
    if (f.family !== undefined) u.ff = f.family;
    if (f.size !== undefined) u.fs = f.size;
    if (f.bold !== undefined) u.bl = bool(f.bold);
    if (f.italic !== undefined) u.it = bool(f.italic);
    if (f.underline !== undefined) u.ul = { s: bool(f.underline) };
    if (f.strike !== undefined) u.st = { s: bool(f.strike) };
    if (f.color !== undefined) u.cl = { rgb: f.color };
  }
  if (s.fill !== undefined) u.bg = { rgb: s.fill.color };
  if (s.border !== undefined) {
    const bd: NonNullable<IStyleData['bd']> = {};
    for (const [side, key] of SIDES) {
      const b = s.border[side];
      if (b !== undefined) bd[key] = { s: BORDER_TO_UNIVER[b.style], cl: { rgb: b.color } };
    }
    u.bd = bd;
  }
  const a = s.align;
  if (a !== undefined) {
    if (a.h !== undefined) u.ht = H_TO_UNIVER[a.h];
    if (a.v !== undefined) u.vt = V_TO_UNIVER[a.v];
    if (a.wrap !== undefined) u.tb = a.wrap ? WrapStrategy.WRAP : WrapStrategy.OVERFLOW;
  }
  if (s.numFmt !== undefined) u.n = { pattern: s.numFmt };
  return u;
}

/**
 * Univer's `IStyleData` as our `Style` (§12.2). Univer properties that `Style` has no field for
 * are dropped (`eastAsiaFontFamily`, `tr`, `td`, `pd`, `ol`, `bbl`, `va`, `stf`, the diagonal
 * borders, theme colours and border styles other than the six). Colours become `#rrggbb`.
 */
export function univerToStyle(u: Readonly<IStyleData>): Style {
  const style: Style = {};
  const font: NonNullable<Style['font']> = {};
  if (typeof u.ff === 'string') font.family = u.ff;
  if (typeof u.fs === 'number') font.size = u.fs;
  if (u.bl !== undefined && u.bl !== null) font.bold = u.bl === BooleanNumber.TRUE;
  if (u.it !== undefined && u.it !== null) font.italic = u.it === BooleanNumber.TRUE;
  if (u.ul) font.underline = u.ul.s === BooleanNumber.TRUE;
  if (u.st) font.strike = u.st.s === BooleanNumber.TRUE;
  const colour = normaliseColour(u.cl);
  if (colour !== undefined) font.color = colour;
  if (Object.keys(font).length > 0) style.font = font;
  const fill = normaliseColour(u.bg);
  if (fill !== undefined) style.fill = { color: fill };
  if (u.bd) {
    const border: NonNullable<Style['border']> = {};
    for (const [side, key] of SIDES) {
      const b = u.bd[key];
      if (!b) continue;
      const name = BORDER_FROM_UNIVER.get(b.s);
      const bc = normaliseColour(b.cl);
      if (name !== undefined && bc !== undefined) border[side] = { style: name, color: bc };
    }
    if (Object.keys(border).length > 0) style.border = border;
  }
  const align: NonNullable<Style['align']> = {};
  if (u.ht !== undefined && u.ht !== null) {
    const h = H_FROM_UNIVER.get(u.ht);
    if (h !== undefined) align.h = h;
  }
  if (u.vt !== undefined && u.vt !== null) {
    const v = V_FROM_UNIVER.get(u.vt);
    if (v !== undefined) align.v = v;
  }
  if (u.tb !== undefined && u.tb !== null && u.tb !== WrapStrategy.UNSPECIFIED) align.wrap = u.tb === WrapStrategy.WRAP;
  if (Object.keys(align).length > 0) style.align = align;
  if (u.n && typeof u.n.pattern === 'string' && u.n.pattern !== '') style.numFmt = u.n.pattern;
  return style;
}

/** Canonical JSON: keys sorted, `undefined` left out. Equal styles give equal strings (§12.2 `styleIndex`). */
export function canonicalJson(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonicalJson).join(',')}]`;
  if (v !== null && typeof v === 'object') {
    const o = v as Record<string, unknown>;
    const keys = Object.keys(o)
      .filter((k) => o[k] !== undefined)
      .sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(o[k])}`).join(',')}}`;
  }
  return JSON.stringify(v) ?? 'null';
}

/**
 * The canonical key of a model style as Univer would show it: the style goes through
 * {@link styleToUniver} and back, so a style read from Univer and the same style from the model
 * give the same key.
 */
export const styleKey = (s: Style): string => canonicalJson(univerToStyle(styleToUniver(s)));

/** True for a style with no property. */
export const isEmptyStyle = (s: Style): boolean => Object.keys(s).length === 0;

/**
 * The editor's default text colour (theme colour `gray.900`, `#1B1C1F`). The cell editor adds it
 * to every typed value, so a style that is only this colour counts as no style (S1; §12.3).
 */
export const EDITOR_DEFAULT_TEXT_COLOUR = '#1b1c1f';

/**
 * Whether `s` is the style the cell editor adds to every typed value: a font colour equal to
 * `defaultColour` and nothing else.
 */
export function isEditorDefaultStyle(s: Style, defaultColour: string = EDITOR_DEFAULT_TEXT_COLOUR): boolean {
  const keys = Object.keys(s);
  if (keys.length !== 1 || keys[0] !== 'font') return false;
  const font = s.font;
  if (font === undefined) return false;
  const fontKeys = Object.keys(font);
  return fontKeys.length === 1 && fontKeys[0] === 'color' && font.color?.toLowerCase() === defaultColour.toLowerCase();
}

// --- cell values ---------------------------------------------------------------------------------

const ERROR_CODES: ReadonlySet<string> = new Set<CellErrorCode>(['#NULL!', '#DIV/0!', '#VALUE!', '#REF!', '#NAME?', '#NUM!', '#N/A']);

/** Whether two model values are equal. An error equals an error with the same code; an absent value equals an absent one. */
export function sameCellValue(a: CellValue | undefined, b: CellValue | undefined): boolean {
  if (a === undefined || b === undefined) return a === b;
  if (typeof a === 'object' || typeof b === 'object') return typeof a === 'object' && typeof b === 'object' && a.e === b.e;
  return a === b;
}

/** True when `v` is a model error value (`{ e }`). */
export const isErrorValue = (v: CellValue | undefined): v is { e: CellErrorCode } => typeof v === 'object' && v !== null;

/** Our `CellValue` as the value Univer holds. An error is its code as text (Univer shows `#REF!` as a string). */
export function valueToUniver(v: CellValue): { v: string | number | boolean; t: CellValueType } {
  if (typeof v === 'number') return { v, t: CellValueType.NUMBER };
  if (typeof v === 'boolean') return { v, t: CellValueType.BOOLEAN };
  if (typeof v === 'string') return { v, t: CellValueType.STRING };
  return { v: v.e, t: CellValueType.STRING };
}

/**
 * A raw Univer cell value as our `CellValue`, or undefined for an empty cell. `before` is the
 * value the model has now: Univer shows an error as its code in a string, so a string equal to
 * the error code the model already holds stays that error (a changed style must not turn it into
 * text); any other string is text.
 */
export function valueFromUniver(raw: Readonly<ICellData>, before?: CellValue): CellValue | undefined {
  const richText = rawText(raw);
  const v = raw.v;
  if (v === undefined || v === null) return richText;
  if (raw.t === CellValueType.BOOLEAN) {
    if (typeof v === 'boolean') return v;
    if (typeof v === 'number') return v !== 0;
    return /^(true|1)$/i.test(v);
  }
  if (typeof v === 'boolean') return v;
  if (raw.t === CellValueType.NUMBER && typeof v === 'string') {
    const n = Number(v);
    if (v.trim() !== '' && Number.isFinite(n)) return n;
  }
  if (typeof v === 'number') return Number.isFinite(v) ? v : undefined;
  if (isErrorValue(before) && v === before.e && ERROR_CODES.has(v)) return before;
  return v;
}

/** The plain text of a rich-text cell (`p`), without the trailing paragraph break; undefined when there is none (L-17, OQ-10). */
function rawText(raw: Readonly<ICellData>): string | undefined {
  const stream = raw.p?.body?.dataStream;
  if (typeof stream !== 'string') return undefined;
  const text = stream.replace(/\r\n$/, '');
  return text === '' ? undefined : text;
}

/** A formula as Univer stores it (with the leading `=`). */
export const formulaToUniver = (f: string): string => `=${f}`;

/** A formula as our model stores it (without the leading `=`). */
export const formulaFromUniver = (f: string): string => (f.startsWith('=') ? f.slice(1) : f);

/**
 * A raw Univer cell as our `Cell`, or null when the cell is empty (§12.3 `cellOut`).
 * - `style` is the cell's resolved style (`getStyleByCell`), already mapped by {@link univerToStyle};
 *   `styleId` is the id the caller found or defined for it (undefined for no style).
 * - `before` is the model's value for the cell, used for the error rule of {@link valueFromUniver}.
 */
export function cellFromUniver(raw: Readonly<ICellData> | undefined, styleId: string | undefined, before?: CellValue): Cell | null {
  if (raw === undefined || raw === null) return null;
  const v = valueFromUniver(raw, before);
  const f = typeof raw.f === 'string' && raw.f !== '' ? formulaFromUniver(raw.f) : undefined;
  if (v === undefined && f === undefined && styleId === undefined) return null;
  const cell: Cell = {};
  if (v !== undefined) cell.v = v;
  if (f !== undefined && f !== '') cell.f = f;
  if (styleId !== undefined) cell.s = styleId;
  return cell;
}

/**
 * The Univer cell data for a model cell: a style given inline, `null` where the model has none
 * so that stale values are cleared (§12.4 `setCells`). `style` is Univer's style for `cell.s`.
 * `t` is always set with a value: without it Univer infers the type from the text (a string `00123`
 * becomes the number 123, `TRUE` a boolean), and its own `getCellType` takes `t` as given (S1 said `t` need not be sent).
 */
export function cellToUniver(cell: Cell, style: IStyleData | null): ICellData {
  const u: ICellData = { f: null, si: null, p: null, s: style };
  if (cell.v === undefined) u.v = null;
  else {
    const value = valueToUniver(cell.v);
    u.v = value.v;
    u.t = value.t;
  }
  if (cell.f !== undefined) u.f = formulaToUniver(cell.f);
  return u;
}

// --- ranges --------------------------------------------------------------------------------------

/** A model range as a Univer `IRange` (inclusive on both ends, like ours). */
export const rangeToUniver = (r: RangeRect): IRange => ({ startRow: r.r0, endRow: r.r1, startColumn: r.c0, endColumn: r.c1 });

/** A Univer `IRange` as a model range. */
export const rangeFromUniver = (r: Readonly<IRange>): RangeRect => ({
  r0: r.startRow,
  r1: r.endRow,
  c0: r.startColumn,
  c1: r.endColumn,
});

// --- load ----------------------------------------------------------------------------------------

/** Our style ids are Univer style ids in the workbook's `styles` table (§12.2). */
function sheetToUniver(sheet: Sheet): Partial<IWorksheetData> {
  const cellData: Record<number, Record<number, ICellData>> = {};
  for (const [r, row] of Object.entries(sheet.cells)) {
    const out: Record<number, ICellData> = {};
    for (const [c, cell] of Object.entries(row)) {
      const data: ICellData = {};
      if (cell.v !== undefined) {
        const value = valueToUniver(cell.v);
        data.v = value.v;
        data.t = value.t;
      }
      if (cell.f !== undefined) data.f = formulaToUniver(cell.f);
      if (cell.s !== undefined) data.s = cell.s;
      out[Number(c)] = data;
    }
    cellData[Number(r)] = out;
  }
  const columnData: Record<number, { w: number }> = {};
  for (const [c, w] of Object.entries(sheet.colWidths)) columnData[Number(c)] = { w: ptToPx(w) };
  const rowData: Record<number, { h: number }> = {};
  for (const [r, h] of Object.entries(sheet.rowHeights)) rowData[Number(r)] = { h: ptToPx(h) };
  return {
    id: sheet.id,
    name: sheet.name,
    rowCount: sheet.rowCount,
    columnCount: sheet.colCount,
    cellData,
    mergeData: sheet.merges.map(rangeToUniver),
    columnData,
    rowData,
    freeze: freezeToUniver(sheet.frozen.rows, sheet.frozen.cols),
  };
}

/** Univer's `freeze` for `rows` frozen rows and `cols` frozen columns; `-1` means none, as Univer writes it (S1). */
export function freezeToUniver(rows: number, cols: number): { xSplit: number; ySplit: number; startRow: number; startColumn: number } {
  return { xSplit: cols, ySplit: rows, startRow: rows > 0 ? rows : -1, startColumn: cols > 0 ? cols : -1 };
}

/**
 * The `IWorkbookData` for `createUnit` (§12.2). Sheets are in model order, every style of the
 * model is in `styles` under its own id, and each sheet is completed with Univer's defaults.
 */
export function workbookToUniver(wb: Workbook, unitId: string): IWorkbookData {
  const styles: Record<string, IStyleData> = {};
  for (const [id, style] of Object.entries(wb.styles)) styles[id] = styleToUniver(style);
  const sheets: Record<string, IWorksheetData> = {};
  for (const sheet of wb.sheets) sheets[sheet.id] = mergeWorksheetSnapshotWithDefault(sheetToUniver(sheet));
  return {
    id: unitId,
    name: unitId,
    appVersion: '1',
    locale: LocaleType.EN_US,
    styles,
    sheetOrder: wb.sheets.map((s) => s.id),
    sheets,
  };
}
