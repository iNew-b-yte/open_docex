/**
 * ODF (OpenFormula, the text after `of:=`) to Excel A1 formula conversion and back (LLD Part 2
 * §14.6; §0 PO-9, PO-28, PO-29, R-18). It is a tokenizer: strings are copied verbatim and never
 * scanned, references are parsed into their parts, and nothing is done with regular expressions
 * over the whole formula.
 *
 * `odfToA1` also reports what A1 cannot hold (`FormulaFindingId`). The FodsMapper drops the
 * formula of a cell that has a finding and keeps its cached value, exactly as unsupported content
 * of a text document is dropped (it opens read-only, PO-13).
 *
 * The `COM.MICROSOFT.` list below comes from the local LibreOffice, not from a document (see
 * {@link COM_MICROSOFT_FUNCTIONS}).
 *
 * @module
 */
import { quoteSheetName } from '@open-docex/shared/sheet';

/**
 * What a formula contains that the sheet model cannot hold. The ids are the §14.7 ids (they are
 * reported as `feature: 'other'` with `detail` set to the id, S-43), except `formula-syntax`,
 * which the mapper uses for a formula it cannot read at all.
 */
export type FormulaFindingId = 'formula-3d-ref' | 'formula-operator' | 'formula-function' | 'external-link';

/** The result of {@link odfToA1}. `findings` holds each id once, in the order first seen. */
export interface OdfToA1Result {
  /** The Excel A1 formula, without a leading `=`. Best effort when `findings` is not empty. */
  formula: string;
  findings: FormulaFindingId[];
}

/**
 * The functions LibreOffice writes with the namespace `COM.MICROSOFT.` in an ODF formula, and
 * reads only with it. §14.6 says "for a known list" without giving it. This list was measured on
 * LibreOffice 26.8.3.1 (Windows): 492 Excel function names, each written as an `.xlsx` formula
 * with and without the `_xlfn.` prefix, converted to flat ODS. These 99 names came back with the
 * prefix. All other names (including the ones LibreOffice does not know) came back without it.
 * Both directions use it: `COM.MICROSOFT.X(` becomes `X(`, and `X(` becomes `COM.MICROSOFT.X(`.
 */
export const COM_MICROSOFT_FUNCTIONS: ReadonlySet<string> = new Set([
  'AGGREGATE', 'BAHTTEXT', 'BETA.DIST', 'BETA.INV', 'BINOM.DIST', 'BINOM.INV', 'CEILING', 'CEILING.MATH',
  'CEILING.PRECISE', 'CHISQ.DIST', 'CHISQ.DIST.RT', 'CHISQ.INV', 'CHISQ.INV.RT', 'CHISQ.TEST', 'CHOOSECOLS',
  'CHOOSEROWS', 'CONCAT', 'CONFIDENCE.NORM', 'CONFIDENCE.T', 'COVARIANCE.P', 'COVARIANCE.S', 'DROP',
  'ENCODEURL', 'ERF.PRECISE', 'ERFC.PRECISE', 'EXPAND', 'EXPON.DIST', 'F.DIST.RT', 'F.INV.RT', 'F.TEST',
  'FILTERXML', 'FLOOR', 'FLOOR.MATH', 'FLOOR.PRECISE', 'FORECAST.ETS', 'FORECAST.ETS.CONFINT',
  'FORECAST.ETS.SEASONALITY', 'FORECAST.ETS.STAT', 'FORECAST.LINEAR', 'GAMMA.DIST', 'GAMMA.INV',
  'GAMMALN.PRECISE', 'HSTACK', 'HYPGEOM.DIST', 'IFS', 'ISO.CEILING', 'LET', 'LOGNORM.DIST', 'LOGNORM.INV',
  'MAXIFS', 'MINIFS', 'MODE.MULT', 'MODE.SNGL', 'NEGBINOM.DIST', 'NETWORKDAYS.INTL', 'NORM.DIST', 'NORM.INV',
  'NORM.S.DIST', 'NORM.S.INV', 'PERCENTILE.EXC', 'PERCENTILE.INC', 'PERCENTRANK.EXC', 'PERCENTRANK.INC',
  'POISSON.DIST', 'QUARTILE.EXC', 'QUARTILE.INC', 'RANDARRAY', 'RANK.AVG', 'RANK.EQ', 'SEQUENCE', 'SORTBY',
  'STDEV.P', 'STDEV.S', 'SWITCH', 'T.DIST', 'T.DIST.2T', 'T.DIST.RT', 'T.INV', 'T.INV.2T', 'T.TEST', 'TAKE',
  'TEXTAFTER', 'TEXTBEFORE', 'TEXTJOIN', 'TEXTSPLIT', 'TOCOL', 'TOROW', 'UNIQUE', 'VAR.P', 'VAR.S', 'VSTACK',
  'WEBSERVICE', 'WEIBULL.DIST', 'WORKDAY.INTL', 'WRAPCOLS', 'WRAPROWS', 'XLOOKUP', 'XMATCH', 'Z.TEST',
]);

