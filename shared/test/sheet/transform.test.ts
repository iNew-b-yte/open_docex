/**
 * `transformSheetOp` (LLD Part 1 §9.5). One table test covers every cell of the matrix: for each
 * ordered pair of op types, a concrete pair of ops on one sheet is transformed with `later` and
 * with `earlier`, and the result is compared with the rule's answer worked out by hand. The cells
 * that the matrix marks `=` are checked by the same table (their answer is `[a]`). Then each rule
 * id has its own concrete cases: boundaries, different sheets, and both sides where the rule
 * depends on the side.
 */
import { describe, expect, it } from 'vitest';
import type { CellPatch, SheetOp } from '../../src/sheet/ops.js';
import { transformSheetOp } from '../../src/sheet/transform.js';
import type { Side } from '../../src/sheet/transform.js';
import { op, rect } from './fixtures.js';

type OpType = SheetOp['type'];

const TYPES: OpType[] = [
  'setCells',
  'insertRows',
  'deleteRows',
  'insertCols',
  'deleteCols',
  'addSheet',
  'removeSheet',
  'renameSheet',
  'moveSheet',
  'mergeCells',
  'unmergeCells',
  'setColWidth',
  'setRowHeight',
  'setFrozen',
  'defineStyle',
];

const A = 'Alpha';

/** The op of each type that plays `a` in the table. All are on sheet `sa`, named Alpha. */
const SAMPLE_A: Record<OpType, SheetOp> = {
  setCells: op.set('sa', { r: 1, c: 1, v: 5, f: 'B2' }, { r: 4, c: 4, f: 'Alpha!A5' }),
  insertRows: op.insRows('sa', A, 3, 1),
  deleteRows: op.delRows('sa', A, 3, 2),
  insertCols: op.insCols('sa', A, 3, 1),
  deleteCols: op.delCols('sa', A, 3, 2),
  addSheet: op.add('na', 'Zed', 'c'),
  removeSheet: op.remove('sa', A),
  renameSheet: op.rename('sa', 'Zed', A),
  moveSheet: op.move('sa', 'c'),
  mergeCells: op.merge('sa', rect(2, 1, 4, 3)),
  unmergeCells: op.unmerge('sa', rect(0, 0, 1, 1), rect(3, 3, 4, 4)),
  setColWidth: op.colW('sa', 3, 50),
  setRowHeight: op.rowH('sa', 3, 20),
  setFrozen: op.frozen('sa', 3, 2),
  defineStyle: op.style('st3', { font: { bold: true } }),
};

/** The op of each type that plays `b` in the table. Same sheet, and chosen to meet each rule. */
const SAMPLE_B: Record<OpType, SheetOp> = {
  setCells: op.set('sa', { r: 1, c: 1, v: 9 }, { r: 3, c: 3, s: 'st1' }),
  insertRows: op.insRows('sa', A, 1, 2),
  deleteRows: op.delRows('sa', A, 1, 2),
  insertCols: op.insCols('sa', A, 1, 2),
  deleteCols: op.delCols('sa', A, 1, 2),
  addSheet: op.add('nb', 'zed', 'c'),
  removeSheet: op.remove('sa', A),
  renameSheet: op.rename('sa', 'zed', A),
  moveSheet: op.move('sa', 'a5'),
  mergeCells: op.merge('sa', rect(3, 2, 5, 4)),
  unmergeCells: op.unmerge('sa', rect(0, 0, 1, 1)),
  setColWidth: op.colW('sa', 3, 70),
  setRowHeight: op.rowH('sa', 3, 40),
  setFrozen: op.frozen('sa', 1, 1),
  defineStyle: op.style('st3', { fill: { color: '#ff0000' } }),
};

interface Answer {
  later: SheetOp[];
  earlier: SheetOp[];
}
const both = (ops: SheetOp[]): Answer => ({ later: ops, earlier: ops });

const aSet = SAMPLE_A.setCells;
const set = (...cells: CellPatch[]): SheetOp => op.set('sa', ...cells);

/**
 * The answer of each cell of the matrix that is not `=`, keyed `a/b`. A cell that is missing
 * here is `=` and answers `[a]` on both sides.
 */
