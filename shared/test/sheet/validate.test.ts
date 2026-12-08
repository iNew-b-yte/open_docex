/**
 * `validateOps` and `validateWorkbook` (LLD Part 1 §9.3): every limit, at the bound and just past it.
 */
import { describe, expect, it } from 'vitest';
import { OpenDocexError } from '../../src/errors/index.js';
import type { SheetOp } from '../../src/sheet/ops.js';
import { SheetOtType } from '../../src/sheet/ot-type.js';
import { isValidSheetName, validateSheetOps, validateWorkbook } from '../../src/sheet/validate.js';
import { canon, fcell, rect, sheet, tp1Base, workbook, STYLE_BOLD } from './fixtures.js';

function codeOf(f: () => unknown): string | undefined {
  try {
    f();
  } catch (e) {
    return e instanceof OpenDocexError ? e.code : 'not-an-OpenDocexError';
  }
  return undefined;
}

const okOps = (x: unknown): SheetOp[] => validateSheetOps(x);
const rejected = (x: unknown): void => expect(codeOf(() => validateSheetOps(x))).toBe('PROTOCOL_OP_REJECTED');
const accepted = (x: unknown): void => {
  expect(() => validateSheetOps(x)).not.toThrow();
};

const setOne = (patch: Record<string, unknown>): unknown => [{ type: 'setCells', sheetId: 'sa', cells: [{ r: 0, c: 0, ...patch }] }];
const structural = (extra: Record<string, unknown>): unknown => [
  { type: 'insertRows', sheetId: 'sa', sheetName: 'Alpha', at: 0, count: 1, ...extra },
];
const addSheet = (extra: Record<string, unknown>): unknown => [
  { type: 'addSheet', sheet: { id: 'n1', name: 'New', order: 'c', rowCount: 10, colCount: 10, ...extra } },
];
const defineStyle = (style: unknown): unknown => [{ type: 'defineStyle', styleId: 's1', style }];

