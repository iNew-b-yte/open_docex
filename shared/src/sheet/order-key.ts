/**
 * Sheet order keys (LLD Part 1 §9.6). `Sheet.order` is a fractional sort key, so `moveSheet`
 * and `addSheet` are plain property writes and TP1 holds without list-move transforms.
 *
 * A key is a string of base-62 digits `0-9A-Za-z` that never ends in `0`. The digits are in
 * ASCII order, so comparing keys as strings (UTF-16 code unit order) compares their values
 * as fractions. Ties between equal keys are broken by sheet `id`.
 *
 * @module
 */

const DIGITS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
const KEY_PATTERN = /^[0-9A-Za-z]+$/;

function digitValue(c: string): number {
  return DIGITS.indexOf(c);
}

/**
 * The shortest string strictly between `a` and `b`, with `a` a string that may be empty and
 * `b` a string or `null`. The digit chosen is the midpoint, and when the digits are adjacent
 * the key is extended with another digit. `a` must be less than `b`.
 */
function midpoint(a: string, b: string | null): string {
  if (b !== null) {
    // Keep the common prefix, reading `a` as if it ended in zeros.
    let n = 0;
    while (n < b.length && (a.charAt(n) || '0') === b.charAt(n)) n++;
    if (n > 0) return b.slice(0, n) + midpoint(a.slice(n), b.slice(n));
  }
  // The first digits differ, or there is no upper bound.
  const digitA = a.length > 0 ? digitValue(a.charAt(0)) : 0;
  const digitB = b !== null ? digitValue(b.charAt(0)) : DIGITS.length;
  if (digitB - digitA > 1) return DIGITS.charAt(Math.round((digitA + digitB) / 2));
  // Adjacent digits.
  if (b !== null && b.length > 1) return b.slice(0, 1);
  return DIGITS.charAt(digitA) + midpoint(a.slice(1), null);
}

function checkKey(k: string, what: string): void {
  if (!KEY_PATTERN.test(k) || k.endsWith('0')) throw new RangeError(`Invalid order key ${what}`);
}

/**
 * Returns a key `k` with `a < k < b` in code unit order. `null` means unbounded: `a` is
 * `null` for "before the first sheet" and `b` is `null` for "after the last sheet".
 *
 * Both keys must be valid (base-62 digits, never ending in `0`) and `a` must be less than
 * `b`. Otherwise this throws a `RangeError`: it is a programming error, not bad input.
 * Repeated inserts at one point lengthen the key by about one character in six, so a key can
 * pass the 64 characters that `validateOps` allows after several hundred inserts at one place.
 */
export function orderKeyBetween(a: string | null, b: string | null): string {
  if (a !== null) checkKey(a, 'a');
  if (b !== null) checkKey(b, 'b');
  if (a !== null && b !== null && a >= b) throw new RangeError('Order keys out of order: a must be less than b');
  return midpoint(a ?? '', b);
}