const ANSWERS: Record<string, Answer> = {
  // setCells
  'setCells/setCells': {
    // SC, L-4: `a` sets v and f where `b` sets v, so `a` (later) keeps all it sets; `a` (earlier)
    // loses v, and its f becomes a clear because `b` writes the value field of that cell.
    later: [aSet],
    earlier: [set({ r: 1, c: 1, f: null }, { r: 4, c: 4, f: 'Alpha!A5' })],
  },
  'setCells/insertRows': both([set({ r: 3, c: 1, v: 5, f: 'B4' }, { r: 6, c: 4, f: 'Alpha!A7' })]), // P + F
  'setCells/deleteRows': both([set({ r: 2, c: 4, f: 'Alpha!A3' })]), // P (patch 1 deleted) + F
  'setCells/insertCols': both([set({ r: 1, c: 3, v: 5, f: 'D2' }, { r: 4, c: 6, f: 'Alpha!A5' })]),
  'setCells/deleteCols': both([set({ r: 4, c: 2, f: 'Alpha!A5' })]),
  'setCells/removeSheet': both([]), // X
  'setCells/renameSheet': both([set({ r: 1, c: 1, v: 5, f: 'B2' }, { r: 4, c: 4, f: 'zed!A5' })]), // F

  // insertRows and deleteRows
  'insertRows/insertRows': both([op.insRows('sa', A, 5, 1)]), // II
  'insertRows/deleteRows': both([op.insRows('sa', A, 1, 1)]), // ID
  'insertRows/removeSheet': both([]), // X
  'insertRows/renameSheet': both([op.insRows('sa', 'zed', 3, 1)]), // N
  'deleteRows/insertRows': both([op.delRows('sa', A, 5, 2)]), // DI
  'deleteRows/deleteRows': both([op.delRows('sa', A, 1, 2)]), // DD
  'deleteRows/removeSheet': both([]),
  'deleteRows/renameSheet': both([op.delRows('sa', 'zed', 3, 2)]),

  // insertCols and deleteCols
  'insertCols/insertCols': both([op.insCols('sa', A, 5, 1)]),
  'insertCols/deleteCols': both([op.insCols('sa', A, 1, 1)]),
  'insertCols/removeSheet': both([]),
  'insertCols/renameSheet': both([op.insCols('sa', 'zed', 3, 1)]),
  'deleteCols/insertCols': both([op.delCols('sa', A, 5, 2)]),
  'deleteCols/deleteCols': both([op.delCols('sa', A, 1, 2)]),
  'deleteCols/removeSheet': both([]),
  'deleteCols/renameSheet': both([op.delCols('sa', 'zed', 3, 2)]),

  // addSheet: NC
  'addSheet/addSheet': {
    later: [op.add('na', 'Zed (2)', 'c')],
    earlier: [op.rename('nb', 'zed (2)', 'zed'), SAMPLE_A.addSheet],
  },
  'addSheet/renameSheet': {
    later: [op.add('na', 'Zed (2)', 'c')],
    earlier: [op.rename('sa', 'zed (2)', 'zed'), SAMPLE_A.addSheet],
  },

  // removeSheet
  'removeSheet/removeSheet': both([]),
  'removeSheet/renameSheet': both([op.remove('sa', 'zed')]), // N

  // renameSheet
  'renameSheet/addSheet': {
    later: [op.rename('sa', 'Zed (2)', A)],
    earlier: [op.rename('nb', 'zed (2)', 'zed'), SAMPLE_A.renameSheet],
  }, // NC
  'renameSheet/removeSheet': both([]), // X
  'renameSheet/renameSheet': { later: [op.rename('sa', 'Zed', 'zed')], earlier: [] }, // same sheet: LW

  // moveSheet
  'moveSheet/removeSheet': both([]),
  'moveSheet/moveSheet': { later: [SAMPLE_A.moveSheet], earlier: [] }, // LW

  // mergeCells
  'mergeCells/insertRows': both([op.merge('sa', rect(4, 1, 6, 3))]), // P (range)
  'mergeCells/deleteRows': both([op.merge('sa', rect(1, 1, 2, 3))]),
  'mergeCells/insertCols': both([op.merge('sa', rect(2, 3, 4, 5))]),
  'mergeCells/deleteCols': both([op.merge('sa', rect(2, 1, 4, 1))]),
  'mergeCells/removeSheet': both([]),
  'mergeCells/mergeCells': {
    later: [op.unmerge('sa', rect(3, 2, 5, 4)), SAMPLE_A.mergeCells], // MO
    earlier: [],
  },

  // unmergeCells
  'unmergeCells/insertRows': both([op.unmerge('sa', rect(0, 0, 3, 1), rect(5, 3, 6, 4))]), // P (each range)
  'unmergeCells/deleteRows': both([op.unmerge('sa', rect(0, 0, 0, 1), rect(1, 3, 2, 4))]),
  'unmergeCells/insertCols': both([op.unmerge('sa', rect(0, 0, 1, 3), rect(3, 5, 4, 6))]),
  'unmergeCells/deleteCols': both([op.unmerge('sa', rect(0, 0, 1, 0), rect(3, 1, 4, 2))]),
  'unmergeCells/removeSheet': both([]),
  'unmergeCells/mergeCells': both([op.unmerge('sa', rect(0, 0, 1, 1))]), // UM

  // setColWidth and setRowHeight
  'setColWidth/insertCols': both([op.colW('sa', 5, 50)]), // P (col)
  'setColWidth/deleteCols': both([op.colW('sa', 1, 50)]),
  'setColWidth/removeSheet': both([]),
  'setColWidth/setColWidth': { later: [SAMPLE_A.setColWidth], earlier: [] }, // same col: LW
  'setRowHeight/insertRows': both([op.rowH('sa', 5, 20)]), // P (row)
  'setRowHeight/deleteRows': both([op.rowH('sa', 1, 20)]),
  'setRowHeight/removeSheet': both([]),
  'setRowHeight/setRowHeight': { later: [SAMPLE_A.setRowHeight], earlier: [] },

  // setFrozen: FR
  'setFrozen/insertRows': both([op.frozen('sa', 5, 2)]),
  'setFrozen/deleteRows': both([op.frozen('sa', 1, 2)]),
  'setFrozen/insertCols': both([op.frozen('sa', 3, 4)]),
  'setFrozen/deleteCols': both([op.frozen('sa', 3, 1)]),
  'setFrozen/removeSheet': both([]),
  'setFrozen/setFrozen': { later: [SAMPLE_A.setFrozen], earlier: [] },

  // defineStyle
  'defineStyle/defineStyle': { later: [SAMPLE_A.defineStyle], earlier: [] },
};

