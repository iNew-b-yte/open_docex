/**
 * A1 references: the scanner that finds reference tokens in a formula, column letters and
 * sheet-name quoting (LLD Part 1 §9.7). The shifter in `shift.ts` rewrites what this finds.
 *
 * Grammar (A1, comma separators as stored in OOXML; letters are case-insensitive):
 *
 * ```
 * formula    := { string | errorLit | ref | other-char }
 * string     := '"' { any-but-'"' | '""' } '"'                         (copied verbatim, never scanned)
 * errorLit   := '#NULL!' | '#DIV/0!' | '#VALUE!' | '#REF!' | '#NAME?' | '#NUM!' | '#N/A' | '#SPILL!' | '#CALC!'
 * ref        := [ prefix ] body
 * prefix     := ( quoted | bare ) '!'
 * quoted     := "'" { any-but-"'" | "''" } "'"
 * bare       := ( letter | '_' ) { letter | digit | '_' | '.' }       (letter includes non-ASCII letters)
 * body       := cell [ ':' cell ] | col ':' col | row ':' row | '#REF!'
 * cell       := [ '$' ] COL [ '$' ] ROW
 * col        := [ '$' ] COL          row := [ '$' ] ROW
 * COL        := 1–3 letters, value 1..16384 (A..XFD)      ROW := digits without leading zero, 1..1048576
 * ```
 *
 * @module
 */
import { MAX_COLS, MAX_ROWS } from './limits.js';

const ERROR_LITERALS: readonly string[] = [
  '#NULL!',
  '#DIV/0!',
  '#VALUE!',
  '#REF!',
  '#NAME?',
  '#NUM!',
  '#N/A',
  '#SPILL!',
  '#CALC!',
];

const UNICODE_LETTER = /\p{L}/u;
/** A bare sheet name that needs no quotes, before the cell-reference and boolean checks. */
const BARE_NAME = /^[\p{L}_][\p{L}0-9_.]*$/u;

function isAsciiLetter(c: string): boolean {
  const code = c.charCodeAt(0);
  return (code >= 65 && code <= 90) || (code >= 97 && code <= 122);
}

function isDigit(c: string): boolean {
  const code = c.charCodeAt(0);
  return code >= 48 && code <= 57;
}

/**
 * A letter, including non-ASCII letters. Any UTF-16 surrogate counts as a letter, so a
 * reference never starts or ends next to a character outside the BMP.
 */
function isLetter(c: string): boolean {
  if (c === '') return false;
  const code = c.charCodeAt(0);
  if (code < 128) return isAsciiLetter(c);
  if (code >= 0xd800 && code <= 0xdfff) return true;
  return UNICODE_LETTER.test(c);
}

/** A character that can be part of a name: a letter, a digit, `_`, `.` or `$`. */
function isIdentChar(c: string): boolean {
  return c !== '' && (isLetter(c) || isDigit(c) || c === '_' || c === '.' || c === '$');
}

/** The 0-based column for 1–3 ASCII letters in `A..XFD`, or -1. */
export function lettersToCol(letters: string): number {
  if (letters.length < 1 || letters.length > 3) return -1;
  let v = 0;
  for (let i = 0; i < letters.length; i++) {
    const c = letters.charAt(i);
    if (!isAsciiLetter(c)) return -1;
    v = v * 26 + (c.toUpperCase().charCodeAt(0) - 64);
  }
  return v <= MAX_COLS ? v - 1 : -1;
}

/** The upper-case column letters of a 0-based column: 0 → `A`, 25 → `Z`, 26 → `AA`. */
export function colToLetters(col: number): string {
  let n = col + 1;
  let s = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    s = String.fromCharCode(65 + rem) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
}

/** The 0-based row for 1–7 digits with no leading zero in `1..1048576`, or -1. */
function digitsToRow(digits: string): number {
  if (digits.length < 1 || digits.length > 7 || digits.charAt(0) === '0') return -1;
  const v = Number(digits);
  return v >= 1 && v <= MAX_ROWS ? v - 1 : -1;
}

/** One end of a `cell` or a `cell:cell` range. Indices are 0-based. */
export interface CellPart {
  colAbs: boolean;
  col: number;
  rowAbs: boolean;
  row: number;
}
/** One end of a whole-column range. */
export interface ColPart {
  abs: boolean;
  col: number;
}
/** One end of a whole-row range. */
export interface RowPart {
  abs: boolean;
  row: number;
}