describe('validateOps: shape', () => {
  it.each([[undefined], [null], [{}], ['x'], [5], [[]], [[null]], [[1]], [['setCells']], [[[]]]])('rejects %j', (x) => {
    rejected(x);
  });

  it('rejects an unknown or missing type', () => {
    rejected([{ type: 'nope' }]);
    rejected([{}]);
    rejected([{ type: 5 }]);
    rejected([{ type: 'setcells', sheetId: 'sa', cells: [] }]);
  });

  it('accepts one op of each type and returns it unchanged', () => {
    const ops: SheetOp[] = [
      { type: 'setCells', sheetId: 'sa', cells: [{ r: 0, c: 1, v: 1, f: 'A1', s: 'st' }, { r: 2, c: 3, v: null, f: null, s: null }] },
      { type: 'insertRows', sheetId: 'sa', sheetName: 'Alpha', at: 0, count: 2 },
      { type: 'deleteRows', sheetId: 'sa', sheetName: 'Alpha', at: 1, count: 1 },
      { type: 'insertCols', sheetId: 'sa', sheetName: 'Alpha', at: 2, count: 3 },
      { type: 'deleteCols', sheetId: 'sa', sheetName: 'Alpha', at: 3, count: 1 },
      { type: 'addSheet', sheet: { id: 'n1', name: 'New', order: 'c', rowCount: 100, colCount: 26 } },
      { type: 'removeSheet', sheetId: 'sa', name: 'Alpha' },
      { type: 'renameSheet', sheetId: 'sa', name: 'New', prevName: 'Alpha' },
      { type: 'moveSheet', sheetId: 'sa', order: 'aV' },
      { type: 'mergeCells', sheetId: 'sa', range: rect(0, 0, 1, 1) },
      { type: 'unmergeCells', sheetId: 'sa', ranges: [rect(0, 0, 1, 1), rect(3, 3, 3, 3)] },
      { type: 'setColWidth', sheetId: 'sa', col: 4, width: 20 },
      { type: 'setColWidth', sheetId: 'sa', col: 4, width: null },
      { type: 'setRowHeight', sheetId: 'sa', row: 4, height: 20 },
      { type: 'setRowHeight', sheetId: 'sa', row: 4, height: null },
      { type: 'setFrozen', sheetId: 'sa', rows: 1, cols: 2 },
      { type: 'defineStyle', styleId: 'st', style: { font: { bold: true }, numFmt: '0.00' } },
    ];
    expect(okOps(ops)).toEqual(ops);
    expect(okOps(JSON.parse(JSON.stringify(ops)))).toEqual(ops);
  });

  it('strips unknown fields at every level (L7)', () => {
    const dirty = [
      {
        type: 'setCells',
        sheetId: 'sa',
        extra: 1,
        cells: [{ r: 0, c: 0, v: { e: '#N/A', x: 1 }, f: 'A1', z: 'z', s: 'st' }],
      },
      { type: 'mergeCells', sheetId: 'sa', range: { ...rect(0, 0, 1, 1), x: 1 }, y: 2 },
      { type: 'addSheet', sheet: { id: 'n', name: 'N', order: 'c', rowCount: 1, colCount: 1, zoom: 3 }, q: 1 },
      { type: 'defineStyle', styleId: 'st', style: { font: { bold: true, blink: true }, fill: { color: '#ffffff', x: 1 }, weird: 1 } },
    ];
    expect(okOps(dirty)).toEqual([
      { type: 'setCells', sheetId: 'sa', cells: [{ r: 0, c: 0, v: { e: '#N/A' }, f: 'A1', s: 'st' }] },
      { type: 'mergeCells', sheetId: 'sa', range: rect(0, 0, 1, 1) },
      { type: 'addSheet', sheet: { id: 'n', name: 'N', order: 'c', rowCount: 1, colCount: 1 } },
      { type: 'defineStyle', styleId: 'st', style: { font: { bold: true }, fill: { color: '#ffffff' } } },
    ]);
  });

  it('returns new objects and does not change its input', () => {
    const input = [{ type: 'setCells', sheetId: 'sa', cells: [{ r: 0, c: 0, v: 1, junk: 1 }] }];
    const before = JSON.stringify(input);
    const out = okOps(input);
    expect(JSON.stringify(input)).toBe(before);
    expect(out[0]).not.toBe(input[0]);
  });

  it('ignores a __proto__ key and does not pollute the prototype', () => {
    const json = '[{"type":"setCells","sheetId":"sa","cells":[{"r":0,"c":0,"v":1,"__proto__":{"polluted":true}}],"__proto__":{"polluted":true}}]';
    const out = okOps(JSON.parse(json));
    expect(Object.keys(out[0] as object)).toEqual(['type', 'sheetId', 'cells']);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect(Object.getPrototypeOf(out[0])).toBe(Object.prototype);
  });

  it('rejects an op that is not a plain object', () => {
    rejected([new Map()]);
    rejected([Object.create({ type: 'removeSheet' })]);
    class Op {
      type = 'removeSheet';
      sheetId = 'sa';
      name = 'Alpha';
    }
    rejected([new Op()]);
  });

  it('throws OpenDocexError PROTOCOL_OP_REJECTED, with a message that names the problem', () => {
    try {
      validateSheetOps([{ type: 'setCells', sheetId: 'sa', cells: [{ r: -1, c: 0, v: 1 }] }]);
      expect.unreachable();
    } catch (e) {
      expect(OpenDocexError.is(e, 'PROTOCOL_OP_REJECTED')).toBe(true);
      expect((e as Error).message).toContain('patch r');
    }
  });
});