const PAIRS = TYPES.flatMap((a) => TYPES.map((b) => [a, b] as const));

describe('transformSheetOp: the §9.5 matrix, every op pair', () => {
  it('covers all 15 × 15 pairs, and every cell that is not `=` has an answer', () => {
    expect(PAIRS).toHaveLength(225);
    expect(new Set(PAIRS.map(([a, b]) => `${a}/${b}`)).size).toBe(225);
    for (const key of Object.keys(ANSWERS)) {
      const [a, b] = key.split('/') as [OpType, OpType];
      expect(TYPES).toContain(a);
      expect(TYPES).toContain(b);
    }
  });

  it.each(PAIRS)('%s vs %s', (aType, bType) => {
    const a = SAMPLE_A[aType];
    const b = SAMPLE_B[bType];
    const answer = ANSWERS[`${aType}/${bType}`] ?? both([a]);
    expect(transformSheetOp(a, b, 'later')).toEqual(answer.later);
    expect(transformSheetOp(a, b, 'earlier')).toEqual(answer.earlier);
  });

  it('never changes its inputs and returns a new array', () => {
    for (const [aType, bType] of PAIRS) {
      const a = SAMPLE_A[aType];
      const b = SAMPLE_B[bType];
      const before = JSON.stringify([a, b]);
      const r = transformSheetOp(a, b, 'later');
      transformSheetOp(a, b, 'earlier');
      expect(JSON.stringify([a, b])).toBe(before);
      expect(Array.isArray(r)).toBe(true);
    }
  });
});

describe('X: the earlier op removes the sheet of the later one', () => {
  const gone = op.remove('sa', A);
  const onSa: SheetOp[] = [
    op.set('sa', { r: 0, c: 0, v: 1 }),
    op.insRows('sa', A, 0),
    op.delRows('sa', A, 0),
    op.insCols('sa', A, 0),
    op.delCols('sa', A, 0),
    op.remove('sa', A),
    op.rename('sa', 'X', A),
    op.move('sa', 'c'),
    op.merge('sa', rect(0, 0, 1, 1)),
    op.unmerge('sa', rect(0, 0, 1, 1)),
    op.colW('sa', 0, 5),
    op.rowH('sa', 0, 5),
    op.frozen('sa', 1, 1),
  ];

  it.each(onSa.map((o) => [o.type, o] as const))('%s on the removed sheet becomes nothing', (_t, o) => {
    expect(transformSheetOp(o, gone, 'later')).toEqual([]);
    expect(transformSheetOp(o, gone, 'earlier')).toEqual([]);
  });

  it('ops on another sheet, and the ops with no sheet, are not affected', () => {
    const others: SheetOp[] = [
      op.insRows('sb', 'Beta Sheet', 0),
      op.delCols('sb', 'Beta Sheet', 0),
      op.rename('sb', 'X', 'Beta Sheet'),
      op.move('sb', 'c'),
      op.merge('sb', rect(0, 0, 1, 1)),
      op.unmerge('sb', rect(0, 0, 1, 1)),
      op.colW('sb', 0, 5),
      op.rowH('sb', 0, 5),
      op.frozen('sb', 1, 1),
      op.add('n1', 'New'),
      op.style('s9', {}),
      op.remove('sb', 'Beta Sheet'),
    ];
    for (const o of others) expect(transformSheetOp(o, gone, 'later')).toEqual([o]);
  });

  it('setCells on another sheet is kept and its formulas that refer to the removed sheet become #REF! (F)', () => {
    const a = op.set('sb', { r: 0, c: 0, f: 'Alpha!A1+B2' }, { r: 1, c: 1, f: "'Beta Sheet'!A1" }, { r: 2, c: 2, v: 3 });
    expect(transformSheetOp(a, gone, 'later')).toEqual([
      op.set('sb', { r: 0, c: 0, f: '#REF!+B2' }, { r: 1, c: 1, f: "'Beta Sheet'!A1" }, { r: 2, c: 2, v: 3 }),
    ]);
  });
});

describe('LW: the same target', () => {
  it('moveSheet, setColWidth, setRowHeight, setFrozen and defineStyle: later keeps, earlier drops', () => {
    const cases: SheetOp[][] = [
      [op.move('sa', 'c'), op.move('sa', 'd')],
      [op.colW('sa', 2, 10), op.colW('sa', 2, null)],
      [op.rowH('sa', 2, 10), op.rowH('sa', 2, null)],
      [op.frozen('sa', 1, 2), op.frozen('sa', 3, 0)],
      [op.style('s1', { numFmt: '0' }), op.style('s1', { numFmt: '0.0' })],
    ];
    for (const [a, b] of cases as [SheetOp, SheetOp][]) {
      expect(transformSheetOp(a, b, 'later')).toEqual([a]);
      expect(transformSheetOp(a, b, 'earlier')).toEqual([]);
    }
  });

  it('different targets are independent: another sheet, column, row or style id', () => {
    const cases: SheetOp[][] = [
      [op.move('sa', 'c'), op.move('sb', 'd')],
      [op.colW('sa', 2, 10), op.colW('sa', 3, 10)],
      [op.colW('sa', 2, 10), op.colW('sb', 2, 10)],
      [op.rowH('sa', 2, 10), op.rowH('sa', 3, 10)],
      [op.rowH('sa', 2, 10), op.rowH('sb', 2, 10)],
      [op.frozen('sa', 1, 2), op.frozen('sb', 3, 0)],
      [op.style('s1', {}), op.style('s2', {})],
    ];
    for (const [a, b] of cases as [SheetOp, SheetOp][]) {
      expect(transformSheetOp(a, b, 'later')).toEqual([a]);
      expect(transformSheetOp(a, b, 'earlier')).toEqual([a]);
    }
  });

  it('renameSheet of the same sheet: later keeps and takes the other name as prevName, earlier drops', () => {
    const a = op.rename('sa', 'One', A);
    const b = op.rename('sa', 'Two', A);
    expect(transformSheetOp(a, b, 'later')).toEqual([op.rename('sa', 'One', 'Two')]);
    expect(transformSheetOp(a, b, 'earlier')).toEqual([]);
  });
});