const ERROR_LITERALS: readonly string[] = ['#NULL!', '#DIV/0!', '#VALUE!', '#REF!', '#NAME?', '#NUM!', '#N/A'];
/** Error literals, with `#SPILL!` and `#CALC!` that the shifter's grammar also knows (§9.7). */
const SCAN_ERROR_LITERALS: readonly string[] = [...ERROR_LITERALS, '#SPILL!', '#CALC!'];

const NAMESPACED = /^(?:COM|ORG|NET)\.[A-Za-z0-9_]+\./i;
const COM_MICROSOFT_PREFIX = 'COM.MICROSOFT.';

const isDigit = (c: string): boolean => c >= '0' && c <= '9';
const isAsciiLetter = (c: string): boolean => (c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z');
/** A letter in any script. UTF-16 surrogates count, so a name never ends inside a pair. */
function isLetter(c: string): boolean {
  if (c === '') return false;
  const code = c.charCodeAt(0);
  if (code < 128) return isAsciiLetter(c);
  if (code >= 0xd800 && code <= 0xdfff) return true;
  return /\p{L}/u.test(c);
}
const isNameChar = (c: string): boolean => isLetter(c) || isDigit(c) || c === '_' || c === '.';

/** The index after the string literal that starts at `i` (`""` is an escaped quote). */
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
    j += 1;
  }
  return f.length;
}

/** The error literal at `i` (any case), as its canonical upper-case text, or `null`. */
function errorLiteralAt(f: string, i: number, list: readonly string[]): string | null {
  if (f.charAt(i) !== '#') return null;
  for (const lit of list) {
    if (f.slice(i, i + lit.length).toUpperCase() === lit) return lit;
  }
  return null;
}

/** The 0-based column letters (`A`, `AB`) of 1–3 ASCII letters; always upper case. */
const upperLetters = (s: string): string => s.toUpperCase();

// ---------------------------------------------------------------------------------------------
// ODF → A1
// ---------------------------------------------------------------------------------------------

/** One end of an ODF range: `$Sheet.$A$1`, `.A1`, `'My Sheet'.A`, `.1`. */
interface OdfEnd {
  sheet: string | null;
  /** `{ kind: 'cell', text: '$A$1' }`, `col`, `row`, or `err` for `#REF!`. */
  kind: 'cell' | 'col' | 'row' | 'err';
  text: string;
}

const CELL_PART = /^(\$?)([A-Za-z]{1,3})(\$?)([0-9]+)$/;
const COL_PART = /^(\$?)([A-Za-z]{1,3})$/;
const ROW_PART = /^(\$?)([0-9]+)$/;