describe('validateOps: sheet names (1–31 characters, none of \\ / ? * [ ] :, no leading or trailing quote)', () => {
  it('accepts 1 and 31 characters, rejects 0 and 32', () => {
    for (const n of ['a', 'x'.repeat(31)]) accepted(structural({ sheetName: n }));
    for (const n of ['', 'x'.repeat(32)]) rejected(structural({ sheetName: n }));
  });

  it.each(['\\', '/', '?', '*', '[', ']', ':'])('rejects %s', (ch) => {
    rejected(structural({ sheetName: `a${ch}b` }));
    rejected(structural({ sheetName: ch }));
  });

  it('rejects a leading or trailing apostrophe, accepts an inner one', () => {
    rejected(structural({ sheetName: "'a" }));
    rejected(structural({ sheetName: "a'" }));
    accepted(structural({ sheetName: "a'b" }));
    accepted(structural({ sheetName: "It's mine" }));
  });

  it('applies to every op that carries a name', () => {
    rejected([{ type: 'removeSheet', sheetId: 'sa', name: 'a:b' }]);
    rejected([{ type: 'renameSheet', sheetId: 'sa', name: 'ok', prevName: 'a/b' }]);
    rejected([{ type: 'renameSheet', sheetId: 'sa', name: 'a?b', prevName: 'ok' }]);
    rejected(addSheet({ name: 'a*b' }));
    rejected(addSheet({ name: '' }));
    accepted(addSheet({ name: 'x'.repeat(31) }));
  });

  it('isValidSheetName rejects non-strings', () => {
    expect(isValidSheetName(5)).toBe(false);
    expect(isValidSheetName(null)).toBe(false);
    expect(isValidSheetName('ok')).toBe(true);
  });
});

describe('validateOps: formulas and values', () => {
  it('a formula is at most 8192 characters with no leading =', () => {
    accepted(setOne({ f: 'A'.repeat(8192) }));
    rejected(setOne({ f: 'A'.repeat(8193) }));
    rejected(setOne({ f: '=A1' }));
    accepted(setOne({ f: 'A1=B1' }));
    accepted(setOne({ f: null }));
    rejected(setOne({ f: 5 }));
  });

  it('a string value is at most 32767 characters', () => {
    accepted(setOne({ v: 'x'.repeat(32767) }));
    rejected(setOne({ v: 'x'.repeat(32768) }));
    accepted(setOne({ v: '' }));
  });

  it('numbers must be finite', () => {
    for (const v of [0, -0, 1.5, -2e300, Number.MAX_VALUE]) accepted(setOne({ v }));
    for (const v of [NaN, Infinity, -Infinity]) rejected(setOne({ v }));
  });

  it('a value is a number, a string, a boolean or an error', () => {
    accepted(setOne({ v: true }));
    accepted(setOne({ v: false }));
    accepted(setOne({ v: null }));
    for (const e of ['#NULL!', '#DIV/0!', '#VALUE!', '#REF!', '#NAME?', '#NUM!', '#N/A']) accepted(setOne({ v: { e } }));
    rejected(setOne({ v: { e: '#SPILL!' } }));
    rejected(setOne({ v: { e: 'oops' } }));
    rejected(setOne({ v: {} }));
    rejected(setOne({ v: { e: 5 } }));
    rejected(setOne({ v: [] }));
    rejected(setOne({ v: undefined, f: 5 }));
  });

  it('an absent field means unchanged and null means clear, both valid', () => {
    expect(okOps(setOne({}))).toEqual([{ type: 'setCells', sheetId: 'sa', cells: [{ r: 0, c: 0 }] }]);
    expect(okOps(setOne({ v: null, f: null, s: null }))).toEqual([
      { type: 'setCells', sheetId: 'sa', cells: [{ r: 0, c: 0, v: null, f: null, s: null }] },
    ]);
  });
});

describe('validateOps: ids and order keys', () => {
  const ids = [
    ['a', true],
    ['A-z_0', true],
    ['x'.repeat(64), true],
    ['x'.repeat(65), false],
    ['', false],
    ['a b', false],
    ['a.b', false],
    ['é', false],
    ['a/b', false],
  ] as const;

  it.each(ids)('sheetId %j', (id, valid) => {
    const input = [{ type: 'removeSheet', sheetId: id, name: 'ok' }];
    if (valid) accepted(input);
    else rejected(input);
  });

  it.each(ids)('styleId %j and a patch style %j', (id, valid) => {
    const a = [{ type: 'defineStyle', styleId: id, style: {} }];
    const b = setOne({ s: id });
    for (const input of [a, b]) {
      if (valid) accepted(input);
      else rejected(input);
    }
  });

  it('a sheetId must be a string', () => {
    rejected([{ type: 'removeSheet', sheetId: 5, name: 'ok' }]);
    rejected([{ type: 'removeSheet', name: 'ok' }]);
  });

  it.each([
    ['a', true],
    ['0aZ', true],
    ['x'.repeat(64), true],
    ['x'.repeat(65), false],
    ['', false],
    ['a-b', false],
    ['a_b', false],
    ['a b', false],
  ] as const)('order key %j', (key, valid) => {
    const inputs = [[{ type: 'moveSheet', sheetId: 'sa', order: key }], addSheet({ order: key })];
    for (const input of inputs) {
      if (valid) accepted(input);
      else rejected(input);
    }
  });
});