describe('SC: setCells against setCells, per field (§0 L-4)', () => {
  const cell = (r: number, c: number): Pick<CellPatch, 'r' | 'c'> => ({ r, c });
  const earlierWinsNothing = (a: SheetOp, b: SheetOp): SheetOp[] => transformSheetOp(a, b, 'earlier');

  it('another sheet or another cell: unchanged', () => {
    const a = op.set('sa', { ...cell(1, 1), v: 1 });
    expect(transformSheetOp(a, op.set('sb', { ...cell(1, 1), v: 2 }), 'later')).toEqual([a]);
    expect(transformSheetOp(a, op.set('sb', { ...cell(1, 1), v: 2 }), 'earlier')).toEqual([a]);
    expect(transformSheetOp(a, op.set('sa', { ...cell(1, 2), v: 2 }), 'earlier')).toEqual([a]);
  });

  it('the same keys: later keeps everything, earlier loses the shared fields', () => {
    const a = op.set('sa', { ...cell(1, 1), v: 1, f: null, s: 'st1' });
    const b = op.set('sa', { ...cell(1, 1), v: 2, f: 'A1', s: 'st2' });
    expect(transformSheetOp(a, b, 'later')).toEqual([a]);
    expect(earlierWinsNothing(a, b)).toEqual([]);
  });

  it('value and style are separate fields, so a style change survives a value edit', () => {
    const value = op.set('sa', { ...cell(1, 1), v: 1, f: null });
    const style = op.set('sa', { ...cell(1, 1), s: 'st1' });
    for (const side of ['later', 'earlier'] as Side[]) {
      expect(transformSheetOp(value, style, side)).toEqual([value]);
      expect(transformSheetOp(style, value, side)).toEqual([style]);
    }
  });

  it('value and formula are one field: v against f conflicts, and the later write replaces the field', () => {
    const v = op.set('sa', { ...cell(1, 1), v: 7 });
    const f = op.set('sa', { ...cell(1, 1), f: 'A1+1' });
    // `v` later: it keeps v and also clears the formula the earlier op set.
    expect(transformSheetOp(v, f, 'later')).toEqual([op.set('sa', { ...cell(1, 1), v: 7, f: null })]);
    // `v` earlier: it loses v (the later `f` replaces the field), and its own v key is not left behind.
    expect(transformSheetOp(v, f, 'earlier')).toEqual([op.set('sa', { ...cell(1, 1), v: null })]);
  });

  it('a patch left with no fields, and a setCells left with no patches, are removed', () => {
    const a = op.set('sa', { ...cell(1, 1), s: 'st1' }, { ...cell(2, 2), v: 1 });
    const b = op.set('sa', { ...cell(1, 1), s: 'st2' }, { ...cell(2, 2), v: 3 });
    expect(transformSheetOp(a, b, 'earlier')).toEqual([]);
    const c = op.set('sa', { ...cell(1, 1), s: 'st1' }, { ...cell(3, 3), v: 1 });
    expect(transformSheetOp(c, b, 'earlier')).toEqual([op.set('sa', { ...cell(3, 3), v: 1 })]);
  });

  it('a clear (null) is a write like any other value', () => {
    const clear = op.set('sa', { ...cell(1, 1), v: null, f: null });
    const write = op.set('sa', { ...cell(1, 1), v: 4 });
    expect(transformSheetOp(clear, write, 'later')).toEqual([clear]);
    // Earlier: the later write wins v, and the clear of f stays, so the value field ends as the write leaves it.
    expect(transformSheetOp(clear, write, 'earlier')).toEqual([op.set('sa', { ...cell(1, 1), f: null })]);
    const sameKeys = op.set('sa', { ...cell(1, 1), v: 4, f: null });
    expect(transformSheetOp(clear, sameKeys, 'earlier')).toEqual([]);
  });
});