/** Splits `text` at the first top-level `sep` (not inside `'…'`), or returns `null`. */
function splitTop(text: string, sep: string): [string, string] | null {
  let inQuote = false;
  for (let i = 0; i < text.length; i += 1) {
    const c = text.charAt(i);
    if (c === "'") inQuote = !inQuote; // a doubled '' flips twice, so it stays inside the name
    else if (c === sep && !inQuote) return [text.slice(0, i), text.slice(i + 1)];
  }
  return null;
}

/** Parses one end. Returns `null` when it is not an ODF cell, column or row address. */
function parseOdfEnd(s: string): OdfEnd | null {
  let i = 0;
  let sheet: string | null = null;
  if (s.charAt(0) === '$' && s.charAt(1) !== '.') i = 1; // `$Sheet.…`: the sheet is absolute
  if (s.charAt(i) === "'") {
    let name = '';
    let j = i + 1;
    let closed = false;
    while (j < s.length) {
      if (s.charAt(j) === "'") {
        if (s.charAt(j + 1) === "'") {
          name += "'";
          j += 2;
          continue;
        }
        closed = true;
        j += 1;
        break;
      }
      name += s.charAt(j);
      j += 1;
    }
    if (!closed) return null;
    sheet = name;
    i = j;
  } else {
    const dot = s.indexOf('.', i);
    if (dot < 0) return null;
    if (dot > i) sheet = s.slice(i, dot);
    i = dot;
  }
  if (s.charAt(i) !== '.') return null;
  const addr = s.slice(i + 1);
  if (addr.toUpperCase() === '#REF!') return { sheet, kind: 'err', text: '#REF!' };
  let m = CELL_PART.exec(addr);
  if (m !== null) return { sheet, kind: 'cell', text: `${m[1] ?? ''}${upperLetters(m[2] ?? '')}${m[3] ?? ''}${m[4] ?? ''}` };
  m = COL_PART.exec(addr);
  if (m !== null) return { sheet, kind: 'col', text: `${m[1] ?? ''}${upperLetters(m[2] ?? '')}` };
  m = ROW_PART.exec(addr);
  if (m !== null) return { sheet, kind: 'row', text: `${m[1] ?? ''}${m[2] ?? ''}` };
  return null;
}

const sameSheet = (a: string, b: string): boolean => a.toUpperCase() === b.toUpperCase();

/**
 * Converts the text inside one `[…]` of an ODF formula. Returns `null` when it is not an ODF
 * reference (a structured or external reference that LibreOffice could not resolve, for
 * example `[1]sheet1!a1`); the caller then copies it unchanged.
 */
function convertReference(content: string, findings: Set<FormulaFindingId>): string | null {
  const trimmed = content.trim();
  if (trimmed.toUpperCase() === '#REF!') return '#REF!';
  // A file reference: ['file:///x.ods'#$Sheet1.A1]
  if (trimmed.startsWith("'")) {
    const hash = findFileSourceEnd(trimmed);
    if (hash >= 0) {
      findings.add('external-link');
      return `[${content}]`;
    }
  }
  const pair = splitTop(trimmed, ':');
  const first = parseOdfEnd(pair === null ? trimmed : pair[0]);
  if (first === null) return null;
  const second = pair === null ? null : parseOdfEnd(pair[1]);
  if (pair !== null && second === null) return null;
  if (first.kind === 'err' || second?.kind === 'err') return '#REF!';
  if (second !== null && first.kind !== second.kind) return null;

  const sheetA = first.sheet;
  // The second end inherits the first's sheet when it names none: `[$S.A1:.B2]`.
  const sheetB = second === null ? sheetA : (second.sheet ?? sheetA);
  const threeD = second !== null && (sheetA === null ? sheetB !== null : sheetB !== null && !sameSheet(sheetA, sheetB));
  const ends = second === null ? first.text : `${first.text}:${second.text}`;
  if (threeD) {
    findings.add('formula-3d-ref');
    const a = sheetA === null ? '' : quoteSheetName(sheetA);
    const b = sheetB === null ? '' : quoteSheetName(sheetB);
    return `${a}:${b}!${ends}`;
  }
  return `${sheetA === null ? '' : `${quoteSheetName(sheetA)}!`}${ends}`;
}

