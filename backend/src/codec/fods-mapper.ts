/**
 * FodsMapper (LLD Part 2 §14.6; §0 PO-15, PO-19, PO-28, PO-29, R-15, R-18, S-14, S-43, S-55): maps
 * LibreOffice's flat ODS (`.fods`) to and from the workbook model of `@open-docex/shared/sheet`.
 *
 * - **import**: `XmlReader` streams the file. Styles and settings arrive as small trees, the body
 *   as events. Cells are collected row by row; repeated empty rows and columns are never expanded.
 *   Formulas go through `odfToA1`; a formula the converter cannot hold (a finding) or the shifter
 *   cannot adjust (`isShiftableFormula`) is dropped and its cached value is kept, as unsupported
 *   content of a text document is dropped (PO-13). The result passes
 *   `SheetOtType.deserializeSnapshot` (§14.1 step 6).
 * - **export**: writes `doc.fods`; LibreOffice converts it to xlsx or ods (§14.2). Unconvertible
 *   formulas and number formats are removed, as the project owner's "removed on save" rule says.
 *
 * Known limits of LibreOffice, measured on 26.8.3.1 and reported to the lead: it recalculates
 * formula cells when it loads a flat ODS (S-14), and a headless conversion neither reads nor writes
 * view settings, so frozen panes in `office:settings` do not survive a real conversion.
 *
 * @module
 */
import { createWriteStream } from 'node:fs';
import { once } from 'node:events';
import type { Writable } from 'node:stream';
import { newRandomId } from '@open-docex/shared/ids';
import type { UnsupportedFinding } from '@open-docex/shared/protocol';
import { isShiftableFormula, SheetOtType } from '@open-docex/shared/sheet';
import type { BorderStyle, Cell, CellErrorCode, CellValue, RangeRect, Style, Workbook } from '@open-docex/shared/sheet';
import { engineError } from '../errors/engine-error.js';
import type { ImportJobResult } from './codec-pool.js';
import type { CodecMapper } from './codec-thread.js';
import { a1ToOdf, odfToA1 } from './odf-formula.js';
import { formatLength, parseLengthPt } from './odf-units.js';
import { UnsupportedDetector, type SheetFindingId } from './unsupported-detector.js';
import { parseXmlFile, type XmlNode } from './xml-reader.js';

// ---------------------------------------------------------------------------------------------
// Limits and small helpers
// ---------------------------------------------------------------------------------------------

type Attrs = Record<string, string>;

/** `rowCount = max(lastUsedRow + 1, 1000)` and `colCount = max(lastUsedCol + 1, 26)` (§14.6, LLD choice). */
const MIN_ROWS = 1000;
const MIN_COLS = 26;
const MAX_ROWS = 1_048_576;
const MAX_COLS = 16_384;
const MAX_FORMULA = 8192;
/** Most sheets and most populated cells one import accepts (resource caps, HLD §14). */
const MAX_SHEETS = 1024;
const MAX_CELLS = 2_000_000;
/**
 * An empty cell that only carries a style is kept only when it covers at most this many cells (its columns repeated times
 * its rows repeated). A larger block is column or row formatting, which the model has no place for (L-17).
 */
const MAX_STYLED_EMPTY = 256;
/** A column group at least this wide is "the rest of the sheet": its width is the default. */
const DEFAULT_COLUMN_GROUP = 64;
/** LibreOffice's own default column width, 2.258 cm, used when no group is wide enough to be the default. */
const LO_DEFAULT_COLUMN_WIDTH_PT = 64;

const ERROR_CODES: ReadonlySet<string> = new Set<CellErrorCode>(['#NULL!', '#DIV/0!', '#VALUE!', '#REF!', '#NAME?', '#NUM!', '#N/A']);
/** The `text_style` font-family rule of the text schema (§8.1), which §9.3 reuses for styles. */
const FONT_FAMILY_RE = /^[\p{L}\p{N} _.\-()&+]{1,64}$/u;
const COLOR_RE = /^#[0-9a-fA-F]{6}$/;

const fail = (message: string, cause?: unknown): Error =>
  engineError('CONVERSION_FAILED', { message, ...(cause === undefined ? {} : { cause }) });

/**
 * Snaps a length to 1/4 pt. LibreOffice keeps widths and heights in its own units and writes them
 * back as cm with 3 decimals, so a length drifts by a few hundredths of a point per pass. A value
 * on this grid survives export and re-import (the same rule as the text mapper, S-44).
 */
const snap = (n: number): number => Math.round(n * 4) / 4;
const clamp = (n: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, n));

/** A positive integer attribute such as `table:number-rows-repeated`; anything else is 1. */
function repeat(v: string | undefined): number {
  if (v === undefined) return 1;
  const n = Number(v);
  return Number.isInteger(n) && n >= 1 ? n : 1;
}

/** A length attribute in pt, or `null` when it is missing or has no usable unit. */
function lengthPt(v: string | undefined): number | null {
  if (v === undefined) return null;
  try {
    return parseLengthPt(v);
  } catch {
    return null;
  }
}