describe('P: index mapping on the same sheet and axis', () => {
  const at = (n: number) => op.set('sa', { r: n, c: n, v: 1 });

  it('setCells: patches move with an insert and go with a delete, and a different sheet is not moved', () => {
    expect(transformSheetOp(at(2), op.insRows('sa', A, 2, 3), 'later')).toEqual([op.set('sa', { r: 5, c: 2, v: 1 })]);
    expect(transformSheetOp(at(1), op.insRows('sa', A, 2, 3), 'later')).toEqual([at(1)]);
    expect(transformSheetOp(at(2), op.delRows('sa', A, 1, 1), 'later')).toEqual([op.set('sa', { r: 1, c: 2, v: 1 })]);
    expect(transformSheetOp(at(2), op.delRows('sa', A, 2, 1), 'later')).toEqual([]);
    expect(transformSheetOp(at(2), op.insCols('sa', A, 0, 2), 'later')).toEqual([op.set('sa', { r: 2, c: 4, v: 1 })]);
    expect(transformSheetOp(at(2), op.delCols('sa', A, 2, 5), 'later')).toEqual([]);
    expect(transformSheetOp(at(2), op.insRows('sb', 'Beta Sheet', 0, 3), 'later')).toEqual([at(2)]);
  });

  it('a row op does not move a column index, and a column op does not move a row index', () => {
    expect(transformSheetOp(op.colW('sa', 3, 5), op.insRows('sa', A, 0, 2), 'later')).toEqual([op.colW('sa', 3, 5)]);
    expect(transformSheetOp(op.rowH('sa', 3, 5), op.insCols('sa', A, 0, 2), 'later')).toEqual([op.rowH('sa', 3, 5)]);
    expect(transformSheetOp(op.colW('sa', 3, 5), op.delRows('sa', A, 0, 2), 'later')).toEqual([op.colW('sa', 3, 5)]);
  });

  it('setColWidth and setRowHeight: before, at and after an insert, and inside a delete', () => {
    const w = (c: number) => op.colW('sa', c, 9);
    expect(transformSheetOp(w(1), op.insCols('sa', A, 2, 2), 'later')).toEqual([w(1)]);
    expect(transformSheetOp(w(2), op.insCols('sa', A, 2, 2), 'later')).toEqual([w(4)]);
    expect(transformSheetOp(w(3), op.insCols('sa', A, 2, 2), 'later')).toEqual([w(5)]);
    expect(transformSheetOp(w(1), op.delCols('sa', A, 2, 2), 'later')).toEqual([w(1)]);
    expect(transformSheetOp(w(2), op.delCols('sa', A, 2, 2), 'later')).toEqual([]);
    expect(transformSheetOp(w(3), op.delCols('sa', A, 2, 2), 'later')).toEqual([]);
    expect(transformSheetOp(w(4), op.delCols('sa', A, 2, 2), 'later')).toEqual([w(2)]);
    const h = (r: number) => op.rowH('sa', r, 9);
    expect(transformSheetOp(h(2), op.insRows('sa', A, 2, 1), 'later')).toEqual([h(3)]);
    expect(transformSheetOp(h(2), op.delRows('sa', A, 2, 1), 'later')).toEqual([]);
  });

  it('mergeCells: rangeInsert grows a range that holds the insert point', () => {
    const m = op.merge('sa', rect(2, 1, 4, 3));
    expect(transformSheetOp(m, op.insRows('sa', A, 5, 2), 'later')).toEqual([m]); // after the range
    expect(transformSheetOp(m, op.insRows('sa', A, 4, 2), 'later')).toEqual([op.merge('sa', rect(2, 1, 6, 3))]); // at the last row
    expect(transformSheetOp(m, op.insRows('sa', A, 3, 2), 'later')).toEqual([op.merge('sa', rect(2, 1, 6, 3))]); // inside
    expect(transformSheetOp(m, op.insRows('sa', A, 2, 2), 'later')).toEqual([op.merge('sa', rect(4, 1, 6, 3))]); // at the first row
    expect(transformSheetOp(m, op.insRows('sa', A, 0, 2), 'later')).toEqual([op.merge('sa', rect(4, 1, 6, 3))]); // before
  });

  it('mergeCells: rangeDelete shrinks a range, and a collapsed or 1×1 merge is removed', () => {
    const m = op.merge('sa', rect(2, 1, 4, 3));
    expect(transformSheetOp(m, op.delRows('sa', A, 0, 1), 'later')).toEqual([op.merge('sa', rect(1, 1, 3, 3))]);
    expect(transformSheetOp(m, op.delRows('sa', A, 3, 1), 'later')).toEqual([op.merge('sa', rect(2, 1, 3, 3))]); // inside
    expect(transformSheetOp(m, op.delRows('sa', A, 2, 3), 'later')).toEqual([]); // all rows deleted
    expect(transformSheetOp(m, op.delRows('sa', A, 0, 5), 'later')).toEqual([]);
    expect(transformSheetOp(m, op.delRows('sa', A, 4, 3), 'later')).toEqual([op.merge('sa', rect(2, 1, 3, 3))]); // tail
    // 1×1: one column wide, two rows, one row deleted.
    const narrow = op.merge('sa', rect(2, 1, 3, 1));
    expect(transformSheetOp(narrow, op.delRows('sa', A, 3, 1), 'later')).toEqual([]);
    expect(transformSheetOp(narrow, op.delCols('sa', A, 5, 1), 'later')).toEqual([narrow]);
    expect(transformSheetOp(m, op.delCols('sa', A, 1, 3), 'later')).toEqual([]);
  });

  it('unmergeCells: each range is mapped, and the ranges that collapse are dropped', () => {
    const u = op.unmerge('sa', rect(0, 0, 1, 1), rect(3, 3, 4, 4));
    expect(transformSheetOp(u, op.delRows('sa', A, 3, 2), 'later')).toEqual([op.unmerge('sa', rect(0, 0, 1, 1))]);
    expect(transformSheetOp(u, op.delRows('sa', A, 0, 5), 'later')).toEqual([]);
    expect(transformSheetOp(u, op.insRows('sa', A, 9, 1), 'later')).toEqual([u]);
  });
});