/** The body of a reference. */
export type RefBody =
  | { kind: 'error' }
  | { kind: 'cell'; a: CellPart; b: CellPart | null }
  | { kind: 'cols'; a: ColPart; b: ColPart }
  | { kind: 'rows'; a: RowPart; b: RowPart };

/** A reference found in a formula. Positions index the formula string. */
export interface RefToken {
  /** The first character of the token, which is the prefix when there is one. */
  start: number;
  /** The first character of the body, after any `prefix!`. */
  bodyStart: number;
  /** One past the last character. */
  end: number;
  /** The sheet name from the prefix, unquoted, or `null` for an unqualified reference. */
  sheet: string | null;
  body: RefBody;
}

/** What {@link scanFormula} found. `opaque` formulas must not be shifted (§9.7). */
export interface ScanResult {
  refs: RefToken[];
  opaque: boolean;
}

function parseCellPart(f: string, i: number): (CellPart & { end: number }) | null {
  let j = i;
  const colAbs = f.charAt(j) === '$';
  if (colAbs) j++;
  const letters = j;
  while (isAsciiLetter(f.charAt(j))) j++;
  const col = lettersToCol(f.slice(letters, j));
  if (col < 0) return null;
  const rowAbs = f.charAt(j) === '$';
  if (rowAbs) j++;
  const digits = j;
  while (j < f.length && isDigit(f.charAt(j))) j++;
  const row = digitsToRow(f.slice(digits, j));
  if (row < 0) return null;
  return { colAbs, col, rowAbs, row, end: j };
}

function parseColPart(f: string, i: number): (ColPart & { end: number }) | null {
  let j = i;
  const abs = f.charAt(j) === '$';
  if (abs) j++;
  const letters = j;
  while (isAsciiLetter(f.charAt(j))) j++;
  const col = lettersToCol(f.slice(letters, j));
  return col < 0 ? null : { abs, col, end: j };
}

function parseRowPart(f: string, i: number): (RowPart & { end: number }) | null {
  let j = i;
  const abs = f.charAt(j) === '$';
  if (abs) j++;
  const digits = j;
  while (j < f.length && isDigit(f.charAt(j))) j++;
  const row = digitsToRow(f.slice(digits, j));
  return row < 0 ? null : { abs, row, end: j };
}

function cellOf(p: CellPart): CellPart {
  return { colAbs: p.colAbs, col: p.col, rowAbs: p.rowAbs, row: p.row };
}

function parseBody(f: string, i: number): { body: RefBody; end: number } | null {
  if (f.startsWith('#REF!', i)) return { body: { kind: 'error' }, end: i + 5 };
  const a = parseCellPart(f, i);
  if (a !== null) {
    if (f.charAt(a.end) === ':') {
      const b = parseCellPart(f, a.end + 1);
      if (b !== null) return { body: { kind: 'cell', a: cellOf(a), b: cellOf(b) }, end: b.end };
    }
    return { body: { kind: 'cell', a: cellOf(a), b: null }, end: a.end };
  }
  const ca = parseColPart(f, i);
  if (ca !== null && f.charAt(ca.end) === ':') {
    const cb = parseColPart(f, ca.end + 1);
    if (cb !== null) return { body: { kind: 'cols', a: { abs: ca.abs, col: ca.col }, b: { abs: cb.abs, col: cb.col } }, end: cb.end };
  }
  const ra = parseRowPart(f, i);
  if (ra !== null && f.charAt(ra.end) === ':') {
    const rb = parseRowPart(f, ra.end + 1);
    if (rb !== null) return { body: { kind: 'rows', a: { abs: ra.abs, row: ra.row }, b: { abs: rb.abs, row: rb.row } }, end: rb.end };
  }
  return null;
}

/** A quoted or bare sheet name at `i`, without the `!`. */
function parseNamePart(f: string, i: number): { end: number; name: string; quoted: boolean } | null {
  const c = f.charAt(i);
  if (c === "'") {
    let name = '';
    let j = i + 1;
    while (j < f.length) {
      if (f.charAt(j) === "'") {
        if (f.charAt(j + 1) === "'") {
          name += "'";
          j += 2;
          continue;
        }
        return { end: j + 1, name, quoted: true };
      }
      name += f.charAt(j);
      j++;
    }
    return null; // unterminated
  }
  if (isLetter(c) || c === '_') {
    let j = i + 1;
    for (;;) {
      const ch = f.charAt(j);
      if (isLetter(ch) || isDigit(ch) || ch === '_' || ch === '.') j++;
      else break;
    }
    return { end: j, name: f.slice(i, j), quoted: false };
  }
  return null;
}

