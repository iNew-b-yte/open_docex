/**
 * `orderKeyBetween` (LLD Part 1 §9.6): a key strictly between two others in code unit order.
 */
import { describe, expect, it } from 'vitest';
import { orderKeyBetween } from '../../src/sheet/order-key.js';

const ALPHABET = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';

/** A small deterministic generator, so the fuzz tests give the same result every run. */
function lcg(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 0x100000000;
  };
}

function isStrictlyAscending(keys: string[]): boolean {
  return keys.every((k, i) => i === 0 || (keys[i - 1] as string) < k);
}

describe('orderKeyBetween: the bounds', () => {
  it('has a key for an empty list: both bounds null', () => {
    expect(orderKeyBetween(null, null)).toBe('V'); // the middle of the digits
  });

  it('null as the lower bound gives a key before b, and null as the upper bound a key after a', () => {
    expect(orderKeyBetween(null, 'V')).toBe('G');
    expect(orderKeyBetween(null, 'G')).toBe('8');
    expect(orderKeyBetween('V', null)).toBe('l');
    expect(orderKeyBetween('z', null)).toBe('zV');
    for (const b of ['1', 'V', 'a', 'zz', '0V', '00V']) {
      const k = orderKeyBetween(null, b);
      expect(k < b).toBe(true);
      expect(k.length).toBeGreaterThan(0);
    }
    for (const a of ['1', 'V', 'a', 'z', 'zz', 'zzz']) expect(orderKeyBetween(a, null) > a).toBe(true);
  });

  it('a key before the smallest possible start keeps going: 0 prefixes', () => {
    expect(orderKeyBetween(null, '1')).toBe('0V');
    const k = orderKeyBetween(null, '0V');
    expect(k < '0V').toBe(true);
    expect(k.startsWith('0')).toBe(true);
  });
});

describe('orderKeyBetween: adjacent keys', () => {
  it('extends with another digit when the digits are adjacent', () => {
    expect(orderKeyBetween('a', 'b')).toBe('aV');
    expect(orderKeyBetween('1', '2')).toBe('1V');
    expect(orderKeyBetween('9', 'A')).toBe('9V');
    expect(orderKeyBetween('Z', 'a')).toBe('ZV');
    expect(orderKeyBetween('y', 'z')).toBe('yV');
  });

  it('works on a shared prefix', () => {
    expect(orderKeyBetween('aV', 'aW')).toBe('aVV');
    expect(orderKeyBetween('abc', 'abd')).toBe('abcV');
  });

  it('adjacent digits where the upper key is longer give the first digit of it', () => {
    expect(orderKeyBetween('1V', '2V')).toBe('2');
    expect(orderKeyBetween('1l', '2')).toBe('1t');
  });

  it('takes the midpoint when there is room', () => {
    expect(orderKeyBetween('1', '3')).toBe('2');
    expect(orderKeyBetween('a', 'z')).toBe('n');
    expect(orderKeyBetween('A', 'C')).toBe('B');
  });

  it('the key is strictly between and never ends in 0', () => {
    const pairs: Array<[string | null, string | null]> = [
      ['a', 'b'],
      ['1', '2'],
      ['aV', 'aW'],
      ['0V', '1'],
      ['z', null],
      [null, '1'],
      ['1', '1V'],
      ['zzy', 'zzz'],
    ];
    for (const [a, b] of pairs) {
      const k = orderKeyBetween(a, b);
      if (a !== null) expect(a < k).toBe(true);
      if (b !== null) expect(k < b).toBe(true);
      expect(k.endsWith('0')).toBe(false);
      expect(/^[0-9A-Za-z]+$/.test(k)).toBe(true);
    }
  });
});