/** The index of the `'` that closes a leading quoted file name followed by `#`, or -1. */
function findFileSourceEnd(s: string): number {
  let j = 1;
  while (j < s.length) {
    if (s.charAt(j) === "'") {
      if (s.charAt(j + 1) === "'") {
        j += 2;
        continue;
      }
      return s.charAt(j + 1) === '#' ? j : -1;
    }
    j += 1;
  }
  return -1;
}

/** The index of the `]` that closes the `[` at `start`, skipping quoted names; -1 when none. */
function findBracketEnd(f: string, start: number): number {
  let inQuote = false;
  for (let i = start + 1; i < f.length; i += 1) {
    const c = f.charAt(i);
    if (c === "'") inQuote = !inQuote;
    else if (c === ']' && !inQuote) return i;
  }
  return -1;
}

/** An ODF function name as A1: the `COM.MICROSOFT.` namespace is dropped for the known list. */
function odfFunctionName(name: string, findings: Set<FormulaFindingId>): string {
  if (name.slice(0, COM_MICROSOFT_PREFIX.length).toUpperCase() === COM_MICROSOFT_PREFIX) {
    const base = name.slice(COM_MICROSOFT_PREFIX.length).toUpperCase();
    if (COM_MICROSOFT_FUNCTIONS.has(base)) return base;
    findings.add('formula-function');
    return name;
  }
  if (NAMESPACED.test(name)) findings.add('formula-function');
  return name;
}

/**
 * Converts an ODF formula (the text after `of:=`) to Excel A1 syntax (§14.6). `sheet` is the host
 * sheet's name. A qualified reference to the host sheet stays qualified, so that
 * `a1ToOdf(odfToA1(x)) ≡ x` for what LibreOffice writes.
 *
 * - `[.A1:.B2]` becomes `A1:B2`; `[$S.A1]` becomes `S!A1` (quoted by `quoteSheetName`);
 *   `[.A:.A]` and `[.1:.1]` become `A:A` and `1:1`; any `#REF!` part makes the whole reference
 *   `#REF!`.
 * - `;` becomes `,`. In an array `{1;2|3;4}`, `;` becomes `,` and `|` becomes `;`.
 * - Strings pass through unchanged. Numbers are not touched (ODF and Excel both use `.`).
 * - Findings: a range over two sheets (`formula-3d-ref`), the operators `~` and `!`
 *   (`formula-operator`), a namespaced function that is not on the known list
 *   (`formula-function`) and a reference to another file (`external-link`).
 */
