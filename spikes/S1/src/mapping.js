// Prototype of LLD P3 §12.2 `styleToUniver` / `univerToStyle` (throwaway). Used by tests/05-style.spec.mjs to
// check that every field of P1 §9.1 `Style` maps to `IStyleData` as the §12.2 table says.
import {
  BooleanNumber,
  BorderStyleTypes,
  HorizontalAlign,
  VerticalAlign,
  WrapStrategy,
} from '@univerjs/core';

const BORDER_TO_UNIVER = {
  thin: BorderStyleTypes.THIN,
  medium: BorderStyleTypes.MEDIUM,
  thick: BorderStyleTypes.THICK,
  dashed: BorderStyleTypes.DASHED,
  dotted: BorderStyleTypes.DOTTED,
  double: BorderStyleTypes.DOUBLE,
};
const BORDER_FROM_UNIVER = Object.fromEntries(Object.entries(BORDER_TO_UNIVER).map(([k, v]) => [v, k]));
const H_TO = { left: HorizontalAlign.LEFT, center: HorizontalAlign.CENTER, right: HorizontalAlign.RIGHT, justify: HorizontalAlign.JUSTIFIED };
const H_FROM = Object.fromEntries(Object.entries(H_TO).map(([k, v]) => [v, k]));
const V_TO = { top: VerticalAlign.TOP, middle: VerticalAlign.MIDDLE, bottom: VerticalAlign.BOTTOM };
const V_FROM = Object.fromEntries(Object.entries(V_TO).map(([k, v]) => [v, k]));

/** Univer colour value -> '#rrggbb' (lowercase), or undefined when it has no rgb (theme colour). */
export function normaliseColour(c) {
  const rgb = c?.rgb;
  if (typeof rgb !== 'string') return undefined;
  const hex = /^#([0-9a-f]{6})$/i.exec(rgb.trim());
  if (hex) return `#${hex[1].toLowerCase()}`;
  const short = /^#([0-9a-f])([0-9a-f])([0-9a-f])$/i.exec(rgb.trim());
  if (short) return `#${short[1]}${short[1]}${short[2]}${short[2]}${short[3]}${short[3]}`.toLowerCase();
  const fn = /^rgba?\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})\s*(?:,\s*([0-9.]+)\s*)?\)$/i.exec(rgb.trim());
  if (fn) return `#${[fn[1], fn[2], fn[3]].map((n) => Number(n).toString(16).padStart(2, '0')).join('')}`;
  return undefined;
}

/** P1 §9.1 Style -> IStyleData. */
export function styleToUniver(s) {
  const u = {};
  if (s.font) {
    const f = s.font;
    if (f.family !== undefined) u.ff = f.family;
    if (f.size !== undefined) u.fs = f.size;
    if (f.bold !== undefined) u.bl = f.bold ? BooleanNumber.TRUE : BooleanNumber.FALSE;
    if (f.italic !== undefined) u.it = f.italic ? BooleanNumber.TRUE : BooleanNumber.FALSE;
    if (f.underline !== undefined) u.ul = { s: f.underline ? BooleanNumber.TRUE : BooleanNumber.FALSE };
    if (f.strike !== undefined) u.st = { s: f.strike ? BooleanNumber.TRUE : BooleanNumber.FALSE };
    if (f.color !== undefined) u.cl = { rgb: f.color };
  }
  if (s.fill) u.bg = { rgb: s.fill.color };
  if (s.border) {
    const bd = {};
    for (const [side, key] of [['top', 't'], ['right', 'r'], ['bottom', 'b'], ['left', 'l']]) {
      const b = s.border[side];
      if (b) bd[key] = { s: BORDER_TO_UNIVER[b.style], cl: { rgb: b.color } };
    }
    u.bd = bd;
  }
  if (s.align) {
    if (s.align.h !== undefined) u.ht = H_TO[s.align.h];
    if (s.align.v !== undefined) u.vt = V_TO[s.align.v];
    if (s.align.wrap !== undefined) u.tb = s.align.wrap ? WrapStrategy.WRAP : WrapStrategy.OVERFLOW;
  }
  if (s.numFmt !== undefined) u.n = { pattern: s.numFmt };
  return u;
}

/**
 * IStyleData -> P1 §9.1 Style. Returns { style, dropped }: `dropped` lists the Univer properties that Style has no
 * field for (or whose value has no counterpart), so the probe can report them.
 */
export function univerToStyleDetailed(u) {
  const style = {};
  const dropped = [];
  const font = {};
  if (typeof u.ff === 'string') font.family = u.ff;
  if (typeof u.fs === 'number') font.size = u.fs;
  if (u.bl !== undefined) font.bold = u.bl === BooleanNumber.TRUE;
  if (u.it !== undefined) font.italic = u.it === BooleanNumber.TRUE;
  if (u.ul) {
    font.underline = u.ul.s === BooleanNumber.TRUE;
    for (const k of Object.keys(u.ul)) if (k !== 's') dropped.push(`ul.${k}`);
  }
  if (u.st) {
    font.strike = u.st.s === BooleanNumber.TRUE;
    for (const k of Object.keys(u.st)) if (k !== 's') dropped.push(`st.${k}`);
  }
  if (u.cl) {
    const c = normaliseColour(u.cl);
    if (c) font.color = c;
    else dropped.push('cl(theme or unparsable)');
  }
  if (Object.keys(font).length) style.font = font;
  if (u.bg) {
    const c = normaliseColour(u.bg);
    if (c) style.fill = { color: c };
    else dropped.push('bg(theme or unparsable)');
  }
  if (u.bd) {
    const border = {};
    for (const [key, side] of [['t', 'top'], ['r', 'right'], ['b', 'bottom'], ['l', 'left']]) {
      const b = u.bd[key];
      if (!b) continue;
      const name = BORDER_FROM_UNIVER[b.s];
      const colour = normaliseColour(b.cl);
      if (name && colour) border[side] = { style: name, color: colour };
      else dropped.push(`bd.${key}(style ${b.s} has no counterpart or colour unparsable)`);
    }
    for (const k of Object.keys(u.bd)) if (!['t', 'r', 'b', 'l'].includes(k) && u.bd[k]) dropped.push(`bd.${k}`);
    if (Object.keys(border).length) style.border = border;
  }
  const align = {};
  if (u.ht && H_FROM[u.ht]) align.h = H_FROM[u.ht];
  if (u.vt && V_FROM[u.vt]) align.v = V_FROM[u.vt];
  if (u.tb !== undefined && u.tb !== WrapStrategy.UNSPECIFIED) align.wrap = u.tb === WrapStrategy.WRAP;
  if (u.tb === WrapStrategy.CLIP) dropped.push('tb(CLIP folded into wrap=false)');
  if (Object.keys(align).length) style.align = align;
  if (u.n && typeof u.n.pattern === 'string') style.numFmt = u.n.pattern;
  for (const k of ['eastAsiaFontFamily', 'bbl', 'ol', 'va', 'stf', 'tr', 'td', 'pd']) if (u[k] !== undefined && u[k] !== null) dropped.push(k);
  return { style, dropped };
}

export const univerToStyle = (u) => univerToStyleDetailed(u).style;

/** Canonical JSON (sorted keys), LLD §12.2 `styleIndex` key. */
export function canon(v) {
  if (Array.isArray(v)) return `[${v.map(canon).join(',')}]`;
  if (v && typeof v === 'object') {
    return `{${Object.keys(v)
      .sort()
      .filter((k) => v[k] !== undefined)
      .map((k) => `${JSON.stringify(k)}:${canon(v[k])}`)
      .join(',')}}`;
  }
  return JSON.stringify(v);
}