describe('F: formulas in setCells patches', () => {
  const f = (formula: string, sheetId = 'sa') => op.set(sheetId, { r: 0, c: 0, f: formula });

  it('rewrites references to the changed sheet, on any sheet', () => {
    const b = op.insRows('sa', A, 1, 1);
    // On the changed sheet an unqualified reference is a reference to it.
    expect(transformSheetOp(f('A2'), b, 'later')).toEqual([f('A3')]);
    // On another sheet only a qualified reference is.
    expect(transformSheetOp(f('A2', 'sb'), b, 'later')).toEqual([f('A2', 'sb')]);
    expect(transformSheetOp(f('Alpha!A2+B1', 'sb'), b, 'later')).toEqual([f('Alpha!A3+B1', 'sb')]);
    expect(transformSheetOp(f("'Beta Sheet'!A2", 'sb'), b, 'later')).toEqual([f("'Beta Sheet'!A2", 'sb')]);
  });

  it('a deleted reference becomes #REF! and keeps its sheet prefix', () => {
    const b = op.delRows('sa', A, 1, 1);
    expect(transformSheetOp(f('A2+A3'), b, 'later')).toEqual([f('#REF!+A2')]);
    expect(transformSheetOp(f('Alpha!A2', 'sb'), b, 'later')).toEqual([f('Alpha!#REF!', 'sb')]);
  });

  it('renameSheet rewrites the qualified references to the old name, and removeSheet makes them #REF!', () => {
    expect(transformSheetOp(f('Alpha!A1+A1', 'sb'), op.rename('sa', 'New Name', A), 'later')).toEqual([
      f("'New Name'!A1+A1", 'sb'),
    ]);
    expect(transformSheetOp(f('Alpha!A1+Beta!A1', 'sb'), op.remove('sa', A), 'later')).toEqual([f('#REF!+Beta!A1', 'sb')]);
  });

  it('opaque formulas are kept as they are', () => {
    const b = op.insRows('sa', A, 0, 1);
    expect(transformSheetOp(f('Table1[Col]+Alpha!A1', 'sb'), b, 'later')).toEqual([f('Table1[Col]+Alpha!A1', 'sb')]);
    expect(transformSheetOp(f('Sheet1:Sheet3!A1', 'sb'), b, 'later')).toEqual([f('Sheet1:Sheet3!A1', 'sb')]);
  });

  it('a patch with no formula, or a null one, is left as it is', () => {
    const a = op.set('sb', { r: 0, c: 0, v: 1 }, { r: 1, c: 1, f: null });
    expect(transformSheetOp(a, op.rename('sa', 'N', A), 'later')).toEqual([a]);
  });
});

describe('II: insert against insert, same sheet and axis', () => {
  it.each([
    [1, 3, 'later', 1],
    [1, 3, 'earlier', 1],
    [3, 3, 'later', 5],
    [3, 3, 'earlier', 3],
    [4, 3, 'later', 6],
    [4, 3, 'earlier', 6],
  ] as const)('a.at %i, b.at %i, side %s -> at %i', (aAt, bAt, side, expected) => {
    expect(transformSheetOp(op.insRows('sa', A, aAt, 1), op.insRows('sa', A, bAt, 2), side)).toEqual([
      op.insRows('sa', A, expected, 1),
    ]);
    expect(transformSheetOp(op.insCols('sa', A, aAt, 1), op.insCols('sa', A, bAt, 2), side)).toEqual([
      op.insCols('sa', A, expected, 1),
    ]);
  });

  it('another sheet, or the other axis, is not affected', () => {
    const a = op.insRows('sa', A, 3, 1);
    expect(transformSheetOp(a, op.insRows('sb', 'Beta Sheet', 0, 2), 'later')).toEqual([a]);
    expect(transformSheetOp(a, op.insCols('sa', A, 0, 2), 'later')).toEqual([a]);
    expect(transformSheetOp(a, op.delCols('sa', A, 0, 2), 'later')).toEqual([a]);
  });
});

describe('ID: insert against delete', () => {
  it.each([
    [0, 'unchanged: before the delete', 0],
    [2, 'unchanged: at its start', 2],
    [3, 'inside: moves to the start of the delete', 2],
    [4, 'inside: moves to the start of the delete', 2],
    [5, 'after: shifts down by its count', 2],
    [8, 'after: shifts down by its count', 5],
  ] as const)('insert at %i (%s) over delete(2, 3) -> at %i', (at, _why, expected) => {
    expect(transformSheetOp(op.insRows('sa', A, at, 1), op.delRows('sa', A, 2, 3), 'later')).toEqual([
      op.insRows('sa', A, expected, 1),
    ]);
    expect(transformSheetOp(op.insCols('sa', A, at, 1), op.delCols('sa', A, 2, 3), 'earlier')).toEqual([
      op.insCols('sa', A, expected, 1),
    ]);
  });
});