export function odfToA1(odf: string, sheet: string): OdfToA1Result {
  void sheet;
  const findings = new Set<FormulaFindingId>();
  let out = '';
  let braces = 0;
  /** A bracket that is not an ODF reference (`[1]sheet1!a1`): its `!` is a name separator. */
  let unresolved = false;
  let i = 0;
  while (i < odf.length) {
    const c = odf.charAt(i);
    if (c === '"') {
      const end = skipString(odf, i);
      out += odf.slice(i, end);
      i = end;
    } else if (c === '[') {
      const end = findBracketEnd(odf, i);
      if (end < 0) {
        out += odf.slice(i);
        i = odf.length;
        continue;
      }
      const converted = convertReference(odf.slice(i + 1, end), findings);
      if (converted === null) unresolved = true;
      out += converted ?? odf.slice(i, end + 1);
      i = end + 1;
    } else if (c === '#') {
      const lit = errorLiteralAt(odf, i, SCAN_ERROR_LITERALS);
      if (lit === null) {
        out += c;
        i += 1;
      } else {
        out += lit;
        i += lit.length;
      }
    } else if (c === ';') {
      out += ',';
      i += 1;
    } else if (c === '|' && braces > 0) {
      out += ';';
      i += 1;
    } else if (c === '{') {
      braces += 1;
      out += c;
      i += 1;
    } else if (c === '}') {
      braces = Math.max(0, braces - 1);
      out += c;
      i += 1;
    } else if (c === '~' || (c === '!' && !unresolved)) {
      findings.add('formula-operator');
      out += c;
      i += 1;
    } else if (isDigit(c)) {
      // A number such as 1E-5 or 2.5: copy it whole, so that its `E` is not read as a name.
      let j = i + 1;
      while (j < odf.length) {
        const d = odf.charAt(j);
        if (isDigit(d) || d === '.') j += 1;
        else if ((d === 'E' || d === 'e') && (isDigit(odf.charAt(j + 1)) || ((odf.charAt(j + 1) === '+' || odf.charAt(j + 1) === '-') && isDigit(odf.charAt(j + 2))))) j += 2;
        else break;
      }
      out += odf.slice(i, j);
      i = j;
    } else if (isLetter(c) || c === '_') {
      let j = i + 1;
      while (j < odf.length && isNameChar(odf.charAt(j))) j += 1;
      const name = odf.slice(i, j);
      out += odf.charAt(j) === '(' ? odfFunctionName(name, findings) : name;
      i = j;
    } else {
      out += c;
      i += 1;
    }
  }
  return { formula: out, findings: [...findings] };
}

// ---------------------------------------------------------------------------------------------
// A1 → ODF
// ---------------------------------------------------------------------------------------------

/** One parsed A1 reference. Ends are the text as written (`$A$1`, `A`, `$3`). */
interface A1Ref {
  /** The sheet name without quotes, or `null`. */
  sheet: string | null;
  kind: 'cell' | 'col' | 'row' | 'err';
  a: string;
  b: string | null;
  /** One past the last character. */
  end: number;
}

const A1_CELL = /^\$?[A-Za-z]{1,3}\$?[0-9]+/;
const A1_COL = /^\$?[A-Za-z]{1,3}/;
const A1_ROW = /^\$?[0-9]+/;

/** Whether an end such as `$A$1`, `C` or `$3` is in range: columns A..XFD, rows 1..1048576. */
function inA1Range(kind: 'cell' | 'col' | 'row', s: string): boolean {
  const letters = /[A-Za-z]+/.exec(s)?.[0];
  const digits = /[0-9]+/.exec(s)?.[0];
  if (kind !== 'row') {
    if (letters === undefined || letters.length > 3) return false;
    let col = 0;
    for (const ch of letters.toUpperCase()) col = col * 26 + (ch.charCodeAt(0) - 64);
    if (col > 16384) return false;
  }
  if (kind !== 'col') {
    if (digits === undefined || digits.charAt(0) === '0' || digits.length > 7) return false;
    if (Number(digits) > 1_048_576) return false;
  }
  return true;
}

/** Parses the body (`A1`, `A1:B2`, `A:C`, `$1:$3`, `#REF!`) at `i`. */
function parseA1Body(f: string, i: number): { kind: 'cell' | 'col' | 'row' | 'err'; a: string; b: string | null; end: number } | null {
  if (errorLiteralAt(f, i, ['#REF!']) !== null) return { kind: 'err', a: '#REF!', b: null, end: i + 5 };
  const rest = f.slice(i);
  const cell = A1_CELL.exec(rest);
  if (cell !== null && inA1Range('cell', cell[0])) {
    const a = cell[0];
    if (rest.charAt(a.length) === ':') {
      const cell2 = A1_CELL.exec(rest.slice(a.length + 1));
      if (cell2 !== null && inA1Range('cell', cell2[0])) return { kind: 'cell', a, b: cell2[0], end: i + a.length + 1 + cell2[0].length };
    }
    return { kind: 'cell', a, b: null, end: i + a.length };
  }
  const col = A1_COL.exec(rest);
  if (col !== null && inA1Range('col', col[0]) && rest.charAt(col[0].length) === ':') {
    const col2 = A1_COL.exec(rest.slice(col[0].length + 1));
    if (col2 !== null && inA1Range('col', col2[0])) return { kind: 'col', a: col[0], b: col2[0], end: i + col[0].length + 1 + col2[0].length };
  }
  const row = A1_ROW.exec(rest);
  if (row !== null && inA1Range('row', row[0]) && rest.charAt(row[0].length) === ':') {
    const row2 = A1_ROW.exec(rest.slice(row[0].length + 1));
    if (row2 !== null && inA1Range('row', row2[0])) return { kind: 'row', a: row[0], b: row2[0], end: i + row[0].length + 1 + row2[0].length };
  }
  return null;
}

