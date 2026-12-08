/**
 * Index and range arithmetic for inserting and deleting rows or columns. One set of rules
 * serves `apply` (merges, frozen panes, dimensions), the transform (the P and FR rules)
 * and the formula shifter (LLD Part 1 §9.5, §9.7). Indices are 0-based.
 *
 * @module
 */
import type { RangeRect } from './model.js';

/** The axis a structural op works on. */
export type Axis = 'row' | 'col';

/** Where index `i` lands after `n` indices are inserted at `at`. */
export function insertIndex(i: number, at: number, n: number): number {
  return i >= at ? i + n : i;
}

/** Where index `i` lands after `n` indices are deleted at `at`, or `null` when `i` is deleted. */
export function deleteIndex(i: number, at: number, n: number): number | null {
  if (i < at) return i;
  if (i < at + n) return null;
  return i - n;
}

/**
 * An inclusive interval `lo..hi` after an insert (`rangeInsert`): an end moves when it is at
 * or after `at`, so an insert inside the interval grows it.
 */
export function insertInterval(lo: number, hi: number, at: number, n: number): [lo: number, hi: number] {
  return [insertIndex(lo, at, n), insertIndex(hi, at, n)];
}

/**
 * An inclusive interval `lo..hi` after a delete (`rangeDelete`), or `null` when every index of
 * it is deleted. A start inside the deleted span moves to `at`, and an end inside it moves to
 * `at - 1`.
 */
export function deleteInterval(lo: number, hi: number, at: number, n: number): [lo: number, hi: number] | null {
  if (lo >= at && hi < at + n) return null;
  const lo2 = lo < at ? lo : lo < at + n ? at : lo - n;
  const hi2 = hi < at ? hi : hi < at + n ? at - 1 : hi - n;
  return [lo2, hi2];
}

/** The number of indices shared by `[at, at+n)` and `[0, len)`. */
export function overlapWithPrefix(at: number, n: number, len: number): number {
  return Math.max(0, Math.min(at + n, len) - at);
}

/**
 * A merged range after an insert or a delete on one axis. The result is `null` when the
 * range collapses (every row or column of it is deleted) or shrinks to a single cell, because
 * such a merge is removed (§9.4, §9.5 P).
 */
export function shiftRect(r: RangeRect, axis: Axis, kind: 'insert' | 'delete', at: number, n: number): RangeRect | null {
  const lo = axis === 'row' ? r.r0 : r.c0;
  const hi = axis === 'row' ? r.r1 : r.c1;
  const m = kind === 'insert' ? insertInterval(lo, hi, at, n) : deleteInterval(lo, hi, at, n);
  if (m === null) return null;
  const out: RangeRect = axis === 'row' ? { r0: m[0], c0: r.c0, r1: m[1], c1: r.c1 } : { r0: r.r0, c0: m[0], r1: r.r1, c1: m[1] };
  return out.r0 === out.r1 && out.c0 === out.c1 ? null : out;
}