describe('validateOps: counts and indices', () => {
  it('at, r, c, col, row and the frozen sizes are safe integers of at least 0', () => {
    accepted(structural({ at: 0 }));
    accepted(structural({ at: Number.MAX_SAFE_INTEGER }));
    for (const at of [-1, 1.5, Number.MAX_SAFE_INTEGER + 1, NaN, Infinity, '1', null]) rejected(structural({ at }));
    for (const x of [-1, 1.5, 2 ** 53]) {
      rejected(setOne({ r: x }));
      rejected(setOne({ c: x }));
      rejected([{ type: 'setColWidth', sheetId: 'sa', col: x, width: 1 }]);
      rejected([{ type: 'setRowHeight', sheetId: 'sa', row: x, height: 1 }]);
      rejected([{ type: 'setFrozen', sheetId: 'sa', rows: x, cols: 0 }]);
      rejected([{ type: 'setFrozen', sheetId: 'sa', rows: 0, cols: x }]);
    }
    accepted(setOne({ r: 0, c: 0 }));
    accepted(setOne({ r: Number.MAX_SAFE_INTEGER, c: Number.MAX_SAFE_INTEGER }));
    accepted([{ type: 'setFrozen', sheetId: 'sa', rows: 0, cols: 0 }]);
  });

  it('count is a safe integer of at least 1', () => {
    accepted(structural({ count: 1 }));
    accepted(structural({ count: Number.MAX_SAFE_INTEGER }));
    for (const count of [0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1, '1']) rejected(structural({ count }));
    for (const type of ['insertRows', 'deleteRows', 'insertCols', 'deleteCols']) {
      accepted([{ type, sheetId: 'sa', sheetName: 'Alpha', at: 0, count: 1 }]);
      rejected([{ type, sheetId: 'sa', sheetName: 'Alpha', at: 0, count: 0 }]);
    }
  });

  it('rowCount is 1..1048576 and colCount is 1..16384', () => {
    for (const rowCount of [1, 1048576]) accepted(addSheet({ rowCount }));
    for (const rowCount of [0, 1048577, -1, 1.5]) rejected(addSheet({ rowCount }));
    for (const colCount of [1, 16384]) accepted(addSheet({ colCount }));
    for (const colCount of [0, 16385, -1, 1.5]) rejected(addSheet({ colCount }));
  });

  it('a range for mergeCells has at least 2 cells and is normalized', () => {
    const merge = (range: unknown): unknown => [{ type: 'mergeCells', sheetId: 'sa', range }];
    accepted(merge(rect(0, 0, 0, 1)));
    accepted(merge(rect(0, 0, 1, 0)));
    accepted(merge(rect(2, 2, 5, 9)));
    rejected(merge(rect(0, 0, 0, 0))); // one cell
    rejected(merge(rect(3, 3, 3, 3)));
    rejected(merge(rect(2, 0, 1, 1))); // r0 > r1
    rejected(merge(rect(0, 2, 1, 1))); // c0 > c1
    rejected(merge(rect(-1, 0, 1, 1)));
    rejected(merge({ r0: 0, c0: 0, r1: 1 }));
    rejected(merge(null));
    rejected(merge([0, 0, 1, 1]));
  });

  it('ranges for unmergeCells are normalized but may be 1 × 1', () => {
    const unmerge = (...ranges: unknown[]): unknown => [{ type: 'unmergeCells', sheetId: 'sa', ranges }];
    accepted(unmerge(rect(0, 0, 0, 0)));
    accepted(unmerge());
    rejected(unmerge(rect(1, 0, 0, 0)));
    rejected(unmerge(rect(0, 0, 1, 1), 'x'));
    rejected([{ type: 'unmergeCells', sheetId: 'sa', ranges: 'x' }]);
  });
});