function stripQuotes(v: string): string {
  const first = v.split(',')[0] ?? v;
  return first.trim().replace(/^['"]+|['"]+$/g, '').trim();
}

const XML_BAD = /[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]/g;

/** Escapes text and attribute values and strips characters XML cannot hold. */
function esc(s: string): string {
  return s.replace(XML_BAD, '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

const copyCell = (c: Cell): Cell => {
  const out: Cell = {};
  if (c.v !== undefined) out.v = typeof c.v === 'object' ? { e: c.v.e } : c.v;
  if (c.f !== undefined) out.f = c.f;
  if (c.s !== undefined) out.s = c.s;
  return out;
};

// ---------------------------------------------------------------------------------------------
// Number formats: ODF data styles <-> Excel format codes (§14.6 "→ an Excel format code")
// ---------------------------------------------------------------------------------------------

/** Language, country and the hexadecimal LCID Excel writes in `[$sym-LCID]`. */
const LCIDS: ReadonlyArray<readonly [lang: string, country: string, lcid: string]> = [
  ['en', 'US', '409'], ['en', 'GB', '809'], ['en', 'AU', 'c09'], ['en', 'CA', '1009'], ['en', 'IN', '4009'],
  ['en', 'IE', '1809'], ['en', 'NZ', '1409'], ['en', 'ZA', '1c09'], ['de', 'DE', '407'], ['de', 'AT', 'c07'],
  ['de', 'CH', '807'], ['fr', 'FR', '40c'], ['fr', 'CA', 'c0c'], ['fr', 'CH', '100c'], ['es', 'ES', 'c0a'],
  ['es', 'MX', '80a'], ['it', 'IT', '410'], ['pt', 'BR', '416'], ['pt', 'PT', '816'], ['nl', 'NL', '413'],
  ['ja', 'JP', '411'], ['zh', 'CN', '804'], ['ko', 'KR', '412'], ['ru', 'RU', '419'], ['sv', 'SE', '41d'],
  ['da', 'DK', '406'], ['nb', 'NO', '414'], ['fi', 'FI', '40b'], ['pl', 'PL', '415'], ['tr', 'TR', '41f'],
];

/** Characters Excel accepts in a format code without quotes. */
const SAFE_LITERAL = new Set(['-', '+', '/', '(', ')', ':', '$', ' ', '!', '^', '&', "'", '~', '{', '}', '<', '>', '=']);

/** A literal text as an Excel format code fragment. */
function excelLiteral(text: string): string {
  let out = '';
  let quoted = '';
  const flush = (): void => {
    if (quoted !== '') {
      out += `"${quoted}"`;
      quoted = '';
    }
  };
  for (const ch of text) {
    if (SAFE_LITERAL.has(ch)) {
      flush();
      out += ch;
    } else if (ch === '"') {
      flush();
      out += '\\"';
    } else quoted += ch;
  }
  flush();
  return out;
}

/** `number:number` as an Excel code, `'General'` when it only says "as many digits as needed", or `null`. */
function numberCode(a: Attrs): string | null {
  if (a['number:decimal-replacement'] !== undefined) return null;
  const grouping = a['number:grouping'] === 'true';
  const mi = a['number:min-integer-digits'] === undefined ? 1 : Number(a['number:min-integer-digits']);
  const factor = a['number:display-factor'];
  let scale = '';
  if (factor !== undefined && factor !== '1') {
    if (factor === '1000') scale = ',';
    else if (factor === '1000000') scale = ',,';
    else return null;
  }
  if (!Number.isInteger(mi) || mi < 0 || mi > 20) return null;
  const dpRaw = a['number:decimal-places'];
  if (dpRaw === undefined && !grouping && mi <= 1 && scale === '') return 'General';
  const dp = dpRaw === undefined ? 10 : Number(dpRaw);
  if (!Number.isInteger(dp) || dp < 0 || dp > 30) return null;
  const mdpRaw = a['number:min-decimal-places'];
  const mdp = mdpRaw === undefined ? (dpRaw === undefined ? 0 : dp) : Number(mdpRaw);
  if (!Number.isInteger(mdp) || mdp < 0 || mdp > dp) return null;
  const digits = mi > 0 ? '0'.repeat(mi) : '#';
  const int = grouping ? `#,${'#'.repeat(Math.max(0, 3 - Math.max(mi, 1)))}${digits}` : digits;
  const frac = dp > 0 ? `.${'0'.repeat(mdp)}${'#'.repeat(dp - mdp)}` : '';
  return `${int}${frac}${scale}`;
}

const longStyle = (a: Attrs): boolean => a['number:style'] === 'long';

/** The Excel code for an ODF data style, `{ code: null }` for "no format", or `null` when it cannot be mapped. */
function dataStyleToExcel(style: XmlNode): { code: string | null } | null {
  if (style.name === 'number:boolean-style') return { code: null };
  const isPercent = style.name === 'number:percentage-style';
  let out = '';
  let sawPercent = false;
  for (const c of style.children) {
    const a = c.attrs;
    switch (c.name) {
      case 'style:map':
        return null;
      case 'style:text-properties':
        if (Object.keys(a).length > 0) return null; // a colour such as [Red]
        break;
      case 'number:text':
        if (isPercent && c.text.trim() === '%') {
          out += '%';
          sawPercent = true;
        } else out += excelLiteral(c.text);
        break;
      case 'number:text-content':
        out += '@';
        break;
      case 'number:number': {
        const code = numberCode(a);
        if (code === null) return null;
        out += code;
        break;
      }
      case 'number:scientific-number': {
        const base = numberCode({ ...a, 'number:grouping': a['number:grouping'] ?? 'false' });
        if (base === null || base === 'General') return null;
        const exp = Number(a['number:min-exponent-digits'] ?? '1');
        if (!Number.isInteger(exp) || exp < 1 || exp > 10) return null;
        out += `${base}E${a['number:forced-exponent-sign'] === 'false' ? '-' : '+'}${'0'.repeat(exp)}`;
        break;
      }
      case 'number:fraction': {
        const mi = Number(a['number:min-integer-digits'] ?? '0');
        const num = Math.max(1, Number(a['number:min-numerator-digits'] ?? '1'));
        const den = a['number:denominator-value'];
        const dd = Math.max(1, Number(a['number:min-denominator-digits'] ?? '1'));
        if (![mi, num, dd].every((n) => Number.isInteger(n) && n >= 0 && n <= 10)) return null;
        out += `${mi > 0 ? '# ' : ''}${'?'.repeat(num)}/${den !== undefined && /^\d+$/.test(den) ? den : '?'.repeat(dd)}`;
        break;
      }
      case 'number:currency-symbol': {
        const sym = c.text.trim();
        if (sym === '') return null;
        const lcid = LCIDS.find(([l, k]) => l === a['number:language'] && k === a['number:country'])?.[2];
        out += lcid === undefined ? `[$${sym}]` : `[$${sym}-${lcid}]`;
        break;
      }
      case 'number:year':
        out += longStyle(a) ? 'yyyy' : 'yy';
        break;
      case 'number:month':
        out += a['number:textual'] === 'true' ? (longStyle(a) ? 'mmmm' : 'mmm') : longStyle(a) ? 'mm' : 'm';
        break;
      case 'number:day':
        out += longStyle(a) ? 'dd' : 'd';
        break;
      case 'number:day-of-week':
        out += longStyle(a) ? 'dddd' : 'ddd';
        break;
      case 'number:hours':
        out += a['number:truncate-on-overflow'] === 'false' ? (longStyle(a) ? '[hh]' : '[h]') : longStyle(a) ? 'hh' : 'h';
        break;
      case 'number:minutes':
        out += a['number:truncate-on-overflow'] === 'false' ? (longStyle(a) ? '[mm]' : '[m]') : longStyle(a) ? 'mm' : 'm';
        break;
      case 'number:seconds': {
        const dec = Number(a['number:decimal-places'] ?? '0');
        if (!Number.isInteger(dec) || dec < 0 || dec > 9) return null;
        const s = a['number:truncate-on-overflow'] === 'false' ? (longStyle(a) ? '[ss]' : '[s]') : longStyle(a) ? 'ss' : 's';
        out += dec > 0 ? `${s}.${'0'.repeat(dec)}` : s;
        break;
      }
      case 'number:am-pm':
        out += 'AM/PM';
        break;
      default:
        return null; // week-of-year, quarter, era, fill characters, extensions
    }
  }
  if (isPercent && !sawPercent) return null;
  if (out === '' || out === 'General') return { code: null };
  return { code: out };
}

/** A part of a tokenized Excel format code. */
type FmtPart =
  | { t: 'lit'; s: string }
  | { t: 'num'; grouping: boolean; minInt: number; dec: number; minDec: number; scale: number }
  | { t: 'sci'; exp: number; sign: boolean }
  | { t: 'pct' }
  | { t: 'cur'; sym: string; lcid: string }
  | { t: 'frac'; intDigits: boolean; num: number; den: number | null; denDigits: number }
  | { t: 'dt'; k: 'y' | 'm' | 'mo' | 'mi' | 'd' | 'dow' | 'h' | 's' | 'ap'; n: number; elapsed: boolean; dec: number }
  | { t: 'text' };

/** Tokenizes a single-section Excel format code. Returns `null` for anything it cannot map. */
function tokenizeExcel(code: string): FmtPart[] | null {
  const parts: FmtPart[] = [];
  const pushLit = (s: string): void => {
    const last = parts[parts.length - 1];
    if (last?.t === 'lit') last.s += s;
    else parts.push({ t: 'lit', s });
  };
  let i = 0;
  while (i < code.length) {
    const c = code.charAt(i);
    const rest = code.slice(i);
    if (c === ';') return null; // several sections need conditions and colours
    if (c === '"') {
      const j = code.indexOf('"', i + 1);
      if (j < 0) return null;
      pushLit(code.slice(i + 1, j));
      i = j + 1;
      continue;
    }
    if (c === '\\') {
      if (i + 1 >= code.length) return null;
      pushLit(code.charAt(i + 1));
      i += 2;
      continue;
    }
    if (c === '_') {
      pushLit(' ');
      i += 2;
      continue;
    }
    if (c === '*') {
      i += 2;
      continue;
    }
    if (c === '[') {
      const j = code.indexOf(']', i);
      if (j < 0) return null;
      const inner = code.slice(i + 1, j);
      const cur = /^\$([^-\]]*)(?:-([0-9A-Fa-f]+))?$/.exec(inner);
      if (cur !== null) {
        if ((cur[1] ?? '') !== '') parts.push({ t: 'cur', sym: cur[1] ?? '', lcid: (cur[2] ?? '').toLowerCase() });
        i = j + 1;
        continue;
      }
      const el = /^(?:h+|m+|s+)$/i.exec(inner);
      if (el === null) return null; // a colour or a condition
      const ch = inner.charAt(0).toLowerCase();
      parts.push({ t: 'dt', k: ch === 'h' ? 'h' : ch === 'm' ? 'mi' : 's', n: inner.length, elapsed: true, dec: 0 });
      i = j + 1;
      continue;
    }
    if (c === '@') {
      parts.push({ t: 'text' });
      i += 1;
      continue;
    }
    if (c === '%') {
      parts.push({ t: 'pct' });
      i += 1;
      continue;
    }
    const fr = /^(?:(#|0) )?(\?+)\/(\?+|\d+)/.exec(rest);
    if (fr !== null) {
      const den = fr[3] ?? '';
      parts.push({ t: 'frac', intDigits: fr[1] !== undefined, num: (fr[2] ?? '').length, den: /^\d+$/.test(den) ? Number(den) : null, denDigits: den.length });
      i += fr[0].length;
      continue;
    }
    const nm = /^(?:[#0]+(?:,[#0]+)*(?:\.[#0]*)?|\.[#0]+),*/.exec(rest);
    if (nm !== null) {
      const text = nm[0];
      const core = text.replace(/,+$/, '');
      const scale = text.length - core.length;
      const dot = core.indexOf('.');
      const intPart = dot < 0 ? core : core.slice(0, dot);
      const fracPart = dot < 0 ? '' : core.slice(dot + 1);
      const intDigits = intPart.replace(/,/g, '');
      if (!/^#*0*$/.test(intDigits) || !/^0*#*$/.test(fracPart)) return null;
      parts.push({
        t: 'num',
        grouping: intPart.includes(','),
        minInt: intDigits.split('0').length - 1,
        dec: fracPart.length,
        minDec: fracPart.split('0').length - 1,
        scale,
      });
      i += text.length;
      const sci = /^[Ee]([+-])(0+)/.exec(code.slice(i));
      if (sci !== null) {
        parts.push({ t: 'sci', exp: (sci[2] ?? '').length, sign: sci[1] === '+' });
        i += sci[0].length;
      }
      continue;
    }
    const lower = c.toLowerCase();
    if (lower === 'y' || lower === 'm' || lower === 'd' || lower === 'h' || lower === 's') {
      let j = i;
      while (j < code.length && code.charAt(j).toLowerCase() === lower) j += 1;
      const n = j - i;
      if (lower === 'y') {
        if (n > 4) return null;
        parts.push({ t: 'dt', k: 'y', n: n <= 2 ? 2 : 4, elapsed: false, dec: 0 });
      } else if (lower === 'm') {
        if (n > 4) return null;
        parts.push({ t: 'dt', k: 'm', n, elapsed: false, dec: 0 });
      } else if (lower === 'd') {
        if (n > 4) return null;
        parts.push({ t: 'dt', k: n >= 3 ? 'dow' : 'd', n: n === 4 ? 2 : n === 3 ? 1 : n, elapsed: false, dec: 0 });
      } else if (lower === 'h') {
        if (n > 2) return null;
        parts.push({ t: 'dt', k: 'h', n, elapsed: false, dec: 0 });
      } else {
        if (n > 2) return null;
        let dec = 0;
        const d = /^\.(0+)/.exec(code.slice(j));
        if (d !== null) {
          dec = (d[1] ?? '').length;
          j += d[0].length;
        }
        parts.push({ t: 'dt', k: 's', n, elapsed: false, dec });
      }
      i = j;
      continue;
    }
    const ap = /^(?:AM\/PM|A\/P)/i.exec(rest);
    if (ap !== null) {
      parts.push({ t: 'dt', k: 'ap', n: 0, elapsed: false, dec: 0 });
      i += ap[0].length;
      continue;
    }
    if (SAFE_LITERAL.has(c) || c === '.' || c === ',') {
      pushLit(c);
      i += 1;
      continue;
    }
    return null;
  }
  return parts;
}

/** The ODF data style element for an Excel format code, or `null` when it cannot be mapped (General included). */
function excelToDataStyle(code: string, name: string): string | null {
  const trimmed = code.trim();
  if (trimmed === '' || trimmed.toLowerCase() === 'general') return null;
  const parts = tokenizeExcel(code);
  if (parts === null || parts.length === 0) return null;
  // Excel reads `m` as minutes right after hours or right before seconds, and as the month otherwise.
  parts.forEach((p, idx) => {
    if (p.t !== 'dt' || p.k !== 'm') return;
    const meaningful = parts.map((q, k) => [q, k] as const).filter(([q]) => q.t !== 'lit');
    const pos = meaningful.findIndex(([, k]) => k === idx);
    const prev = meaningful[pos - 1]?.[0];
    const next = meaningful[pos + 1]?.[0];
    p.k = (prev?.t === 'dt' && prev.k === 'h') || (next?.t === 'dt' && next.k === 's') ? 'mi' : 'mo';
  });
  const hasDate = parts.some((p) => p.t === 'dt' && (p.k === 'y' || p.k === 'mo' || p.k === 'd' || p.k === 'dow'));
  const hasTime = parts.some((p) => p.t === 'dt' && (p.k === 'h' || p.k === 'mi' || p.k === 's' || p.k === 'ap'));
  const hasNum = parts.some((p) => p.t === 'num' || p.t === 'sci' || p.t === 'pct' || p.t === 'cur' || p.t === 'frac');
  const hasText = parts.some((p) => p.t === 'text');
  if (((hasDate || hasTime) && (hasNum || hasText)) || (hasText && hasNum)) return null;
  // One number, one percent sign and one currency symbol at most, and not a number next to a fraction.
  const count = (t: FmtPart['t']): number => parts.filter((p) => p.t === t).length;
  if (count('num') + count('frac') > 1 || count('pct') > 1 || count('cur') > 1) return null;
  const text = (s: string): string => `<number:text>${esc(s)}</number:text>`;
  let kids = '';
  let root: string;
  if (hasText) {
    root = 'text-style';
    for (const p of parts) kids += p.t === 'text' ? '<number:text-content/>' : p.t === 'lit' ? text(p.s) : '';
  } else if (hasDate || hasTime) {
    root = hasDate ? 'date-style' : 'time-style';
    for (const p of parts) {
      if (p.t === 'lit') kids += text(p.s);
      else if (p.t === 'dt') {
        const lng = p.n >= 2 ? ' number:style="long"' : '';
        const trunc = p.elapsed ? ' number:truncate-on-overflow="false"' : '';
        if (p.k === 'y') kids += `<number:year${p.n === 4 ? ' number:style="long"' : ''}/>`;
        else if (p.k === 'mo') kids += p.n >= 3 ? `<number:month number:textual="true"${p.n === 4 ? ' number:style="long"' : ''}/>` : `<number:month${lng}/>`;
        else if (p.k === 'd') kids += `<number:day${lng}/>`;
        else if (p.k === 'dow') kids += `<number:day-of-week${p.n === 2 ? ' number:style="long"' : ''}/>`;
        else if (p.k === 'h') kids += `<number:hours${lng}${trunc}/>`;
        else if (p.k === 'mi') kids += `<number:minutes${lng}${trunc}/>`;
        else if (p.k === 's') kids += `<number:seconds${lng}${trunc}${p.dec > 0 ? ` number:decimal-places="${String(p.dec)}"` : ''}/>`;
        else if (p.k === 'ap') kids += '<number:am-pm/>';
        else return null;
      } else return null;
    }
  } else {
    root = parts.some((p) => p.t === 'pct') ? 'percentage-style' : parts.some((p) => p.t === 'cur') ? 'currency-style' : 'number-style';
    for (let k = 0; k < parts.length; k += 1) {
      const p = parts[k];
      if (p === undefined) continue;
      if (p.t === 'lit') kids += text(p.s);
      else if (p.t === 'pct') kids += text('%');
      else if (p.t === 'cur') {
        const loc = LCIDS.find(([, , id]) => id === p.lcid);
        kids += `<number:currency-symbol${loc === undefined ? '' : ` number:language="${loc[0]}" number:country="${loc[1]}"`}>${esc(p.sym)}</number:currency-symbol>`;
      } else if (p.t === 'frac') {
        kids += `<number:fraction number:min-integer-digits="${p.intDigits ? '1' : '0'}" number:min-numerator-digits="${String(p.num)}"${p.den === null ? ` number:min-denominator-digits="${String(p.denDigits)}"` : ` number:denominator-value="${String(p.den)}"`}/>`;
      } else if (p.t === 'num') {
        const next = parts[k + 1];
        const attrs =
          (p.dec > 0 ? ` number:decimal-places="${String(p.dec)}"` : ' number:decimal-places="0"') +
          (p.minDec < p.dec ? ` number:min-decimal-places="${String(p.minDec)}"` : '') +
          ` number:min-integer-digits="${String(p.minInt)}"` +
          (p.grouping ? ' number:grouping="true"' : '') +
          (p.scale > 0 ? ` number:display-factor="${String(1000 ** p.scale)}"` : '');
        if (next?.t === 'sci') {
          kids += `<number:scientific-number${attrs} number:min-exponent-digits="${String(next.exp)}"${next.sign ? ' number:forced-exponent-sign="true"' : ''}/>`;
          k += 1;
        } else kids += `<number:number${attrs}/>`;
      } else return null;
    }
  }
  return `<number:${root} style:name="${name}">${kids}</number:${root}>`;
}

// ---------------------------------------------------------------------------------------------
// Dates and times (§14.6: "an Excel serial number, days since 1899-12-30")
// ---------------------------------------------------------------------------------------------

const DAY_SECONDS = 86_400;
const EPOCH_1899 = ((): number => {
  const d = new Date(0);
  d.setUTCFullYear(1899, 11, 30);
  return d.getTime() / 1000;
})();

/** `2024-03-15` or `2024-03-15T13:30:00(.5)` as an Excel serial number, or `null`. */
function dateSerial(v: string | undefined): number | null {
  if (v === undefined) return null;
  const m = /^(-?\d{4,})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2}):(\d{2})(?:\.(\d+))?)?(?:Z|[+-]\d{2}:\d{2})?$/.exec(v.trim());
  if (m === null) return null;
  const d = new Date(0);
  d.setUTCFullYear(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  const days = Math.round((d.getTime() / 1000 - EPOCH_1899) / DAY_SECONDS);
  const secs = Number(m[4] ?? '0') * 3600 + Number(m[5] ?? '0') * 60 + Number(m[6] ?? '0') + (m[7] === undefined ? 0 : Number(`0.${m[7]}`));
  const serial = (days * DAY_SECONDS + secs) / DAY_SECONDS;
  return Number.isFinite(serial) ? serial : null;
}

/** `PT13H30M00S` (an ISO 8601 duration, days allowed) as a fraction of a day, or `null`. */
function timeSerial(v: string | undefined): number | null {
  if (v === undefined) return null;
  const m = /^(-)?P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+(?:\.\d+)?)S)?)?$/.exec(v.trim());
  if (m === null) return null;
  const secs = Number(m[2] ?? '0') * DAY_SECONDS + Number(m[3] ?? '0') * 3600 + Number(m[4] ?? '0') * 60 + Number(m[5] ?? '0');
  const serial = (m[1] === undefined ? secs : -secs) / DAY_SECONDS;
  return Number.isFinite(serial) ? serial : null;
}

// ---------------------------------------------------------------------------------------------
// Styles (read): ODF cell style -> model Style through defineStyle ids (§14.6)
// ---------------------------------------------------------------------------------------------

interface CellStyleDef {
  name: string;
  parent: string | undefined;
  dataStyle: string | undefined;
  cell: Attrs;
  para: Attrs;
  text: Attrs;
  hasMap: boolean;
}

/** The styles of one flat ODS: cell styles, data styles, column, row and table styles, fonts. */
class StyleBook {
  readonly cellStyles = new Map<string, CellStyleDef>();
  defaultCell: CellStyleDef | undefined;
  readonly dataStyles = new Map<string, XmlNode>();
  readonly hiddenTables = new Set<string>();
  readonly colWidth = new Map<string, number>();
  readonly rowStyle = new Map<string, { height: number | null; optimal: boolean }>();
  readonly fonts = new Map<string, string>();

  /** Adds `office:font-face-decls`, `office:styles` or `office:automatic-styles`. */
  add(tree: XmlNode): void {
    for (const c of tree.children) {
      if (c.name === 'style:font-face') {
        const name = c.attrs['style:name'];
        if (name !== undefined) this.fonts.set(name, stripQuotes(c.attrs['svg:font-family'] ?? name));
      } else if (c.name === 'style:default-style' || c.name === 'style:style') {
        this.#addStyle(c);
      } else if (c.name.startsWith('number:') && c.name.endsWith('-style')) {
        const name = c.attrs['style:name'];
        if (name !== undefined) this.dataStyles.set(name, c);
      }
    }
  }

  #addStyle(c: XmlNode): void {
    const family = c.attrs['style:family'];
    const name = c.attrs['style:name'] ?? '';
    const props = (n: string): Attrs => Object.assign({}, ...c.children.filter((p) => p.name === n).map((p) => p.attrs)) as Attrs;
    if (family === 'table-cell') {
      const def: CellStyleDef = {
        name,
        parent: c.attrs['style:parent-style-name'],
        dataStyle: c.attrs['style:data-style-name'],
        cell: props('style:table-cell-properties'),
        para: props('style:paragraph-properties'),
        text: props('style:text-properties'),
        hasMap: c.children.some((p) => p.name === 'style:map'),
      };
      if (c.name === 'style:default-style') this.defaultCell = def;
      else this.cellStyles.set(name, def);
    } else if (c.name === 'style:style' && family === 'table-column') {
      const w = lengthPt(props('style:table-column-properties')['style:column-width']);
      if (w !== null) this.colWidth.set(name, w);
    } else if (c.name === 'style:style' && family === 'table-row') {
      const p = props('style:table-row-properties');
      this.rowStyle.set(name, { height: lengthPt(p['style:row-height']), optimal: p['style:use-optimal-row-height'] === 'true' });
    } else if (c.name === 'style:style' && family === 'table') {
      if (props('style:table-properties')['table:display'] === 'false') this.hiddenTables.add(name);
    }
  }
}

interface TextInfo {
  family: string | undefined;
  size: number | undefined;
  bold: boolean;
  italic: boolean;
  underline: boolean;
  strike: boolean;
  color: string | undefined;
}

function textInfo(t: Attrs, fonts: ReadonlyMap<string, string>): TextInfo {
  const weight = t['fo:font-weight'];
  const fam = t['fo:font-family'] !== undefined ? stripQuotes(t['fo:font-family']) : t['style:font-name'] !== undefined ? (fonts.get(t['style:font-name']) ?? stripQuotes(t['style:font-name'])) : undefined;
  const size = lengthPt(t['fo:font-size']);
  const color = t['fo:color'];
  return {
    family: fam !== undefined && FONT_FAMILY_RE.test(fam) ? fam : undefined,
    size: size !== null && size >= 1 && size <= 409 ? snap(size) : undefined,
    bold: weight !== undefined && (weight === 'bold' || (/^\d+$/.test(weight) && Number(weight) >= 600)),
    italic: t['fo:font-style'] === 'italic' || t['fo:font-style'] === 'oblique',
    underline: t['style:text-underline-style'] !== undefined && t['style:text-underline-style'] !== 'none',
    strike: t['style:text-line-through-style'] !== undefined && t['style:text-line-through-style'] !== 'none',
    color: color !== undefined && COLOR_RE.test(color) ? color.toLowerCase() : undefined,
  };
}

/** `0.74pt solid #000000` as a model border, or `null` for none. */
function parseBorder(v: string | undefined): { style: BorderStyle; color: string } | null {
  if (v === undefined) return null;
  const tokens = v.trim().split(/\s+/);
  if (tokens.length === 0 || tokens[0] === 'none' || tokens[0] === 'hidden') return null;
  let width: number | null = null;
  let line = 'solid';
  let color = '#000000';
  for (const t of tokens) {
    if (COLOR_RE.test(t)) color = t.toLowerCase();
    else if (/^[+-]?[\d.]+[a-z]+$/.test(t)) width = lengthPt(t);
    else if (/^[a-z-]+$/.test(t)) line = t;
  }
  if (line === 'none' || line === 'hidden') return null;
  let style: BorderStyle;
  if (line === 'double') style = 'double';
  else if (line === 'dotted') style = 'dotted';
  else if (line === 'dashed' || line === 'fine-dashed' || line === 'dash-dot' || line === 'dot-dash') style = 'dashed';
  else if (width !== null && width >= 2.1) style = 'thick';
  else if (width !== null && width >= 1.25) style = 'medium';
  else style = 'thin';
  return { style, color };
}

interface MergedStyle {
  cell: Attrs;
  para: Attrs;
  text: Attrs;
  dataStyle: string | undefined;
  maps: string[];
}

/** Resolves ODF cell styles to model styles, registering each distinct one under a random id. */
class StyleResolver {
  readonly #byName = new Map<string, string | undefined>();
  readonly #byKey = new Map<string, string>();
  readonly #reportedFormats = new Set<string>();
  /** How many used cell styles hold a `style:map` (a conditional style). */
  conditionalStyles = 0;
  #baseStyle: MergedStyle | undefined;

  constructor(
    private readonly book: StyleBook,
    private readonly styles: Record<string, Style>,
    private readonly detector: UnsupportedDetector,
  ) {}

  /** The document's default cell style, resolved once the styles have been read. */
  get #base(): MergedStyle {
    this.#baseStyle ??= this.#merged('Default');
    return this.#baseStyle;
  }

  #merged(name: string | undefined): MergedStyle {
    const chain: CellStyleDef[] = [];
    const seen = new Set<string>();
    let cur = name === undefined ? undefined : this.book.cellStyles.get(name);
    while (cur !== undefined && !seen.has(cur.name) && chain.length < 32) {
      seen.add(cur.name);
      chain.unshift(cur);
      cur = cur.parent === undefined ? undefined : this.book.cellStyles.get(cur.parent);
    }
    if (this.book.defaultCell !== undefined) chain.unshift(this.book.defaultCell);
    const m: MergedStyle = { cell: {}, para: {}, text: {}, dataStyle: undefined, maps: [] };
    for (const d of chain) {
      // The default style of LibreOffice's xlsx import has `fo:wrap-option="wrap"`, which no cell shows as wrapped text in Excel.
      const cellProps: Attrs = { ...d.cell };
      if (d === this.book.defaultCell) delete cellProps['fo:wrap-option'];
      // A style that names the font in one spelling replaces the other spelling it inherits, and a border
      // shorthand replaces the inherited sides.
      if ('style:font-name' in d.text && !('fo:font-family' in d.text)) delete m.text['fo:font-family'];
      if ('fo:font-family' in d.text && !('style:font-name' in d.text)) delete m.text['style:font-name'];
      if ('fo:border' in d.cell) for (const side of ['top', 'right', 'bottom', 'left']) delete m.cell[`fo:border-${side}`];
      Object.assign(m.cell, cellProps);
      Object.assign(m.para, d.para);
      Object.assign(m.text, d.text);
      if (d.dataStyle !== undefined) m.dataStyle = d.dataStyle;
      if (d.hasMap) m.maps.push(d.name);
    }
    return m;
  }

  /** Whether the cell style shows its number as TRUE or FALSE (LibreOffice reads a `FALSE()` result as 0 with this format). */
  hasBooleanFormat(name: string | undefined): boolean {
    const data = name === undefined ? undefined : this.#merged(name).dataStyle;
    return data !== undefined && this.book.dataStyles.get(data)?.name === 'number:boolean-style';
  }

  /** The model style id for an ODF cell style name, or `undefined` when the style adds nothing. */
  idFor(name: string | undefined): string | undefined {
    if (name === undefined) return undefined;
    if (this.#byName.has(name)) return this.#byName.get(name);
    const m = this.#merged(name);
    if (m.maps.length > 0) this.conditionalStyles += 1;
    const style = this.#toStyle(m);
    let id: string | undefined;
    if (style !== null) {
      const key = JSON.stringify(style);
      id = this.#byKey.get(key);
      if (id === undefined) {
        id = newRandomId();
        this.#byKey.set(key, id);
        this.styles[id] = style;
      }
    }
    this.#byName.set(name, id);
    return id;
  }

  /**
   * The id of `id`'s style with `numFmt` added, when it has no number format. A date or time cell
   * without a date format would show its serial number (§14.6: "plus a date number format").
   */
  withDefaultNumFmt(id: string | undefined, numFmt: string): string {
    const base: Style = id === undefined ? {} : (this.styles[id] ?? {});
    if (base.numFmt !== undefined && id !== undefined) return id;
    const style: Style = { ...base, numFmt };
    const key = JSON.stringify(style);
    let out = this.#byKey.get(key);
    if (out === undefined) {
      out = newRandomId();
      this.#byKey.set(key, out);
      this.styles[out] = style;
    }
    return out;
  }

  /** Every property of a merged style, whether or not it differs from the default style. */
  #raw(m: MergedStyle, report: boolean): Style {
    const t = textInfo(m.text, this.book.fonts);
    const out: Style = {};
    const font: NonNullable<Style['font']> = { bold: t.bold, italic: t.italic, underline: t.underline, strike: t.strike };
    if (t.family !== undefined) font.family = t.family;
    if (t.size !== undefined) font.size = t.size;
    if (t.color !== undefined) font.color = t.color;
    out.font = font;

    const bg = m.cell['fo:background-color'];
    if (bg !== undefined && COLOR_RE.test(bg)) out.fill = { color: bg.toLowerCase() };

    const border: NonNullable<Style['border']> = {};
    for (const side of ['top', 'right', 'bottom', 'left'] as const) {
      const line = parseBorder(m.cell[`fo:border-${side}`] ?? m.cell['fo:border']);
      if (line !== null) border[side] = line;
    }
    if (Object.keys(border).length > 0) out.border = border;

    const align: NonNullable<Style['align']> = { v: 'bottom', wrap: m.cell['fo:wrap-option'] === 'wrap' };
    const ta = m.para['fo:text-align'];
    if (ta !== undefined && m.cell['style:text-align-source'] !== 'value-type') {
      if (ta === 'start' || ta === 'left') align.h = 'left';
      else if (ta === 'end' || ta === 'right') align.h = 'right';
      else if (ta === 'center' || ta === 'justify') align.h = ta;
    }
    const va = m.cell['style:vertical-align'];
    if (va === 'top' || va === 'middle' || va === 'bottom') align.v = va;
    out.align = align;

    if (m.dataStyle !== undefined) {
      const node = this.book.dataStyles.get(m.dataStyle);
      if (node !== undefined) {
        const f = dataStyleToExcel(node);
        if (f === null) {
          if (report && !this.#reportedFormats.has(m.dataStyle)) {
            this.#reportedFormats.add(m.dataStyle);
            this.detector.report('number-format', 1, node.name);
          }
        } else if (f.code !== null && f.code.length <= 255) out.numFmt = f.code;
      }
    }
    return out;
  }

  /** What a cell style adds to the document's default cell style, or `null` when it adds nothing. */
  #toStyle(m: MergedStyle): Style | null {
    const s = this.#raw(m, true);
    const b = this.#raw(this.#base, false);
    const out: Style = {};
    const font: NonNullable<Style['font']> = {};
    const bf = b.font ?? {};
    const sf = s.font ?? {};
    if (sf.family !== undefined && sf.family !== bf.family) font.family = sf.family;
    if (sf.size !== undefined && sf.size !== bf.size) font.size = sf.size;
    if (sf.bold !== bf.bold && sf.bold !== undefined) font.bold = sf.bold;
    if (sf.italic !== bf.italic && sf.italic !== undefined) font.italic = sf.italic;
    if (sf.underline !== bf.underline && sf.underline !== undefined) font.underline = sf.underline;
    if (sf.strike !== bf.strike && sf.strike !== undefined) font.strike = sf.strike;
    if (sf.color !== undefined && sf.color !== bf.color) font.color = sf.color;
    if (Object.keys(font).length > 0) out.font = font;
    if (s.fill !== undefined && s.fill.color !== b.fill?.color) out.fill = s.fill;
    const border: NonNullable<Style['border']> = {};
    for (const side of ['top', 'right', 'bottom', 'left'] as const) {
      const line = s.border?.[side];
      if (line !== undefined && JSON.stringify(line) !== JSON.stringify(b.border?.[side])) border[side] = line;
    }
    if (Object.keys(border).length > 0) out.border = border;
    const align: NonNullable<Style['align']> = {};
    const sa = s.align ?? {};
    const ba = b.align ?? {};
    if (sa.h !== undefined && sa.h !== ba.h) align.h = sa.h;
    if (sa.v !== undefined && sa.v !== ba.v) align.v = sa.v;
    if (sa.wrap !== undefined && sa.wrap !== ba.wrap) align.wrap = sa.wrap;
    if (Object.keys(align).length > 0) out.align = align;
    if (s.numFmt !== undefined && s.numFmt !== b.numFmt) out.numFmt = s.numFmt;
    return Object.keys(out).length === 0 ? null : out;
  }
}