/** A quoted (`'My ''Q'' Sheet'`) or bare sheet name at `i`. */
function parseA1Name(f: string, i: number): { name: string; end: number; quoted: boolean } | null {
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
        return { name, end: j + 1, quoted: true };
      }
      name += f.charAt(j);
      j += 1;
    }
    return null;
  }
  if (isLetter(c) || c === '_') {
    let j = i + 1;
    while (j < f.length && isNameChar(f.charAt(j))) j += 1;
    return { name: f.slice(i, j), end: j, quoted: false };
  }
  return null;
}

/**
 * Finds a reference that starts at `i`, or returns `null`. A reference may not run into a name
 * or a call (`LOG10(`, `A1B`), as in §9.7. `'opaque'` marks a 3-D prefix or a `[`.
 */
function parseA1RefAt(f: string, i: number): A1Ref | 'opaque' | null {
  let sheet: string | null = null;
  let bodyStart = i;
  const p1 = parseA1Name(f, i);
  if (p1 !== null) {
    const next = f.charAt(p1.end);
    if (next === '!') {
      if (p1.quoted && (p1.name.includes('[') || p1.name.includes(':'))) return 'opaque';
      sheet = p1.name;
      bodyStart = p1.end + 1;
    } else if (next === ':') {
      const p2 = parseA1Name(f, p1.end + 1);
      if (p2 !== null && f.charAt(p2.end) === '!') return 'opaque'; // Sheet1:Sheet3!A1
    }
  }
  const body = parseA1Body(f, bodyStart);
  if (body === null) return null;
  const after = f.charAt(body.end);
  if (body.kind !== 'err' && (isNameChar(after) || after === '(' || after === '!' || after === '$')) return null;
  return { sheet, kind: body.kind, a: body.a, b: body.b, end: body.end };
}

const R1C1_LIKE = /^(?:[RC]|R\d*C\d*|R\d+|C\d+)$/i;

/**
 * A sheet name as it is written after `$` in an ODF reference. LibreOffice quotes every name that
 * is not a plain identifier, and also one that looks like a cell (`Q1`), a boolean (`TRUE`) or an
 * R1C1 address, or that holds a dot (measured on LibreOffice 26.8.3.1).
 */
function odfSheetName(name: string): string {
  const q = quoteSheetName(name);
  if (q.startsWith("'")) return q;
  return q.includes('.') || R1C1_LIKE.test(q) ? `'${q}'` : q;
}

/** An end such as `$A$1`, `A` or `3` in ODF: a `.` in front, upper-case letters. */
const odfEnd = (s: string): string => `.${s.toUpperCase()}`;

function odfReference(r: A1Ref): string {
  if (r.kind === 'err') return '#REF!';
  const prefix = r.sheet === null ? '' : `$${odfSheetName(r.sheet)}`;
  const second = r.b === null ? '' : `:${odfEnd(r.b)}`;
  return `[${prefix}${odfEnd(r.a)}${second}]`;
}