describe('validateOps: dimensions', () => {
  it('a column width is 0..2000 pt or null', () => {
    const w = (width: unknown): unknown => [{ type: 'setColWidth', sheetId: 'sa', col: 0, width }];
    for (const width of [0, 0.5, 2000, null]) accepted(w(width));
    for (const width of [-0.1, 2000.1, 2001, NaN, Infinity, '5', undefined]) rejected(w(width));
  });

  it('a row height is 0..409 pt or null', () => {
    const h = (height: unknown): unknown => [{ type: 'setRowHeight', sheetId: 'sa', row: 0, height }];
    for (const height of [0, 12.75, 409, null]) accepted(h(height));
    for (const height of [-1, 409.5, 410, NaN, '5', undefined]) rejected(h(height));
  });
});

describe('validateOps: styles', () => {
  it('colours are #rrggbb', () => {
    for (const color of ['#000000', '#ffffff', '#12abef']) {
      accepted(defineStyle({ fill: { color } }));
      accepted(defineStyle({ font: { color } }));
      accepted(defineStyle({ border: { top: { style: 'thin', color } } }));
    }
    for (const color of ['#fff', '#12345', '#1234567', 'ffffff', '#GGGGGG', '#FFFFFF', 'red', 'rgb(0,0,0)', '', 5, null]) {
      rejected(defineStyle({ fill: { color } }));
      rejected(defineStyle({ font: { color } }));
    }
    rejected(defineStyle({ fill: {} }));
  });

  it('a font size is 1..409', () => {
    for (const size of [1, 10.5, 409]) accepted(defineStyle({ font: { size } }));
    for (const size of [0, 0.9, 409.1, 410, NaN, '10', null]) rejected(defineStyle({ font: { size } }));
  });

  it('a font family follows the text_style rule', () => {
    for (const family of ['Arial', 'Times New Roman', 'Noto Sans (CJK)', 'A&B+C-1.0_x', 'x'.repeat(64), '宋体']) {
      accepted(defineStyle({ font: { family } }));
    }
    for (const family of ['', 'x'.repeat(65), 'a;b', 'a"b', "a'b", 'a<b', 'a\nb', 5]) rejected(defineStyle({ font: { family } }));
  });

  it('numFmt is at most 255 characters', () => {
    accepted(defineStyle({ numFmt: 'x'.repeat(255) }));
    rejected(defineStyle({ numFmt: 'x'.repeat(256) }));
    accepted(defineStyle({ numFmt: '' }));
    rejected(defineStyle({ numFmt: 5 }));
  });

  it('booleans, borders and alignment are checked', () => {
    accepted(defineStyle({ font: { bold: true, italic: false, underline: true, strike: false } }));
    for (const k of ['bold', 'italic', 'underline', 'strike']) rejected(defineStyle({ font: { [k]: 1 } }));
    for (const style of ['thin', 'medium', 'thick', 'dashed', 'dotted', 'double']) {
      accepted(defineStyle({ border: { left: { style, color: '#000000' } } }));
    }
    rejected(defineStyle({ border: { left: { style: 'wavy', color: '#000000' } } }));
    rejected(defineStyle({ border: { left: { style: 'thin' } } }));
    // An unknown side is not one of the four, so it is stripped like any unknown field.
    expect(okOps(defineStyle({ border: { middle: { style: 'thin', color: '#000000' } } }))).toEqual([
      { type: 'defineStyle', styleId: 's1', style: { border: {} } },
    ]);
  });

  it('alignment values are from the lists', () => {
    for (const h of ['left', 'center', 'right', 'justify']) accepted(defineStyle({ align: { h } }));
    for (const v of ['top', 'middle', 'bottom']) accepted(defineStyle({ align: { v } }));
    accepted(defineStyle({ align: { wrap: true } }));
    rejected(defineStyle({ align: { h: 'start' } }));
    rejected(defineStyle({ align: { v: 'center' } }));
    rejected(defineStyle({ align: { wrap: 'yes' } }));
    rejected(defineStyle(null));
    rejected(defineStyle('bold'));
    rejected(defineStyle({ font: null }));
  });
});