// ---------------------------------------------------------------------------------------------
// Settings (frozen panes)
// ---------------------------------------------------------------------------------------------

/** Frozen rows and columns per sheet name, from `office:settings` → Views → Tables (§14.6). */
function readFrozen(settings: XmlNode | undefined): Map<string, { rows: number; cols: number }> {
  const out = new Map<string, { rows: number; cols: number }>();
  const set = settings?.children.find((c) => c.name === 'config:config-item-set' && c.attrs['config:name'] === 'ooo:view-settings');
  const views = set?.children.find((c) => c.name === 'config:config-item-map-indexed' && c.attrs['config:name'] === 'Views');
  const view = views?.children.find((c) => c.name === 'config:config-item-map-entry');
  const tables = view?.children.find((c) => c.name === 'config:config-item-map-named' && c.attrs['config:name'] === 'Tables');
  for (const t of tables?.children ?? []) {
    const name = t.attrs['config:name'];
    if (t.name !== 'config:config-item-map-entry' || name === undefined) continue;
    const item = (n: string): number => {
      const v = Number(t.children.find((c) => c.name === 'config:config-item' && c.attrs['config:name'] === n)?.text.trim());
      return Number.isInteger(v) && v >= 0 ? v : 0;
    };
    out.set(name, {
      cols: item('HorizontalSplitMode') === 2 ? item('HorizontalSplitPosition') : 0,
      rows: item('VerticalSplitMode') === 2 ? item('VerticalSplitPosition') : 0,
    });
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// Import
// ---------------------------------------------------------------------------------------------

const ORDER_DIGITS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';

/**
 * The order key of sheet `i` of `n`, in file order (§9.6: "the codec assigns keys in file order"). Keys are spread over
 * the key space, so a sheet can later be inserted between two of them without a long key, which appending one key after
 * the other with `orderKeyBetween(prev, null)` would not give (the key grows by a digit every few sheets, and 64 is the limit).
 * A key is one digit up to 61 sheets, otherwise two; it never ends in `0` and sorts in code-unit order.
 */
function sheetOrderKey(i: number, n: number): string {
  if (n <= 61) return ORDER_DIGITS.charAt(Math.floor(((i + 1) * 62) / (n + 1)));
  return ORDER_DIGITS.charAt(1 + Math.floor(i / 61)) + ORDER_DIGITS.charAt(1 + (i % 61));
}

interface ColGroup {
  start: number;
  count: number;
  width: number | null;
  style: string | undefined;
}

interface SheetAcc {
  name: string;
  cells: Record<string, Record<string, Cell>>;
  merges: RangeRect[];
  cols: ColGroup[];
  rows: Array<{ start: number; count: number; height: number }>;
  lastRow: number;
  lastCol: number;
  rowCursor: number;
  colCursor: number;
}

interface RowState {
  start: number;
  count: number;
  colCursor: number;
  buf: Array<{ c: number; cell: Cell }>;
  merges: Array<{ c0: number; cols: number; rows: number; rep: number }>;
}

interface CellState {
  covered: boolean;
  attrs: Attrs;
  paras: string[];
  rich: boolean;
}

interface ParaBuf {
  s: string;
  /** The last character came from a text node and is a collapsible space. */
  plainSpace: boolean;
}

class Importer {
  readonly book = new StyleBook();
  readonly detector = new UnsupportedDetector({ mode: 'sheet' });
  readonly styles: Record<string, Style> = {};
  readonly sheets: SheetAcc[] = [];
  settings: XmlNode | undefined;

  #cur: SheetAcc | undefined;
  #row: RowState | undefined;
  #cell: CellState | undefined;
  #para: ParaBuf | undefined;
  #skip: number | null = null;
  readonly #frames: Array<{ image: boolean; other: boolean }> = [];
  #cellCount = 0;
  readonly styleResolver = new StyleResolver(this.book, this.styles, this.detector);

  readonly handlers = {
    open: (name: string, attrs: Record<string, string>, depth: number): void => {
      this.detector.onElement(name, attrs, { depth, region: 'body' });
      if (name === 'draw:frame') this.#frames.push({ image: false, other: false });
      else if (name === 'draw:image') {
        const f = this.#frames[this.#frames.length - 1];
        if (f !== undefined) f.image = true;
      } else if (name.startsWith('draw:')) {
        const f = this.#frames[this.#frames.length - 1];
        if (f !== undefined) f.other = true;
      }
      if (this.#skip !== null) return;
      if (name === 'office:annotation' || name.startsWith('draw:') || name.startsWith('form:')) {
        this.#skip = depth;
        return;
      }
      switch (name) {
        case 'table:table':
          this.#beginSheet(attrs);
          break;
        case 'table:table-column':
          this.#column(attrs);
          break;
        case 'table:table-row':
          this.#beginRow(attrs);
          break;
        case 'table:table-cell':
        case 'table:covered-table-cell':
          if (this.#row !== undefined) this.#cell = { covered: name === 'table:covered-table-cell', attrs, paras: [], rich: false };
          break;
        case 'text:p':
        case 'text:h':
          if (this.#cell !== undefined) this.#para = { s: '', plainSpace: false };
          break;
        case 'text:span':
          if (this.#cell !== undefined) this.#cell.rich = true;
          break;
        case 'text:s':
          if (this.#para !== undefined) {
            this.#para.s += ' '.repeat(clamp(repeat(attrs['text:c']), 1, 4096));
            this.#para.plainSpace = false;
          }
          break;
        case 'text:tab':
          if (this.#para !== undefined) {
            this.#para.s += '\t';
            this.#para.plainSpace = false;
          }
          break;
        case 'text:line-break':
          if (this.#para !== undefined) {
            this.#para.s += '\n';
            this.#para.plainSpace = false;
          }
          break;
        default:
          break;
      }
    },
    text: (text: string): void => {
      const p = this.#para;
      if (p === undefined || this.#skip !== null) return;
      let t = text.replace(/[ \t\r\n]+/g, ' ');
      if (t.startsWith(' ') && (p.s === '' || p.plainSpace)) t = t.slice(1);
      if (t === '') return;
      p.s += t;
      p.plainSpace = t.endsWith(' ');
    },
    close: (name: string, depth: number): void => {
      if (name === 'draw:frame') {
        const f = this.#frames.pop();
        if (f?.image === true && !f.other) this.detector.report('sheet-images', 1, 'draw:frame');
      }
      if (this.#skip === depth) {
        this.#skip = null;
        return;
      }
      if (this.#skip !== null) return;
      switch (name) {
        case 'text:p':
        case 'text:h': {
          const p = this.#para;
          this.#para = undefined;
          if (p !== undefined && this.#cell !== undefined) this.#cell.paras.push(p.plainSpace ? p.s.slice(0, -1) : p.s);
          break;
        }
        case 'table:table-cell':
        case 'table:covered-table-cell':
          this.#endCell();
          break;
        case 'table:table-row':
          this.#endRow();
          break;
        case 'table:table':
          this.#cur = undefined;
          break;
        default:
          break;
      }
    },
    tree: (node: XmlNode): void => {
      if (node.name === 'office:settings') this.settings = node;
      else if (node.name !== 'office:master-styles') this.book.add(node);
    },
  };

  #beginSheet(attrs: Attrs): void {
    if (this.sheets.length >= MAX_SHEETS) throw engineError('DOCUMENT_TOO_LARGE', { message: 'Too many sheets' });
    // LibreOffice holds the cached cells of a reference to another workbook in an extra sheet named
    // `'file:///…'#Sheet1` with the style `ta_extref`. It is not a sheet of the document, and the
    // reference itself is reported as `external-link`.
    if (attrs['table:style-name'] === 'ta_extref') {
      this.#cur = undefined;
      return;
    }
    const name = attrs['table:name'];
    if (name === undefined || name === '') throw fail('A sheet has no name');
    const style = attrs['table:style-name'];
    if (style !== undefined && this.book.hiddenTables.has(style)) this.detector.report('hidden-sheet', 1, 'table:table');
    const acc: SheetAcc = { name, cells: {}, merges: [], cols: [], rows: [], lastRow: -1, lastCol: -1, rowCursor: 0, colCursor: 0 };
    this.sheets.push(acc);
    this.#cur = acc;
  }

  #column(attrs: Attrs): void {
    const sheet = this.#cur;
    if (sheet === undefined) return;
    const count = repeat(attrs['table:number-columns-repeated']);
    const style = attrs['table:style-name'];
    sheet.cols.push({
      start: sheet.colCursor,
      count,
      width: style === undefined ? null : (this.book.colWidth.get(style) ?? null),
      style: attrs['table:default-cell-style-name'],
    });
    sheet.colCursor += count;
  }

  #beginRow(attrs: Attrs): void {
    const sheet = this.#cur;
    if (sheet === undefined) return;
    const count = repeat(attrs['table:number-rows-repeated']);
    const style = attrs['table:style-name'];
    const rs = style === undefined ? undefined : this.book.rowStyle.get(style);
    if (rs !== undefined && !rs.optimal && rs.height !== null) sheet.rows.push({ start: sheet.rowCursor, count, height: rs.height });
    this.#row = { start: sheet.rowCursor, count, colCursor: 0, buf: [], merges: [] };
  }

  #defaultStyleAt(sheet: SheetAcc, c: number): string | undefined {
    for (const g of sheet.cols) if (c >= g.start && c < g.start + g.count) return g.style;
    return undefined;
  }

  /** The cached value of a cell (§14.6 value rows). */
  #value(cell: CellState): CellValue | undefined {
    const a = cell.attrs;
    const vt = a['office:value-type'];
    const text = cell.paras.join('\n');
    if (a['calcext:value-type'] === 'error') return ERROR_CODES.has(text) ? { e: text as CellErrorCode } : undefined;
    switch (vt) {
      case 'float':
      case 'percentage':
      case 'currency': {
        const n = a['office:value'] === undefined ? Number.NaN : Number(a['office:value']);
        return Number.isFinite(n) ? n : undefined;
      }
      case 'boolean':
        return a['office:boolean-value'] === undefined ? undefined : a['office:boolean-value'] === 'true';
      case 'date':
        return dateSerial(a['office:date-value']) ?? (text === '' ? undefined : text);
      case 'time':
        return timeSerial(a['office:time-value']) ?? (text === '' ? undefined : text);
      case 'string':
        return cell.paras.length === 0 && a['office:string-value'] !== undefined ? a['office:string-value'] : text;
      default:
        return undefined;
    }
  }

  /** The A1 formula of a cell, or `undefined` when it has none or it cannot be kept. */
  #formula(raw: string, sheetName: string): string | undefined {
    const report = (id: SheetFindingId): void => this.detector.report(id, 1);
    if (!raw.startsWith('of:=')) {
      report('formula-syntax');
      return undefined;
    }
    const expr = raw.slice(4);
    if (expr.trim() === '') return undefined;
    const r = odfToA1(expr, sheetName);
    if (r.findings.length > 0) {
      for (const id of r.findings) report(id);
      return undefined;
    }
    if (!isShiftableFormula(r.formula)) {
      report('formula-reference');
      return undefined;
    }
    if (r.formula.length > MAX_FORMULA) {
      report('formula-syntax');
      return undefined;
    }
    return r.formula;
  }

  #endCell(): void {
    const cell = this.#cell;
    const row = this.#row;
    const sheet = this.#cur;
    this.#cell = undefined;
    this.#para = undefined;
    if (cell === undefined || row === undefined || sheet === undefined) return;
    const a = cell.attrs;
    const rep = repeat(a['table:number-columns-repeated']);
    const c0 = row.colCursor;
    row.colCursor += rep;
    if (c0 >= MAX_COLS) return;
    const cols = repeat(a['table:number-columns-spanned']);
    const rows = repeat(a['table:number-rows-spanned']);
    if (!cell.covered && (cols > 1 || rows > 1)) row.merges.push({ c0, cols, rows, rep });
    if (cell.rich) this.detector.report('rich-text-cell', 1, 'text:span');

    let v = this.#value(cell);
    const matrix = a['table:number-matrix-columns-spanned'] !== undefined || a['table:number-matrix-rows-spanned'] !== undefined;
    const raw = a['table:formula'];
    const f = raw === undefined || cell.covered || matrix ? undefined : this.#formula(raw, sheet.name);
    // An empty string constant is an empty cell. A formula keeps its empty string.
    if (v === '' && raw === undefined) v = undefined;
    const populated = v !== undefined || f !== undefined;
    if (cell.covered && !populated) return;
    const columnStyle = this.#defaultStyleAt(sheet, c0);
    const styleName = a['table:style-name'] ?? columnStyle;
    if (typeof v === 'number' && this.styleResolver.hasBooleanFormat(styleName)) v = v !== 0;
    let s = this.styleResolver.idFor(styleName);
    // An empty cell that only has its column's style is column formatting, which the model has no place for.
    if (!populated && (s === undefined || a['table:style-name'] === undefined || a['table:style-name'] === columnStyle || rep * row.count > MAX_STYLED_EMPTY)) return;
    const vt = a['office:value-type'];
    if (typeof v === 'number' && (vt === 'date' || vt === 'time')) {
      s = this.styleResolver.withDefaultNumFmt(s, vt === 'time' ? 'hh:mm:ss' : (a['office:date-value'] ?? '').includes('T') ? 'yyyy-mm-dd hh:mm:ss' : 'yyyy-mm-dd');
    }
    const base: Cell = {};
    if (v !== undefined) base.v = v;
    if (f !== undefined) base.f = f;
    if (s !== undefined) base.s = s;
    for (let k = 0; k < rep && c0 + k < MAX_COLS; k += 1) row.buf.push({ c: c0 + k, cell: copyCell(base) });
  }

  #endRow(): void {
    const row = this.#row;
    const sheet = this.#cur;
    this.#row = undefined;
    if (row === undefined || sheet === undefined) return;
    sheet.rowCursor += row.count;
    if (row.buf.length === 0 && row.merges.length === 0) return;
    // The cap is checked before anything is placed, so a huge repeated row never fills memory first.
    this.#cellCount += (row.buf.length + row.merges.length) * Math.max(0, Math.min(row.count, MAX_ROWS - row.start));
    if (this.#cellCount > MAX_CELLS) throw engineError('DOCUMENT_TOO_LARGE', { message: 'The sheet has too many cells' });
    for (let rr = 0; rr < row.count; rr += 1) {
      const r = row.start + rr;
      if (r >= MAX_ROWS) break;
      if (row.buf.length > 0) {
        const rk = String(r);
        const dest = (sheet.cells[rk] ??= {});
        for (const { c, cell } of row.buf) dest[String(c)] = rr === 0 ? cell : copyCell(cell);
        sheet.lastRow = Math.max(sheet.lastRow, r);
        sheet.lastCol = Math.max(sheet.lastCol, ...row.buf.map((b) => b.c));
      }
      for (const m of row.merges) {
        for (let k = 0; k < m.rep; k += 1) {
          const c0 = m.c0 + k * m.cols;
          const r1 = Math.min(r + m.rows - 1, MAX_ROWS - 1);
          const c1 = Math.min(c0 + m.cols - 1, MAX_COLS - 1);
          if (c0 > c1 || (r === r1 && c0 === c1)) continue;
          sheet.merges.push({ r0: r, c0, r1, c1 });
          sheet.lastRow = Math.max(sheet.lastRow, r1);
          sheet.lastCol = Math.max(sheet.lastCol, c1);
        }
      }
    }
  }

  /** The workbook JSON, once the whole file has been read. */
  build(): { sheets: unknown[]; styles: Record<string, Style> } {
    if (this.sheets.length === 0) throw fail('The file has no sheets');
    const frozen = readFrozen(this.settings);
    const out: unknown[] = [];
    for (const [index, acc] of this.sheets.entries()) {
      const rowCount = clamp(Math.max(acc.lastRow + 1, MIN_ROWS), 1, MAX_ROWS);
      const colCount = clamp(Math.max(acc.lastCol + 1, MIN_COLS), 1, MAX_COLS);

      // Column widths are sparse: the widest group of at least 64 columns is the default and is skipped.
      let def: number | null = null;
      let best = DEFAULT_COLUMN_GROUP - 1;
      for (const g of acc.cols) {
        if (g.count > best) {
          best = g.count;
          def = g.width;
        }
      }
      const defaultWidth = snap(def ?? LO_DEFAULT_COLUMN_WIDTH_PT);
      const colWidths: Record<string, number> = {};
      for (const g of acc.cols) {
        if (g.width === null || snap(g.width) === defaultWidth) continue;
        const w = clamp(snap(g.width), 0, 2000);
        for (let c = g.start; c < Math.min(g.start + g.count, colCount); c += 1) colWidths[String(c)] = w;
      }
      const rowHeights: Record<string, number> = {};
      for (const g of acc.rows) {
        const h = clamp(snap(g.height), 0, 409);
        for (let r = g.start; r < Math.min(g.start + g.count, rowCount); r += 1) rowHeights[String(r)] = h;
      }

      const merges = [...acc.merges].sort((a, b) => a.r0 - b.r0 || a.c0 - b.c0 || a.r1 - b.r1 || a.c1 - b.c1);
      const fz = frozen.get(acc.name);
      out.push({
        id: newRandomId(),
        name: acc.name,
        order: sheetOrderKey(index, this.sheets.length),
        rowCount,
        colCount,
        cells: acc.cells,
        merges,
        colWidths,
        rowHeights,
        frozen: { rows: Math.min(fz?.rows ?? 0, rowCount), cols: Math.min(fz?.cols ?? 0, colCount) },
      });
    }
    return { sheets: out, styles: this.styles };
  }
}

/** Reads a `.fods` into the workbook JSON. */
async function readFods(i: { flatXmlPath: string; maxBytes: number }): Promise<ImportJobResult> {
  const imp = new Importer();
  await parseXmlFile(
    i.flatXmlPath,
    {
      maxBytes: i.maxBytes,
      treeElements: new Set(['office:font-face-decls', 'office:styles', 'office:automatic-styles', 'office:master-styles', 'office:settings']),
    },
    imp.handlers,
  );
  const snapshot = imp.build();
  // A conditional format is written both as `calcext:conditional-formats` and as conditional styles;
  // the styles count only when the format element is missing.
  if (imp.styleResolver.conditionalStyles > 0 && !imp.detector.has('conditional-formatting')) {
    imp.detector.report('conditional-formatting', imp.styleResolver.conditionalStyles, 'style:map');
  }
  const findings: UnsupportedFinding[] = imp.detector.finish();
  return { kind: 'sheet', snapshot, findings, assetIds: [] };
}

// ---------------------------------------------------------------------------------------------
// Export
// ---------------------------------------------------------------------------------------------

const NS =
  'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0" xmlns:svg="urn:oasis:names:tc:opendocument:xmlns:svg-compatible:1.0" xmlns:number="urn:oasis:names:tc:opendocument:xmlns:datastyle:1.0" xmlns:config="urn:oasis:names:tc:opendocument:xmlns:config:1.0" xmlns:of="urn:oasis:names:tc:opendocument:xmlns:of:1.2" xmlns:calcext="urn:org:documentfoundation:names:experimental:calc:xmlns:calcext:1.0"';

/** Widths of the ODF border lines for each model border style (measured on LibreOffice 26.8.3.1). */
const BORDER_WIDTH: Readonly<Record<BorderStyle, string>> = {
  thin: '0.74pt solid',
  medium: '1.76pt solid',
  thick: '2.49pt solid',
  dashed: '0.74pt dashed',
  dotted: '0.74pt dotted',
  double: '2.49pt double',
};

const num = (n: number): string => (Number.isFinite(n) ? String(n) : '0');

/** A string as `text:p` elements: `\n` starts a paragraph, a tab is `text:tab`, runs of spaces are `text:s`. */
function textParagraphs(s: string): string {
  return s
    .replace(XML_BAD, '')
    .split('\n')
    .map((line) => {
      let out = '';
      let k = 0;
      while (k < line.length) {
        const ch = line.charAt(k);
        if (ch === ' ') {
          let j = k;
          while (line.charAt(j) === ' ') j += 1;
          const n = j - k;
          const edge = k === 0 || j === line.length;
          if (edge) out += n === 1 ? '<text:s/>' : `<text:s text:c="${String(n)}"/>`;
          else out += n === 1 ? ' ' : ` <text:s text:c="${String(n - 1)}"/>`;
          k = j;
        } else if (ch === '\t') {
          out += '<text:tab/>';
          k += 1;
        } else {
          out += esc(ch);
          k += 1;
        }
      }
      return `<text:p>${out}</text:p>`;
    })
    .join('');
}

interface RowEntry {
  cell?: Cell;
  span?: RangeRect;
  covered?: boolean;
}

class Exporter {
  readonly #fonts = new Set<string>();
  readonly #dataStyleName = new Map<string, string | null>();
  readonly #dataStyleXml: string[] = [];
  readonly #cellStyleName = new Map<string, string | null>();
  readonly #cellStyleXml: string[] = [];
  readonly #colStyle = new Map<number, string>();
  readonly #rowStyle = new Map<number, string>();
  readonly #layoutXml: string[] = [];

  constructor(private readonly wb: Workbook) {}

  #dataStyle(numFmt: string | undefined): string | undefined {
    if (numFmt === undefined) return undefined;
    let name = this.#dataStyleName.get(numFmt);
    if (name === undefined) {
      const candidate = `N${String(this.#dataStyleName.size + 1)}`;
      const xml = excelToDataStyle(numFmt, candidate);
      name = xml === null ? null : candidate;
      if (xml !== null) this.#dataStyleXml.push(xml);
      this.#dataStyleName.set(numFmt, name);
    }
    return name ?? undefined;
  }

  /** The ODF cell style for a model style id, or `undefined` when the id is not defined. */
  #cellStyle(id: string | undefined): string | undefined {
    if (id === undefined) return undefined;
    const known = this.#cellStyleName.get(id);
    if (known !== undefined) return known ?? undefined;
    const st = this.wb.styles[id];
    if (st === undefined) {
      this.#cellStyleName.set(id, null);
      return undefined;
    }
    const name = `ce${String(this.#cellStyleName.size + 1)}`;
    this.#cellStyleName.set(id, name);
    const cell: string[] = [];
    const para: string[] = [];
    const text: string[] = [];
    if (st.fill !== undefined) cell.push(`fo:background-color="${st.fill.color}"`);
    for (const side of ['top', 'right', 'bottom', 'left'] as const) {
      const b = st.border?.[side];
      if (b === undefined) continue;
      cell.push(`fo:border-${side}="${BORDER_WIDTH[b.style]} ${b.color}"`);
      if (b.style === 'double') cell.push(`style:border-line-width-${side}="0.035cm 0.035cm 0.035cm"`);
    }
    if (st.align?.wrap === true) cell.push('fo:wrap-option="wrap"');
    if (st.align?.v !== undefined) cell.push(`style:vertical-align="${st.align.v}"`);
    if (st.align?.h !== undefined) {
      cell.push('style:text-align-source="fix"');
      // `start` and `end`, as LibreOffice writes them: it does not read `right` in a cell style back as an alignment.
      para.push(`fo:text-align="${st.align.h === 'left' ? 'start' : st.align.h === 'right' ? 'end' : st.align.h}"`);
    }
    const f = st.font;
    if (f !== undefined) {
      if (f.family !== undefined) {
        this.#fonts.add(f.family);
        text.push(`style:font-name="${esc(f.family)}"`);
      }
      if (f.size !== undefined) text.push(`fo:font-size="${num(f.size)}pt"`);
      if (f.bold !== undefined) text.push(`fo:font-weight="${f.bold ? 'bold' : 'normal'}"`);
      if (f.italic !== undefined) text.push(`fo:font-style="${f.italic ? 'italic' : 'normal'}"`);
      if (f.underline !== undefined) {
        text.push(f.underline ? 'style:text-underline-style="solid" style:text-underline-width="auto" style:text-underline-color="font-color"' : 'style:text-underline-style="none"');
      }
      if (f.strike !== undefined) {
        text.push(f.strike ? 'style:text-line-through-style="solid" style:text-line-through-type="single"' : 'style:text-line-through-style="none"');
      }
      if (f.color !== undefined) text.push(`fo:color="${f.color}"`);
    }
    const data = this.#dataStyle(st.numFmt);
    this.#cellStyleXml.push(
      `<style:style style:name="${name}" style:family="table-cell" style:parent-style-name="Default"${data === undefined ? '' : ` style:data-style-name="${data}"`}>` +
        (cell.length > 0 ? `<style:table-cell-properties ${cell.join(' ')}/>` : '') +
        (para.length > 0 ? `<style:paragraph-properties ${para.join(' ')}/>` : '') +
        (text.length > 0 ? `<style:text-properties ${text.join(' ')}/>` : '') +
        '</style:style>',
    );
    return name;
  }

  #columnStyle(width: number): string {
    const key = Math.round(width * 100);
    let name = this.#colStyle.get(key);
    if (name === undefined) {
      name = `co${String(this.#colStyle.size + 1)}`;
      this.#colStyle.set(key, name);
      this.#layoutXml.push(`<style:style style:name="${name}" style:family="table-column"><style:table-column-properties fo:break-before="auto" style:column-width="${formatLength(width, 'cm')}"/></style:style>`);
    }
    return name;
  }

  #rowStyleFor(height: number): string {
    const key = Math.round(height * 100);
    let name = this.#rowStyle.get(key);
    if (name === undefined) {
      name = `ro${String(this.#rowStyle.size + 1)}`;
      this.#rowStyle.set(key, name);
      this.#layoutXml.push(`<style:style style:name="${name}" style:family="table-row"><style:table-row-properties style:row-height="${formatLength(height, 'cm')}" style:use-optimal-row-height="false" fo:break-before="auto"/></style:style>`);
    }
    return name;
  }

  /** `table:formula` and the cached value attributes of a cell, with its text. */
  #cellContent(cell: Cell, sheetName: string): { attrs: string; body: string } {
    let attrs = '';
    let body = '';
    let formula = cell.f !== undefined && isShiftableFormula(cell.f) ? a1ToOdf(cell.f, sheetName) : undefined;
    const v = cell.v;
    if (typeof v === 'number') {
      attrs = ` office:value-type="float" office:value="${num(v)}"`;
      body = `<text:p>${esc(num(v))}</text:p>`;
    } else if (typeof v === 'string') {
      attrs = ' office:value-type="string"';
      body = textParagraphs(v);
      if (formula !== undefined) attrs += ` office:string-value="${esc(v)}"`;
    } else if (typeof v === 'boolean') {
      attrs = ` office:value-type="boolean" office:boolean-value="${v ? 'true' : 'false'}"`;
      body = `<text:p>${v ? 'TRUE' : 'FALSE'}</text:p>`;
    } else if (v !== undefined) {
      attrs = ' office:value-type="string" office:string-value="" calcext:value-type="error"';
      body = `<text:p>${esc(v.e)}</text:p>`;
      // LibreOffice holds an error constant as a formula.
      formula ??= v.e;
    }
    if (formula !== undefined) attrs = ` table:formula="of:=${esc(formula)}"${attrs}`;
    return { attrs, body };
  }

  #cellXml(e: RowEntry, sheetName: string): string {
    const cell = e.cell;
    const style = this.#cellStyle(cell?.s);
    const styleAttr = style === undefined ? '' : ` table:style-name="${style}"`;
    const span = e.span === undefined ? '' : ` table:number-columns-spanned="${String(e.span.c1 - e.span.c0 + 1)}" table:number-rows-spanned="${String(e.span.r1 - e.span.r0 + 1)}"`;
    if (cell === undefined || (cell.v === undefined && cell.f === undefined)) return `<table:table-cell${styleAttr}${span}/>`;
    const { attrs, body } = this.#cellContent(cell, sheetName);
    return body === '' ? `<table:table-cell${styleAttr}${span}${attrs}/>` : `<table:table-cell${styleAttr}${span}${attrs}>${body}</table:table-cell>`;
  }

  #entriesXml(entries: Map<number, RowEntry>, sheetName: string): string {
    const cols = [...entries.keys()].sort((a, b) => a - b);
    let out = '';
    let cursor = 0;
    let k = 0;
    while (k < cols.length) {
      const c = cols[k] as number;
      if (c > cursor) out += c - cursor === 1 ? '<table:table-cell/>' : `<table:table-cell table:number-columns-repeated="${String(c - cursor)}"/>`;
      const e = entries.get(c) as RowEntry;
      if (e.covered === true) {
        let j = k;
        while (j + 1 < cols.length && cols[j + 1] === (cols[j] as number) + 1 && entries.get(cols[j + 1] as number)?.covered === true) j += 1;
        const n = j - k + 1;
        out += n === 1 ? '<table:covered-table-cell/>' : `<table:covered-table-cell table:number-columns-repeated="${String(n)}"/>`;
        cursor = (cols[j] as number) + 1;
        k = j + 1;
      } else {
        out += this.#cellXml(e, sheetName);
        cursor = c + 1;
        k += 1;
      }
    }
    return out;
  }

  /** Writes every sheet's `table:table`, in the order of `wb.sheets`. */
  body(): string[] {
    const chunks: string[] = [];
    for (const sheet of this.wb.sheets) {
      chunks.push(`<table:table table:name="${esc(sheet.name)}">`);
      // Columns: runs of equal width, the rest of the sheet as one repeated column.
      let c = 0;
      while (c < sheet.colCount) {
        const w = sheet.colWidths[String(c)];
        let j = c + 1;
        while (j < sheet.colCount && sheet.colWidths[String(j)] === w) j += 1;
        const rep = j - c > 1 ? ` table:number-columns-repeated="${String(j - c)}"` : '';
        chunks.push(`<table:table-column${w === undefined ? '' : ` table:style-name="${this.#columnStyle(w)}"`}${rep}/>`);
        c = j;
      }
      // Rows: a block per run of identical rows, so empty rows are never written one by one.
      const populated = Object.keys(sheet.cells).map(Number);
      const heights = Object.keys(sheet.rowHeights).map(Number);
      const special = new Set<number>([...populated, ...heights, ...sheet.merges.map((m) => m.r0)]);
      const cuts = new Set<number>([0, sheet.rowCount]);
      for (const r of special) {
        cuts.add(r);
        cuts.add(r + 1);
      }
      for (const m of sheet.merges) {
        cuts.add(m.r0 + 1);
        cuts.add(m.r1 + 1);
      }
      const sorted = [...cuts].filter((r) => r <= sheet.rowCount).sort((a, b) => a - b);
      for (let k = 0; k + 1 < sorted.length; k += 1) {
        const a = sorted[k] as number;
        const len = (sorted[k + 1] as number) - a;
        const entries = new Map<number, RowEntry>();
        const isSpecial = special.has(a);
        if (isSpecial) {
          const row = sheet.cells[String(a)];
          if (row !== undefined) for (const key of Object.keys(row)) entries.set(Number(key), { cell: row[key] as Cell });
        }
        for (const m of sheet.merges) {
          if (a < m.r0 || a > m.r1) continue;
          for (let cc = m.c0; cc <= m.c1; cc += 1) {
            if (a === m.r0 && cc === m.c0) entries.set(cc, { ...(entries.get(cc) ?? {}), span: m });
            else entries.set(cc, { covered: true });
          }
        }
        const height = isSpecial ? sheet.rowHeights[String(a)] : undefined;
        const styleAttr = height === undefined ? '' : ` table:style-name="${this.#rowStyleFor(height)}"`;
        const repAttr = len > 1 ? ` table:number-rows-repeated="${String(len)}"` : '';
        const cells = entries.size === 0 ? `<table:table-cell table:number-columns-repeated="${String(sheet.colCount)}"/>` : this.#entriesXml(entries, sheet.name);
        chunks.push(`<table:table-row${styleAttr}${repAttr}>${cells}</table:table-row>`);
      }
      chunks.push('</table:table>');
    }
    return chunks;
  }

  /** The head of the document: settings, fonts and styles. Call after {@link body}. */
  head(): string {
    const frozen = this.wb.sheets.filter((s) => s.frozen.rows > 0 || s.frozen.cols > 0);
    let settings = '';
    if (frozen.length > 0) {
      const item = (n: string, t: string, v: string | number): string => `<config:config-item config:name="${n}" config:type="${t}">${String(v)}</config:config-item>`;
      const entries = frozen
        .map((s) => {
          const { rows, cols } = s.frozen;
          return (
            `<config:config-item-map-entry config:name="${esc(s.name)}">` +
            item('CursorPositionX', 'int', 0) +
            item('CursorPositionY', 'int', 0) +
            item('HorizontalSplitMode', 'short', cols > 0 ? 2 : 0) +
            item('VerticalSplitMode', 'short', rows > 0 ? 2 : 0) +
            item('HorizontalSplitPosition', 'int', cols) +
            item('VerticalSplitPosition', 'int', rows) +
            item('ActiveSplitRange', 'short', rows > 0 && cols > 0 ? 3 : rows > 0 ? 2 : 0) +
            item('PositionLeft', 'int', 0) +
            item('PositionRight', 'int', cols) +
            item('PositionTop', 'int', 0) +
            item('PositionBottom', 'int', rows) +
            '</config:config-item-map-entry>'
          );
        })
        .join('');
      settings =
        '<office:settings><config:config-item-set config:name="ooo:view-settings"><config:config-item-map-indexed config:name="Views"><config:config-item-map-entry>' +
        item('ViewId', 'string', 'view1') +
        `<config:config-item-map-named config:name="Tables">${entries}</config:config-item-map-named>` +
        item('ActiveTable', 'string', esc(frozen[0]?.name ?? '')) +
        '</config:config-item-map-entry></config:config-item-map-indexed></config:config-item-set></office:settings>';
    }
    const fonts = [...this.#fonts].map((f) => `<style:font-face style:name="${esc(f)}" svg:font-family="'${esc(f)}'"/>`).join('');
    return (
      `<?xml version="1.0" encoding="UTF-8"?>\n<office:document ${NS} office:version="1.3" office:mimetype="application/vnd.oasis.opendocument.spreadsheet">` +
      settings +
      `<office:font-face-decls>${fonts}</office:font-face-decls>` +
      '<office:styles><style:default-style style:family="table-cell"/><style:style style:name="Default" style:family="table-cell"/></office:styles>' +
      `<office:automatic-styles>${this.#dataStyleXml.join('')}${this.#layoutXml.join('')}${this.#cellStyleXml.join('')}</office:automatic-styles>` +
      '<office:body><office:spreadsheet>'
    );
  }
}