/**
 * Converts an Excel A1 formula (no leading `=`) to ODF syntax, without the `of:=` prefix (§14.6).
 * It is the inverse of {@link odfToA1}. A same-sheet reference is written `.A1`; a reference with
 * a sheet always gets an absolute sheet (`$Name.A1`), as Excel has no relative sheet references.
 * `,` becomes `;`. In an array `{1,2;3,4}`, `,` becomes `;` and `;` becomes `|`. A `,` inside
 * parentheses that are not a call is a union and becomes `~`. Functions of the known list get the
 * `COM.MICROSOFT.` namespace.
 *
 * A formula with a `[` or a 3-D prefix (`Sheet1:Sheet3!A1`) cannot be converted; the caller must
 * check `isShiftableFormula` (from `@open-docex/shared/sheet`) first. The intersection operator (a space between two references) is
 * not converted. `sheet` is the host sheet's name, kept for symmetry with `odfToA1`.
 */
export function a1ToOdf(a1: string, sheet: string): string {
  void sheet;
  let out = '';
  let braces = 0;
  /** `'call'` for the parentheses of a function, `'group'` for the others. */
  const parens: Array<'call' | 'group'> = [];
  let i = 0;
  while (i < a1.length) {
    const c = a1.charAt(i);
    if (c === '"') {
      const end = skipString(a1, i);
      out += a1.slice(i, end);
      i = end;
      continue;
    }
    if (c === '#') {
      const lit = errorLiteralAt(a1, i, SCAN_ERROR_LITERALS);
      if (lit === null) {
        out += c;
        i += 1;
      } else {
        out += lit;
        i += lit.length;
      }
      continue;
    }
    if (c === '{') {
      braces += 1;
      out += c;
      i += 1;
      continue;
    }
    if (c === '}') {
      braces = Math.max(0, braces - 1);
      out += c;
      i += 1;
      continue;
    }
    if (c === '(') {
      const prev = a1.charAt(i - 1);
      parens.push(i > 0 && isNameChar(prev) ? 'call' : 'group');
      out += c;
      i += 1;
      continue;
    }
    if (c === ')') {
      parens.pop();
      out += c;
      i += 1;
      continue;
    }
    if (c === ',') {
      out += braces > 0 ? ';' : parens[parens.length - 1] === 'group' ? '~' : ';';
      i += 1;
      continue;
    }
    if (c === ';' && braces > 0) {
      out += '|';
      i += 1;
      continue;
    }
    if (c === "'" || c === '$' || isLetter(c) || c === '_' || isDigit(c)) {
      const prev = i === 0 ? '' : a1.charAt(i - 1);
      const mayStart = i === 0 || !(isNameChar(prev) || prev === '$' || prev === "'");
      if (mayStart) {
        const ref = parseA1RefAt(a1, i);
        if (ref === 'opaque') {
          out += a1.slice(i);
          break;
        }
        if (ref !== null) {
          out += odfReference(ref);
          i = ref.end;
          continue;
        }
      }
      if (isLetter(c) || c === '_') {
        let j = i + 1;
        while (j < a1.length && isNameChar(a1.charAt(j))) j += 1;
        const name = a1.slice(i, j);
        const upper = name.toUpperCase();
        out += a1.charAt(j) === '(' && COM_MICROSOFT_FUNCTIONS.has(upper) ? `${COM_MICROSOFT_PREFIX}${upper}` : name;
        i = j;
        continue;
      }
      if (isDigit(c)) {
        // A number such as 1.5E+3: copy it whole.
        let j = i + 1;
        while (j < a1.length) {
          const d = a1.charAt(j);
          if (isDigit(d) || d === '.') j += 1;
          else if ((d === 'E' || d === 'e') && (isDigit(a1.charAt(j + 1)) || ((a1.charAt(j + 1) === '+' || a1.charAt(j + 1) === '-') && isDigit(a1.charAt(j + 2))))) j += 2;
          else break;
        }
        out += a1.slice(i, j);
        i = j;
        continue;
      }
    }
    out += c;
    i += 1;
  }
  return out;
}