describe('DI: delete against insert', () => {
  const del = (at: number, count: number) => op.delRows('sa', A, at, count);

  it('an insert before the delete moves it up', () => {
    expect(transformSheetOp(del(3, 2), op.insRows('sa', A, 1, 2), 'later')).toEqual([del(5, 2)]);
    expect(transformSheetOp(del(3, 2), op.insRows('sa', A, 3, 2), 'later')).toEqual([del(5, 2)]); // at its start
  });

  it('an insert at or after the end of the delete leaves it as it is', () => {
    expect(transformSheetOp(del(3, 2), op.insRows('sa', A, 5, 2), 'later')).toEqual([del(3, 2)]);
    expect(transformSheetOp(del(3, 2), op.insRows('sa', A, 9, 2), 'later')).toEqual([del(3, 2)]);
  });

  it('an insert inside the delete splits it in two, which keeps the inserted rows', () => {
    // delete(3, 4) = rows 3..6; insert 2 rows at 5 -> delete(3, 2) then delete(5, 2).
    expect(transformSheetOp(del(3, 4), op.insRows('sa', A, 5, 2), 'later')).toEqual([del(3, 2), del(5, 2)]);
    expect(transformSheetOp(del(3, 4), op.insRows('sa', A, 4, 1), 'earlier')).toEqual([del(3, 1), del(4, 3)]);
    expect(transformSheetOp(del(3, 4), op.insRows('sa', A, 6, 3), 'later')).toEqual([del(3, 3), del(6, 1)]);
  });

  it('works on columns, and the split keeps the sheet name', () => {
    expect(transformSheetOp(op.delCols('sa', A, 3, 4), op.insCols('sa', A, 5, 2), 'later')).toEqual([
      op.delCols('sa', A, 3, 2),
      op.delCols('sa', A, 5, 2),
    ]);
  });
});

describe('DD: delete against delete', () => {
  const del = (at: number, count: number) => op.delRows('sa', A, at, count);

  it('computes the start and count of a delete against every kind of overlapping delete', () => {
    const a = del(4, 3); // rows 4, 5, 6
    expect(transformSheetOp(a, del(1, 2), 'later')).toEqual([del(2, 3)]); // b before: shifts by 2
    expect(transformSheetOp(a, del(2, 2), 'later')).toEqual([del(2, 3)]); // b ends where a starts (2,3)
    expect(transformSheetOp(a, del(6, 2), 'later')).toEqual([del(4, 2)]); // b overlaps the end: rows 4, 5 are left
    expect(transformSheetOp(a, del(3, 2), 'later')).toEqual([del(3, 2)]); // b overlaps the start: rows 5, 6 are left, now at 3
    expect(transformSheetOp(a, del(5, 1), 'later')).toEqual([del(4, 2)]); // b inside a
    expect(transformSheetOp(a, del(3, 5), 'later')).toEqual([]); // b contains a
    expect(transformSheetOp(a, del(4, 3), 'later')).toEqual([]); // the same rows
    expect(transformSheetOp(a, del(7, 2), 'later')).toEqual([a]); // b after
    expect(transformSheetOp(a, del(1, 2), 'earlier')).toEqual([del(2, 3)]); // no side dependence
    expect(transformSheetOp(op.delCols('sa', A, 4, 3), op.delCols('sa', A, 6, 2), 'earlier')).toEqual([
      op.delCols('sa', A, 4, 2),
    ]);
  });
});

describe('N: renameSheet carries the new name into names held by other ops', () => {
  const rename = op.rename('sa', 'Renamed', A);

  it('the structural ops of the renamed sheet get its new sheetName, and other sheets keep theirs', () => {
    for (const make of [op.insRows, op.delRows, op.insCols, op.delCols]) {
      expect(transformSheetOp(make('sa', A, 1, 1), rename, 'later')).toEqual([make('sa', 'Renamed', 1, 1)]);
      expect(transformSheetOp(make('sb', 'Beta Sheet', 1, 1), rename, 'later')).toEqual([make('sb', 'Beta Sheet', 1, 1)]);
    }
  });

  it('removeSheet takes the new name', () => {
    expect(transformSheetOp(op.remove('sa', A), rename, 'later')).toEqual([op.remove('sa', 'Renamed')]);
    expect(transformSheetOp(op.remove('sb', 'Beta Sheet'), rename, 'later')).toEqual([op.remove('sb', 'Beta Sheet')]);
  });
});