describe('validateWorkbook', () => {
  const good = (): Record<string, unknown> => JSON.parse(canon(tp1Base())) as Record<string, unknown>;
  const rejectedWb = (j: unknown): void => expect(codeOf(() => validateWorkbook(j))).toBe('DOCUMENT_FAULTED');
  const sheetOf = (j: Record<string, unknown>, i = 0): Record<string, unknown> => (j.sheets as Array<Record<string, unknown>>)[i] as Record<string, unknown>;

  it('accepts a good snapshot and gives back an equal workbook', () => {
    const wb = validateWorkbook(good());
    expect(canon(wb)).toBe(canon(tp1Base()));
  });

  it('rebuilds every dictionary with a null prototype, and copies the arrays', () => {
    const j = good();
    const wb = validateWorkbook(j);
    expect(Object.getPrototypeOf(wb.styles)).toBe(null);
    for (const s of wb.sheets) {
      expect(Object.getPrototypeOf(s.cells)).toBe(null);
      expect(Object.getPrototypeOf(s.colWidths)).toBe(null);
      expect(Object.getPrototypeOf(s.rowHeights)).toBe(null);
      for (const row of Object.values(s.cells)) expect(Object.getPrototypeOf(row)).toBe(null);
    }
    expect(wb.sheets[0]?.merges).not.toBe(sheetOf(j).merges);
  });

  it('strips unknown fields', () => {
    const j = good();
    j.extra = 1;
    const s = sheetOf(j);
    s.zoom = 2;
    (s.frozen as Record<string, unknown>).x = 1;
    ((s.cells as Record<string, Record<string, Record<string, unknown>>>)['0'] as Record<string, Record<string, unknown>>)['0']!.junk = 1;
    expect(canon(validateWorkbook(j))).toBe(canon(tp1Base()));
  });

  it('an own key named __proto__, constructor or prototype is not an index, so a dictionary of indices rejects it', () => {
    // `JSON.parse` makes `__proto__` an own key; a plain assignment would set the prototype instead.
    const own = (o: object, key: string, value: unknown): void => {
      Object.defineProperty(o, key, { value, enumerable: true, configurable: true, writable: true });
    };
    for (const key of ['__proto__', 'constructor', 'prototype']) {
      const j = good();
      own(sheetOf(j).cells as object, key, { '0': { v: 1 } });
      rejectedWb(j);
      const k = good();
      own(sheetOf(k).colWidths as object, key, 5);
      rejectedWb(k);
      const m = good();
      own(sheetOf(m).rowHeights as object, key, 5);
      rejectedWb(m);
      const n = good();
      own((sheetOf(n).cells as Record<string, object>)['0'] as object, key, { v: 1 });
      rejectedWb(n);
    }
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });

  it('a style id may be __proto__: it is an ordinary key of a null-prototype table and pollutes nothing', () => {
    const j = good();
    Object.defineProperty(j.styles, '__proto__', { value: { font: { bold: true } }, enumerable: true, configurable: true, writable: true });
    ((sheetOf(j).cells as Record<string, Record<string, Record<string, unknown>>>)['0'] as Record<string, Record<string, unknown>>)['0']!.s = '__proto__';
    const wb = validateWorkbook(j);
    expect(Object.getPrototypeOf(wb.styles)).toBe(null);
    expect(Object.keys(wb.styles)).toContain('__proto__');
    expect(wb.styles['__proto__']).toEqual({ font: { bold: true } });
    expect(wb.sheets[0]?.cells['0']?.['0']?.s).toBe('__proto__');
    expect(({} as Record<string, unknown>).font).toBeUndefined();
  });

  it('sorts sheets by (order, id) and merges by position', () => {
    const j = good();
    (j.sheets as unknown[]).reverse();
    expect(validateWorkbook(j).sheets.map((s) => s.id)).toEqual(['sa', 'sb']);
    const tie = workbook([sheet('b', 'B', 'x', 1, 1), sheet('a', 'A', 'x', 1, 1)]);
    expect(validateWorkbook(JSON.parse(canon(tie))).sheets.map((s) => s.id)).toEqual(['a', 'b']);
    const merges = workbook([sheet('s', 'S', 'a', 9, 9, {}, { merges: [rect(5, 5, 6, 6), rect(0, 0, 1, 1)] })]);
    expect(validateWorkbook(JSON.parse(canon(merges))).sheets[0]?.merges).toEqual([rect(0, 0, 1, 1), rect(5, 5, 6, 6)]);
  });

  it('drops empty cells and empty rows, and tolerates duplicate sheet names', () => {
    const j = good();
    const s = sheetOf(j);
    s.rowCount = 10;
    const cells = s.cells as Record<string, Record<string, unknown>>;
    cells['7'] = { '3': {}, '4': {} }; // cells with no field
    cells['8'] = {}; // a row with no cell
    const wb = validateWorkbook(j);
    expect(Object.keys(wb.sheets[0]?.cells ?? {})).toEqual(['0', '1', '2', '3', '4']);
    const dup = workbook([sheet('a', 'Same', 'a', 1, 1), sheet('b', 'SAME', 'b', 1, 1)]);
    expect(validateWorkbook(JSON.parse(canon(dup))).sheets).toHaveLength(2);
  });

  describe('limits', () => {
    const mutate = (f: (s: Record<string, unknown>, j: Record<string, unknown>) => void): void => {
      const j = good();
      f(sheetOf(j), j);
      rejectedWb(j);
    };
    const valid = (f: (s: Record<string, unknown>, j: Record<string, unknown>) => void): void => {
      const j = good();
      f(sheetOf(j), j);
      expect(() => validateWorkbook(j)).not.toThrow();
    };

    it.each([null, undefined, [], 'x', 5, {}, { sheets: [] }, { sheets: [], styles: {} }, { sheets: 'x', styles: {} }])('rejects %j', (j) => {
      rejectedWb(j);
    });

    it('rowCount 1..1048576 and colCount 1..16384', () => {
      valid((s) => {
        s.rowCount = 1048576;
        s.colCount = 16384;
      });
      for (const rowCount of [0, 1048577, 1.5, '5']) mutate((s) => (s.rowCount = rowCount));
      for (const colCount of [0, 16385, -1]) mutate((s) => (s.colCount = colCount));
    });

    it('a cell must be inside the sheet, and its keys are canonical decimals', () => {
      valid((s) => {
        s.rowCount = 1048576;
        (s.cells as Record<string, unknown>)['1048575'] = { '0': { v: 1 } };
      });
      mutate((s) => ((s.cells as Record<string, unknown>)['5'] = { '0': { v: 1 } })); // rowCount is 5
      mutate((s) => ((s.cells as Record<string, unknown>)['0'] = { '5': { v: 1 } })); // colCount is 5
      for (const key of ['01', '-1', '1.5', '1e2', ' 1', 'a', '']) mutate((s) => ((s.cells as Record<string, unknown>)[key] = { '0': { v: 1 } }));
      mutate((s) => ((s.cells as Record<string, unknown>)['0'] = { '04': { v: 1 } }));
    });

    it('cell fields obey the op limits', () => {
      const setCell = (cell: unknown) => (s: Record<string, unknown>) => ((s.cells as Record<string, Record<string, unknown>>)['2'] as Record<string, unknown>)['0'] = cell;
      valid(setCell({ f: 'A'.repeat(8192) }));
      mutate(setCell({ f: 'A'.repeat(8193) }));
      mutate(setCell({ f: '=A1' }));
      valid(setCell({ v: 'x'.repeat(32767) }));
      mutate(setCell({ v: 'x'.repeat(32768) }));
      mutate(setCell({ v: null }));
      mutate(setCell({ v: { e: '#SPILL!' } }));
      mutate(setCell('x'));
      mutate(setCell(null));
      mutate(setCell({ s: 'nope' })); // a style that is not defined
      mutate(setCell({ s: 5 }));
      valid(setCell({ s: 'st1' }));
    });

    it('names, ids and order keys', () => {
      valid((s) => (s.name = 'x'.repeat(31)));
      mutate((s) => (s.name = 'x'.repeat(32)));
      mutate((s) => (s.name = 'a:b'));
      mutate((s) => (s.name = ''));
      valid((s) => (s.id = 'x'.repeat(64)));
      mutate((s) => (s.id = 'x'.repeat(65)));
      mutate((s) => (s.order = ''));
      mutate((s) => (s.order = 'a-b'));
      mutate((_s, j) => ((j.sheets as Array<Record<string, unknown>>)[1]!.id = 'sa')); // duplicate id
    });

    it('merges are inside the sheet, normalized, at least 2 cells and never overlap', () => {
      valid((s) => (s.merges = [rect(0, 0, 4, 4)]));
      mutate((s) => (s.merges = [rect(0, 0, 5, 4)]));
      mutate((s) => (s.merges = [rect(0, 0, 4, 5)]));
      mutate((s) => (s.merges = [rect(2, 2, 2, 2)]));
      mutate((s) => (s.merges = [rect(3, 0, 2, 1)]));
      mutate((s) => (s.merges = [rect(0, 0, 1, 1), rect(1, 1, 2, 2)]));
      mutate((s) => (s.merges = [rect(1, 1, 2, 2), rect(0, 0, 1, 1)]));
      mutate((s) => (s.merges = [rect(0, 0, 3, 3), rect(1, 1, 1, 2)]));
      valid((s) => (s.merges = [rect(0, 0, 1, 1), rect(2, 0, 3, 1), rect(0, 2, 1, 3)]));
      mutate((s) => (s.merges = 'x'));
    });

    it('widths 0..2000 and heights 0..409, with keys inside the sheet', () => {
      valid((s) => (s.colWidths = { '4': 2000, '0': 0 }));
      mutate((s) => (s.colWidths = { '1': 2001 }));
      mutate((s) => (s.colWidths = { '5': 10 }));
      mutate((s) => (s.colWidths = { '1': -1 }));
      mutate((s) => (s.colWidths = { '1': null }));
      valid((s) => (s.rowHeights = { '4': 409, '0': 0 }));
      mutate((s) => (s.rowHeights = { '1': 410 }));
      mutate((s) => (s.rowHeights = { '5': 10 }));
    });

    it('frozen rows ≤ rowCount and cols ≤ colCount', () => {
      valid((s) => (s.frozen = { rows: 5, cols: 5 }));
      mutate((s) => (s.frozen = { rows: 6, cols: 0 }));
      mutate((s) => (s.frozen = { rows: 0, cols: 6 }));
      mutate((s) => (s.frozen = { rows: -1, cols: 0 }));
      mutate((s) => (s.frozen = null));
    });

    it('styles are checked like defineStyle, and their ids too', () => {
      mutate((_s, j) => ((j.styles as Record<string, unknown>).bad = { fill: { color: 'red' } }));
      mutate((_s, j) => ((j.styles as Record<string, unknown>)['bad id'] = {}));
      mutate((_s, j) => ((j.styles as Record<string, unknown>).bad = { font: { size: 0 } }));
      valid((_s, j) => ((j.styles as Record<string, unknown>).fine = { font: { size: 409 } }));
      mutate((_s, j) => (j.styles = []));
    });
  });

  it('is what SheetOtType.deserializeSnapshot does, and it survives a JSON round trip', () => {
    const wb = tp1Base();
    expect(canon(SheetOtType.deserializeSnapshot(JSON.parse(JSON.stringify(SheetOtType.serializeSnapshot(wb)))))).toBe(canon(wb));
    expect(codeOf(() => SheetOtType.deserializeSnapshot({ sheets: [], styles: {} }))).toBe('DOCUMENT_FAULTED');
    const f = workbook([sheet('s', 'S', 'a', 2, 2, { '0,0': fcell('A1', 1) })], { st1: STYLE_BOLD });
    expect(canon(validateWorkbook(JSON.parse(canon(f))))).toBe(canon(f));
  });
});