describe('orderKeyBetween: many inserts', () => {
  it('1000 appends at the end stay ordered', () => {
    const keys: string[] = [];
    let last: string | null = null;
    for (let i = 0; i < 1000; i++) {
      last = orderKeyBetween(last, null);
      keys.push(last);
    }
    expect(isStrictlyAscending(keys)).toBe(true);
  });

  it('1000 inserts at the start stay ordered', () => {
    const keys: string[] = [];
    let first: string | null = null;
    for (let i = 0; i < 1000; i++) {
      first = orderKeyBetween(null, first);
      keys.unshift(first);
    }
    expect(isStrictlyAscending(keys)).toBe(true);
  });

  it('1000 inserts at one point, each just after the same key, stay ordered', () => {
    // The point is between `a` and whatever follows it. Each new key goes right after `a`.
    const a = 'a';
    const keys = ['a', 'b'];
    for (let i = 0; i < 1000; i++) {
      const next = keys[1] as string;
      keys.splice(1, 0, orderKeyBetween(a, next));
    }
    expect(keys).toHaveLength(1002);
    expect(isStrictlyAscending(keys)).toBe(true);
  });

  it('1000 inserts at one point, each just before the same key, stay ordered', () => {
    const b = 'b';
    const keys = ['a', 'b'];
    for (let i = 0; i < 1000; i++) {
      const prev = keys[keys.length - 2] as string;
      keys.splice(keys.length - 1, 0, orderKeyBetween(prev, b));
    }
    expect(isStrictlyAscending(keys)).toBe(true);
  });

  it('1000 inserts at random places in a growing list stay ordered', () => {
    const rnd = lcg(42);
    const keys: string[] = [];
    for (let i = 0; i < 1000; i++) {
      const at = Math.floor(rnd() * (keys.length + 1));
      keys.splice(at, 0, orderKeyBetween(keys[at - 1] ?? null, keys[at] ?? null));
      expect(isStrictlyAscending(keys)).toBe(true);
    }
    expect(new Set(keys).size).toBe(1000);
  });

  it('an append and a move of a handful of sheets give short keys', () => {
    const keys: string[] = [];
    let last: string | null = null;
    for (let i = 0; i < 50; i++) {
      last = orderKeyBetween(last, null);
      keys.push(last);
    }
    expect(Math.max(...keys.map((k) => k.length))).toBeLessThanOrEqual(12);
  });
});

describe('orderKeyBetween: bad input is a RangeError', () => {
  it.each([
    ['a', 'a'],
    ['b', 'a'],
    ['a', 'A'], // 'a' > 'A' in code unit order
    ['a0', 'b'], // ends in 0
    ['a', 'b0'],
    ['', 'a'],
    ['a-b', 'c'],
    ['a b', null],
    [null, 'é'],
    [null, '0'],
  ] as Array<[string | null, string | null]>)('%j, %j', (a, b) => {
    expect(() => orderKeyBetween(a, b)).toThrow(RangeError);
  });
});

describe('orderKeyBetween: the digits are in code unit order', () => {
  it('0-9 < A-Z < a-z, so comparing strings compares values', () => {
    const sorted = [...ALPHABET].sort();
    expect(sorted.join('')).toBe(ALPHABET);
  });

  it('fuzz: a random pair of valid keys always gets a key between', () => {
    const rnd = lcg(7);
    const randomKey = (): string => {
      const len = 1 + Math.floor(rnd() * 5);
      let k = '';
      for (let i = 0; i < len; i++) k += ALPHABET.charAt(Math.floor(rnd() * 62));
      return k.replace(/0+$/, '') || '1';
    };
    let tested = 0;
    for (let i = 0; i < 2000; i++) {
      const x = randomKey();
      const y = randomKey();
      if (x === y) continue;
      const [a, b] = x < y ? [x, y] : [y, x];
      const k = orderKeyBetween(a, b);
      expect(a < k && k < b, `${a} < ${k} < ${b}`).toBe(true);
      expect(k.endsWith('0')).toBe(false);
      tested += 1;
    }
    expect(tested).toBeGreaterThan(1900);
  });
});