/** Writes the model as `.fods`. The model must be a valid workbook. */
async function writeFods(i: { model: unknown; flatXmlPath: string }): Promise<void> {
  const wb = SheetOtType.deserializeSnapshot(i.model); // the model must be valid before anything is written
  const exporter = new Exporter(wb);
  const body = exporter.body();
  const head = exporter.head();
  const stream = createWriteStream(i.flatXmlPath);
  const done = once(stream, 'close');
  const write = async (out: Writable, s: string): Promise<void> => {
    if (!out.write(s)) await once(out, 'drain');
  };
  try {
    await write(stream, head);
    for (const chunk of body) await write(stream, chunk);
    await write(stream, '</office:spreadsheet></office:body></office:document>\n');
    stream.end();
    await done;
  } catch (e) {
    stream.destroy();
    throw e;
  }
}

/**
 * The sheet mapper the codec thread calls (§14.6). `import` and `export` implement
 * {@link CodecMapper}; text formats belong to `FodtMapper`.
 */
export class FodsMapper implements CodecMapper {
  async import(i: Parameters<CodecMapper['import']>[0]): Promise<ImportJobResult> {
    if (i.format !== 'xlsx' && i.format !== 'ods') throw fail('The sheet mapper reads only xlsx and ods');
    return readFods({ flatXmlPath: i.flatXmlPath, maxBytes: i.limits.maxFlatXmlBytes });
  }

  async export(i: Parameters<CodecMapper['export']>[0]): Promise<void> {
    if (i.kind !== 'sheet') throw fail('The sheet mapper writes only sheets');
    await writeFods({ model: i.model, flatXmlPath: i.flatXmlPath });
  }
}