type TryRef =
  | { kind: 'ref'; token: RefToken }
  | { kind: 'skip'; to: number }
  | { kind: 'none' }
  | { kind: 'opaque' };

/** Parses a reference that starts at `i`, where the boundary rule already allows one. */
function tryRef(f: string, i: number): TryRef {
  let sheet: string | null = null;
  let bodyStart = i;
  const p1 = parseNamePart(f, i);
  if (p1 !== null) {
    if (p1.quoted && (p1.name.includes('[') || p1.name.includes(']'))) return { kind: 'opaque' }; // external
    const next = f.charAt(p1.end);
    if (next === '!') {
      if (p1.quoted && p1.name.includes(':')) return { kind: 'opaque' }; // 'Sheet1:Sheet3'!A1
      sheet = p1.name;
      bodyStart = p1.end + 1;
    } else if (next === ':') {
      const p2 = parseNamePart(f, p1.end + 1);
      if (p2 !== null && f.charAt(p2.end) === '!') return { kind: 'opaque' }; // 3-D: Sheet1:Sheet3!A1
      if (p1.quoted) return { kind: 'skip', to: p1.end };
    } else if (p1.quoted) {
      return { kind: 'skip', to: p1.end };
    }
  }
  const parsed = parseBody(f, bodyStart);
  // The token must not run into a name or a function call (`LOG10(`, `R1C1`, `A1B`).
  const after = parsed === null ? '' : f.charAt(parsed.end);
  const runsOn = parsed !== null && parsed.body.kind !== 'error' && (isIdentChar(after) || after === '(' || after === '!');
  if (parsed === null || runsOn) {
    // A prefix without a body that is a reference (`Sheet1!MyName`) is copied as text.
    return sheet !== null ? { kind: 'skip', to: bodyStart } : { kind: 'none' };
  }
  return { kind: 'ref', token: { start: i, bodyStart, end: parsed.end, sheet, body: parsed.body } };
}

/** A reference may start here when the previous character is not part of a name. */
function canStartRef(f: string, i: number, c: string): boolean {
  if (!(c === "'" || c === '$' || c === '_' || isLetter(c) || isDigit(c))) return false;
  if (i === 0) return true;
  const prev = f.charAt(i - 1);
  return !(isIdentChar(prev) || prev === "'");
}

/** The index after a string literal that starts at `i`. An unterminated one runs to the end. */
function skipString(f: string, i: number): number {
  let j = i + 1;
  while (j < f.length) {
    if (f.charAt(j) === '"') {
      if (f.charAt(j + 1) === '"') {
        j += 2;
        continue;
      }
      return j + 1;
    }
    j++;
  }
  return f.length;
}

/** The length of the error literal at `i`, or 0. */
function errorLiteralLength(f: string, i: number): number {
  for (const lit of ERROR_LITERALS) if (f.startsWith(lit, i)) return lit.length;
  return 0;
}

/**
 * Finds the references in a formula, in order. Strings and error literals are never
 * scanned. `opaque` is true when the formula holds a `[` outside a string (a structured or
 * external reference) or a 3-D prefix `Name:Name!` (§9.7).
 */
export function scanFormula(formula: string): ScanResult {
  const refs: RefToken[] = [];
  let i = 0;
  while (i < formula.length) {
    const c = formula.charAt(i);
    if (c === '"') {
      i = skipString(formula, i);
      continue;
    }
    if (c === '[') return { refs: [], opaque: true };
    if (c === '#') {
      i += errorLiteralLength(formula, i) || 1;
      continue;
    }
    if (canStartRef(formula, i, c)) {
      const r = tryRef(formula, i);
      if (r.kind === 'opaque') return { refs: [], opaque: true };
      if (r.kind === 'ref') {
        refs.push(r.token);
        i = r.token.end;
        continue;
      }
      if (r.kind === 'skip') {
        i = Math.max(r.to, i + 1);
        continue;
      }
    }
    i++;
  }
  return { refs, opaque: false };
}

/**
 * The form of a sheet name to put before `!`: the bare name when it matches `bare`, is not a
 * cell reference and is not `TRUE` or `FALSE`, otherwise the name in single quotes with any
 * inner `'` doubled.
 */
export function quoteSheetName(name: string): string {
  if (BARE_NAME.test(name) && !isCellReference(name) && !/^(TRUE|FALSE)$/i.test(name)) return name;
  return `'${name.replaceAll("'", "''")}'`;
}

/** True when the whole string is a cell reference such as `A1` or `XFD1048576`. */
function isCellReference(s: string): boolean {
  const p = parseCellPart(s, 0);
  return p !== null && p.end === s.length;
}
