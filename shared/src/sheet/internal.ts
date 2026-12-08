/**
 * Small helpers shared by the sheet modules. Not part of the public API.
 *
 * @module
 */
import type { RangeRect } from './model.js';

/** A dictionary with no prototype, so an untrusted key such as `__proto__` is an ordinary key. */
export type Dict<T> = Record<string, T>;

/** A new empty null-prototype dictionary (LLD Part 1 §2, rules for every module). */
export function newDict<T>(): Dict<T> {
  return Object.create(null) as Dict<T>;
}

/** A shallow copy of a dictionary, as a null-prototype dictionary. */
export function copyDict<T>(d: Dict<T>): Dict<T> {
  const out = newDict<T>();
  for (const k of Object.keys(d)) out[k] = d[k] as T;
  return out;
}

/** True when the dictionary has no own enumerable key. Constant time. */
export function isEmptyDict(d: Dict<unknown>): boolean {
  for (const k in d) {
    void k;
    return false;
  }
  return true;
}

/** True for a plain object or a null-prototype object. */
export function isPlainObject(v: unknown): v is Record<string, unknown> {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return false;
  const proto = Object.getPrototypeOf(v) as unknown;
  return proto === Object.prototype || proto === null;
}

/** True when `k` is an own property of `o`. */
export function hasOwn(o: object, k: string): boolean {
  return Object.prototype.hasOwnProperty.call(o, k);
}

/** Orders strings by UTF-16 code unit, which is how the order keys are compared (§9.6). */
export function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Sheets are sorted by `(order, id)` (§9.1). */
export function compareSheets(a: { order: string; id: string }, b: { order: string; id: string }): number {
  return compareStrings(a.order, b.order) || compareStrings(a.id, b.id);
}

/** A canonical order for merges: by `r0`, `c0`, `r1`, then `c1`. */
export function compareRects(a: RangeRect, b: RangeRect): number {
  return a.r0 - b.r0 || a.c0 - b.c0 || a.r1 - b.r1 || a.c1 - b.c1;
}

/** True when two rectangles are the same range. */
export function rectsEqual(a: RangeRect, b: RangeRect): boolean {
  return a.r0 === b.r0 && a.c0 === b.c0 && a.r1 === b.r1 && a.c1 === b.c1;
}

/** True when two rectangles share at least one cell. */
export function rectsIntersect(a: RangeRect, b: RangeRect): boolean {
  return a.r0 <= b.r1 && b.r0 <= a.r1 && a.c0 <= b.c1 && b.c0 <= a.c1;
}