describe('NC: two different sheets end up with the same name', () => {
  it('disambiguate cuts a long name to 27 characters and adds " (2)"', () => {
    const long = 'x'.repeat(31);
    const r = transformSheetOp(op.add('n1', long), op.add('n2', long.toUpperCase()), 'later');
    expect(r).toEqual([op.add('n1', `${'x'.repeat(27)} (2)`)]);
    expect((r[0] as { sheet: { name: string } }).sheet.name).toHaveLength(31);
  });

  it('names that differ only by case collide, and different names do not', () => {
    expect(transformSheetOp(op.add('n1', 'Data'), op.add('n2', 'dATA'), 'later')).toEqual([op.add('n1', 'Data (2)')]);
    expect(transformSheetOp(op.add('n1', 'Data'), op.add('n2', 'Data2'), 'later')).toEqual([op.add('n1', 'Data')]);
  });

  it('the same sheet id is not a collision', () => {
    const a = op.add('n1', 'Data');
    expect(transformSheetOp(a, a, 'later')).toEqual([a]);
    expect(transformSheetOp(a, op.rename('n1', 'data', 'x'), 'later')).toEqual([a]);
  });

  it('renameSheet of different sheets to one name: the later one gets the new name', () => {
    const a = op.rename('sa', 'Same', A);
    const b = op.rename('sb', 'same', 'Beta Sheet');
    expect(transformSheetOp(a, b, 'later')).toEqual([op.rename('sa', 'Same (2)', A)]);
    expect(transformSheetOp(a, b, 'earlier')).toEqual([op.rename('sb', 'same (2)', 'same'), a]);
  });

  it('renameSheet against addSheet: both directions', () => {
    const rename = op.rename('sa', 'Gamma', A);
    const add = op.add('n1', 'gamma');
    expect(transformSheetOp(rename, add, 'later')).toEqual([op.rename('sa', 'Gamma (2)', A)]);
    expect(transformSheetOp(rename, add, 'earlier')).toEqual([op.rename('n1', 'gamma (2)', 'gamma'), rename]);
    expect(transformSheetOp(add, rename, 'later')).toEqual([op.add('n1', 'gamma (2)')]);
    expect(transformSheetOp(add, rename, 'earlier')).toEqual([op.rename('sa', 'Gamma (2)', 'Gamma'), add]);
  });

  it('a name that the other op does not use is not renamed', () => {
    expect(transformSheetOp(op.rename('sa', 'One', A), op.rename('sb', 'Two', 'Beta Sheet'), 'later')).toEqual([
      op.rename('sa', 'One', A),
    ]);
    expect(transformSheetOp(op.add('n1', 'One'), op.rename('sb', 'Two', 'Beta Sheet'), 'earlier')).toEqual([
      op.add('n1', 'One'),
    ]);
  });
});

describe('MO and UM: merges', () => {
  const m = (r0: number, c0: number, r1: number, c1: number, sheetId = 'sa') => op.merge(sheetId, rect(r0, c0, r1, c1));

  it('MO: intersecting merges. Later unmerges the earlier range and merges; earlier does nothing', () => {
    const a = m(0, 0, 1, 1);
    const b = m(1, 1, 2, 2); // shares the cell (1, 1)
    expect(transformSheetOp(a, b, 'later')).toEqual([op.unmerge('sa', rect(1, 1, 2, 2)), a]);
    expect(transformSheetOp(a, b, 'earlier')).toEqual([]);
    expect(transformSheetOp(a, a, 'later')).toEqual([op.unmerge('sa', rect(0, 0, 1, 1)), a]);
  });

  it('MO: merges that only touch at an edge, or on another sheet, do not intersect', () => {
    const a = m(0, 0, 1, 1);
    expect(transformSheetOp(a, m(2, 0, 3, 1), 'later')).toEqual([a]);
    expect(transformSheetOp(a, m(0, 2, 1, 3), 'earlier')).toEqual([a]);
    expect(transformSheetOp(a, m(0, 0, 1, 1, 'sb'), 'later')).toEqual([a]);
  });

  it('UM: the ranges that intersect the new merge are removed, and nothing left is nothing', () => {
    const u = op.unmerge('sa', rect(0, 0, 1, 1), rect(3, 3, 4, 4));
    expect(transformSheetOp(u, m(1, 1, 3, 3), 'later')).toEqual([]); // both intersect
    expect(transformSheetOp(u, m(2, 2, 3, 3), 'later')).toEqual([op.unmerge('sa', rect(0, 0, 1, 1))]);
    expect(transformSheetOp(u, m(2, 0, 2, 4), 'earlier')).toEqual([u]);
    expect(transformSheetOp(u, m(0, 0, 4, 4, 'sb'), 'later')).toEqual([u]);
  });
});

describe('FR: setFrozen against inserts and deletes on its own axis', () => {
  const fz = (rows: number, cols: number) => op.frozen('sa', rows, cols);

  it('insert: grows when the insert point is inside the frozen part', () => {
    expect(transformSheetOp(fz(3, 2), op.insRows('sa', A, 0, 2), 'later')).toEqual([fz(5, 2)]);
    expect(transformSheetOp(fz(3, 2), op.insRows('sa', A, 2, 2), 'later')).toEqual([fz(5, 2)]);
    expect(transformSheetOp(fz(3, 2), op.insRows('sa', A, 3, 2), 'later')).toEqual([fz(3, 2)]); // at the boundary
    expect(transformSheetOp(fz(3, 2), op.insCols('sa', A, 1, 4), 'later')).toEqual([fz(3, 6)]);
  });

  it('delete: loses the deleted rows or columns that were frozen', () => {
    expect(transformSheetOp(fz(3, 2), op.delRows('sa', A, 0, 2), 'later')).toEqual([fz(1, 2)]);
    expect(transformSheetOp(fz(3, 2), op.delRows('sa', A, 2, 5), 'later')).toEqual([fz(2, 2)]);
    expect(transformSheetOp(fz(3, 2), op.delRows('sa', A, 3, 1), 'later')).toEqual([fz(3, 2)]);
    expect(transformSheetOp(fz(3, 2), op.delCols('sa', A, 0, 9), 'later')).toEqual([fz(3, 0)]);
  });

  it('another sheet is not affected', () => {
    expect(transformSheetOp(fz(3, 2), op.insRows('sb', 'Beta Sheet', 0, 2), 'later')).toEqual([fz(3, 2)]);
  });
});
