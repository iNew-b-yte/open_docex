/**
 * `xformSheetOps` (LLD Part 1 §9.5, Lists): batches against batches. A batch pair converges when
 * `apply(apply(S, B), A')` and `apply(apply(S, A), B')` are the same workbook, with `A` later.
 */
import { describe, expect, it } from 'vitest';
import { applySheetOps } from '../../src/sheet/apply.js';
import type { Cell, Sheet, Workbook } from '../../src/sheet/model.js';
import type { SheetOp, StructuralOp } from '../../src/sheet/ops.js';
import { transformSheetOp, xformSheetOps } from '../../src/sheet/transform.js';
import { canon, fcell, op, rect, sheet, tp1Base, workbook } from './fixtures.js';
import { tp1Ops } from './tp1-ops.js';

interface Result {
  server: ReturnType<typeof applySheetOps>;
  client: ReturnType<typeof applySheetOps>;
  aPrime: SheetOp[];
  bPrime: SheetOp[];
}

/** Runs both orders of two batches. `A` is the later batch. */
function both(S: Workbook, A: SheetOp[], B: SheetOp[]): Result {
  const [aPrime, bPrime] = xformSheetOps(A, B);
  const server = applySheetOps(applySheetOps(S, B).snapshot, aPrime);
  const client = applySheetOps(applySheetOps(S, A).snapshot, bPrime);
  return { server, client, aPrime, bPrime };
}

function expectConverges(S: Workbook, A: SheetOp[], B: SheetOp[]): Result {
  const r = both(S, A, B);
  expect(r.server.dropped).toBe(0);
  expect(r.client.dropped).toBe(0);
  expect(canon(r.server.snapshot)).toBe(canon(r.client.snapshot));
  return r;
}

const cellAt = (s: Sheet | undefined, r: number, c: number): Cell | undefined => s?.cells[String(r)]?.[String(c)];

describe('xformSheetOps: the base cases', () => {
  it('returns both lists as they are when one of them is empty', () => {
    const a = [op.set('sa', { r: 0, c: 0, v: 1 })];
    expect(xformSheetOps([], a)).toEqual([[], a]);
    expect(xformSheetOps(a, [])).toEqual([a, []]);
    expect(xformSheetOps([], [])).toEqual([[], []]);
    const [x, y] = xformSheetOps(a, []);
    expect(x).toBe(a);
    expect(y).toEqual([]);
  });

  it('for two single ops it is transformSheetOp with later for A and earlier for B', () => {
    const a = op.insRows('sa', 'Alpha', 2, 1);
    const b = op.insRows('sa', 'Alpha', 2, 3);
    expect(xformSheetOps([a], [b])).toEqual([transformSheetOp(a, b, 'later'), transformSheetOp(b, a, 'earlier')]);
    expect(xformSheetOps([a], [b])).toEqual([[op.insRows('sa', 'Alpha', 5, 1)], [b]]);
  });

  it('does not change its inputs', () => {
    const A = [op.delRows('sa', 'Alpha', 1, 3), op.set('sa', { r: 1, c: 1, v: 1 })];
    const B = [op.insRows('sa', 'Alpha', 2, 2), op.colW('sa', 1, 9)];
    const before = JSON.stringify([A, B]);
    xformSheetOps(A, B);
    expect(JSON.stringify([A, B])).toBe(before);
  });
});

describe('xformSheetOps: a later batch against an earlier one', () => {
  it('each op of A is moved over each op of B in turn', () => {
    const S = tp1Base();
    const A = [op.insRows('sa', 'Alpha', 1, 1), op.set('sa', { r: 2, c: 0, v: 'a' })];
    const B = [op.insRows('sa', 'Alpha', 0, 2), op.insRows('sa', 'Alpha', 4, 1)];
    const r = expectConverges(S, A, B);
    // B inserts 2 rows at 0 and one at 4: A's insert at 1 lands at 3 (after the first), then at 3 again (before row 4).
    expect(r.aPrime).toEqual([op.insRows('sa', 'Alpha', 3, 1), op.set('sa', { r: 4, c: 0, v: 'a' })]);
  });

  it('an op of A that an earlier op of B made pointless disappears', () => {
    const S = tp1Base();
    const A = [op.set('sa', { r: 1, c: 1, v: 5 }), op.colW('sa', 1, 10)];
    const B = [op.remove('sa', 'Alpha')];
    const r = expectConverges(S, A, B);
    expect(r.aPrime).toEqual([]);
    expect(r.bPrime).toEqual(B);
  });

  it('keeps the order of A and B in the results', () => {
    const A = [op.colW('sa', 0, 1), op.colW('sa', 1, 2), op.colW('sa', 2, 3)];
    const B = [op.rowH('sa', 0, 1), op.rowH('sa', 1, 2)];
    const [a, b] = xformSheetOps(A, B);
    expect(a).toEqual(A);
    expect(b).toEqual(B);
  });
});

describe('xformSheetOps: an addSheet followed by formulas that refer to it, under NC', () => {
  // `A` (later) adds a sheet "Gamma" and writes formulas that refer to it. `B` (earlier) renamed the
  // other sheet to "gamma", so the added sheet is renamed "Gamma (2)" and the formulas must follow.
  const A: SheetOp[] = [
    op.add('n1', 'Gamma', 'c', 4, 4),
    op.set('n1', { r: 0, c: 0, v: 7 }),
    op.set('sa', { r: 0, c: 2, f: 'Gamma!A1+1' }, { r: 1, c: 2, f: 'SUM(Gamma!A1:B2)' }),
    op.insRows('n1', 'Gamma', 1, 1),
    op.set('sa', { r: 2, c: 2, f: "Gamma!A2*Alpha!A1" }),
  ];
  const B: SheetOp[] = [op.rename('sb', 'gamma', 'Beta Sheet'), op.set('sb', { r: 0, c: 1, f: 'Gamma!A1' })];

  it('converges, with no op dropped', () => {
    expectConverges(tp1Base(), A, B);
  });

  it('the added sheet gets the next free name, and every formula that refers to it follows', () => {
    const r = expectConverges(tp1Base(), A, B);
    const wb = r.server.snapshot;
    expect(wb.sheets.map((s) => [s.id, s.name])).toEqual([
      ['sa', 'Alpha'],
      ['sb', 'gamma'],
      ['n1', 'Gamma (2)'],
    ]);
    const alpha = wb.sheets[0];
    expect(cellAt(alpha, 0, 2)?.f).toBe("'Gamma (2)'!A1+1");
    expect(cellAt(alpha, 1, 2)?.f).toBe("SUM('Gamma (2)'!A1:B3)"); // A's own insert at row 1 of Gamma grew the range
    expect(cellAt(alpha, 2, 2)?.f).toBe("'Gamma (2)'!A2*Alpha!A1");
    // B's own formula refers to the sheet it renamed, which keeps "gamma".
    expect(cellAt(wb.sheets[1], 0, 1)?.f).toBe('Gamma!A1');
  });

  it('works the other way round: A renames, B adds', () => {
    const r = expectConverges(tp1Base(), B, A); // B later, A earlier
    const wb = r.server.snapshot;
    // `A` came first and added "Gamma"; the later B renamed the other sheet to "gamma", which collides.
    expect(wb.sheets.find((s) => s.id === 'n1')?.name).toBe('Gamma');
    expect(wb.sheets.find((s) => s.id === 'sb')?.name).toBe('gamma (2)');
  });

  it('the same two adds in both orders: the later op gets the number', () => {
    const adds = [op.add('x1', 'Data', 'c'), op.add('x2', 'DATA', 'c')];
    const r = expectConverges(tp1Base(), [adds[1] as SheetOp], [adds[0] as SheetOp]);
    expect(r.server.snapshot.sheets.map((s) => s.name)).toEqual(['Alpha', 'Beta Sheet', 'Data', 'DATA (2)']);
  });
});

describe('xformSheetOps: a delete that an insert splits (DI), followed by setCells', () => {
  /** Five rows, each with its row number in column 0, and a formula that points at row 4. */
  function rows(): Workbook {
    const cells: Record<string, Cell> = {};
    for (let r = 0; r < 5; r++) cells[`${String(r)},0`] = { v: r };
    cells['0,1'] = fcell('A5', 4);
    return workbook([sheet('sa', 'Alpha', 'a', 5, 3, cells)]);
  }

  it('splits the delete around the inserted rows, which stay', () => {
    const S = rows();
    // A (later): delete rows 1..3, then write into what is now row 1 (the old row 4).
    const A = [op.delRows('sa', 'Alpha', 1, 3), op.set('sa', { r: 1, c: 0, v: 'old row 4, rewritten' })];
    // B (earlier): insert two rows at 2, inside the deleted span.
    const B = [op.insRows('sa', 'Alpha', 2, 2)];
    const r = expectConverges(S, A, B);
    expect(r.aPrime).toEqual([
      op.delRows('sa', 'Alpha', 1, 1),
      op.delRows('sa', 'Alpha', 3, 2),
      op.set('sa', { r: 3, c: 0, v: 'old row 4, rewritten' }),
    ]);
    expect(r.bPrime).toEqual([op.insRows('sa', 'Alpha', 1, 2)]);
    const s = r.server.snapshot.sheets[0] as Sheet;
    expect(s.rowCount).toBe(4); // 5 - 3 + 2
    expect(cellAt(s, 0, 0)).toEqual({ v: 0 });
    expect(cellAt(s, 1, 0)).toBeUndefined(); // the two inserted rows are empty
    expect(cellAt(s, 2, 0)).toBeUndefined();
    expect(cellAt(s, 3, 0)).toEqual({ v: 'old row 4, rewritten' });
    expect(cellAt(s, 0, 1)?.f).toBe('A4'); // the formula that pointed at row 5 follows its row
  });

  it('a split followed by more ops on the same rows, in both batches', () => {
    const S = rows();
    const A = [op.delRows('sa', 'Alpha', 0, 4), op.set('sa', { r: 0, c: 2, v: 'x' }), op.insRows('sa', 'Alpha', 0, 1)];
    const B = [op.insRows('sa', 'Alpha', 2, 1), op.set('sa', { r: 2, c: 0, v: 'in the new row' }), op.insRows('sa', 'Alpha', 5, 1)];
    const r = expectConverges(S, A, B);
    expect(r.aPrime.length).toBeGreaterThan(A.length); // the delete was split
    const s = r.server.snapshot.sheets[0] as Sheet;
    const texts = Object.values(s.cells).flatMap((row) => Object.values(row).map((c) => c.v));
    expect(texts).toContain('in the new row'); // the row that B inserted, with its text, is kept
  });

  it('every pair of a 3-row delete and an insert at each position converges', () => {
    const S = rows();
    for (let p = 0; p <= 5; p++) {
      const A = [op.delRows('sa', 'Alpha', 1, 3), op.set('sa', { r: 1, c: 2, v: p })];
      const B = [op.insRows('sa', 'Alpha', p, 2), op.set('sa', { r: 0, c: 2, v: -p })];
      expectConverges(S, A, B);
    }
  });
});

describe('xformSheetOps: other multi-op batches', () => {
  it('renames that collide, then structural ops that carry the sheet name', () => {
    const A = [op.rename('sa', 'Same', 'Alpha'), op.insRows('sa', 'Same', 1, 1), op.set('sb', { r: 3, c: 3, f: 'Same!A1+Alpha!A1' })];
    const B = [op.rename('sb', 'same', 'Beta Sheet'), op.delCols('sb', 'same', 0, 1)];
    const r = expectConverges(tp1Base(), A, B);
    expect(r.server.snapshot.sheets.map((s) => s.name)).toEqual(['Same (2)', 'same']);
  });

  it('merges that overlap, then an unmerge and a delete', () => {
    const A = [op.merge('sa', rect(2, 0, 3, 1)), op.unmerge('sa', rect(2, 0, 3, 1)), op.merge('sa', rect(2, 0, 3, 2))];
    const B = [op.merge('sa', rect(2, 1, 4, 2)), op.delRows('sa', 'Alpha', 4, 1)];
    expectConverges(tp1Base(), A, B);
  });

  it('a removed sheet turns every later op of the other batch on it into nothing', () => {
    const A = [op.set('sb', { r: 0, c: 0, f: 'Alpha!A1' }), op.insRows('sa', 'Alpha', 0, 1), op.rename('sa', 'X', 'Alpha'), op.set('sa', { r: 0, c: 0, v: 1 })];
    const B = [op.remove('sa', 'Alpha')];
    const r = expectConverges(tp1Base(), A, B);
    expect(r.aPrime).toEqual([op.set('sb', { r: 0, c: 0, f: '#REF!' })]);
  });

  it('a long batch against a long batch ends, with at most 2 ops out of each op in', () => {
    const ops = tp1Ops().filter((o) => o.type === 'insertRows' || o.type === 'deleteCols' || o.type === 'setCells' || o.type === 'setColWidth');
    const A = ops.slice(0, 12);
    const B = ops.slice(12, 24);
    const [a, b] = xformSheetOps(A, B);
    expect(a.length).toBeLessThanOrEqual(2 * A.length);
    expect(b.length).toBeLessThanOrEqual(2 * B.length);
  });
});

// ---------------------------------------------------------------------------------------------
// Random batches
// ---------------------------------------------------------------------------------------------

function lcg(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 0x100000000;
  };
}

/**
 * Makes the sheet names in a batch consistent, as a client would write them: an op carries the
 * name its sheet has at that point of the batch, so after a rename the later ops use the new name.
 * (`apply` reads the current name from state, but the transform reads the names in the ops.)
 */
function fixNames(S: Workbook, ops: SheetOp[]): SheetOp[] {
  const names = new Map(S.sheets.map((s) => [s.id, s.name] as const));
  return ops.map((o): SheetOp => {
    switch (o.type) {
      case 'insertRows':
      case 'deleteRows':
      case 'insertCols':
      case 'deleteCols':
        return { ...o, sheetName: names.get(o.sheetId) ?? o.sheetName };
      case 'removeSheet':
        return { ...o, name: names.get(o.sheetId) ?? o.name };
      case 'renameSheet': {
        const fixed = { ...o, prevName: names.get(o.sheetId) ?? o.prevName };
        names.set(o.sheetId, o.name);
        return fixed;
      }
      case 'addSheet':
        names.set(o.sheet.id, o.sheet.name);
        return o;
      default:
        return o;
    }
  });
}

type Structural = StructuralOp;
const isStructural = (o: SheetOp): o is Structural =>
  o.type === 'insertRows' || o.type === 'deleteRows' || o.type === 'insertCols' || o.type === 'deleteCols';
const axisOf = (o: Structural): string => (o.type === 'insertRows' || o.type === 'deleteRows' ? 'row' : 'col');

/**
 * Pairs that TP1 cannot cover (see tp1.test.ts): an insert and a delete on one sheet and axis
 * (the edge corner), the same added sheet id, and two removes of different sheets.
 */
function inCorner(A: SheetOp[], B: SheetOp[]): boolean {
  for (const a of A) {
    for (const b of B) {
      if (isStructural(a) && isStructural(b) && a.sheetId === b.sheetId && axisOf(a) === axisOf(b) && a.type.startsWith('insert') !== b.type.startsWith('insert')) return true;
      if (a.type === 'addSheet' && b.type === 'addSheet' && a.sheet.id === b.sheet.id) return true;
      if (a.type === 'removeSheet' && b.type === 'removeSheet') return true;
    }
  }
  return false;
}

/**
 * True when every op of the batch applies in turn, and no two sheets share a name (compared in
 * upper case) at any point. A client does not write a batch that renames a sheet to the name of
 * another one, and formulas cannot tell two such sheets apart (§9.5 NC, "known corners").
 */
function validHistory(S: Workbook, ops: SheetOp[]): boolean {
  let wb = S;
  for (const o of ops) {
    const r = applySheetOps(wb, [o]);
    if (r.dropped > 0) return false;
    wb = r.snapshot;
    const names = wb.sheets.map((s) => s.name.toUpperCase());
    if (new Set(names).size !== names.length) return false;
  }
  return true;
}

describe('xformSheetOps: random batches of 1–3 ops converge', () => {
  it('on the base with formulas and merges, outside the known corners', () => {
    const S = tp1Base();
    const ops = tp1Ops();
    const rnd = lcg(2026);
    const pick = (): SheetOp[] => fixNames(S, Array.from({ length: 1 + Math.floor(rnd() * 3) }, () => ops[Math.floor(rnd() * ops.length)] as SheetOp));
    let tested = 0;
    let multi = 0;
    for (let i = 0; i < 6000; i++) {
      const A = pick();
      const B = pick();
      if (inCorner(A, B)) continue;

      if (!validHistory(S, A) || !validHistory(S, B)) continue;
      const r = both(S, A, B);
      if (r.server.dropped > 0 || r.client.dropped > 0) continue; // a drop that depends on the state
      expect(canon(r.server.snapshot), JSON.stringify({ A, B })).toBe(canon(r.client.snapshot));
      tested += 1;
      if (r.aPrime.length > A.length || r.bPrime.length > B.length) multi += 1;
    }
    expect(tested).toBeGreaterThan(1500);
    expect(multi).toBeGreaterThan(20); // batches where a transform split an op or added one (DI, MO, NC)
  });

  it('on a base with no range to cross, for every pair, including inserts against deletes', () => {
    const S = workbook([
      sheet('sa', 'Alpha', 'a', 6, 6, { '0,0': { v: 1 }, '1,1': fcell('A1+B3', 2), '3,2': fcell("'Beta Sheet'!B2", 4), '5,5': { v: 'z', s: 'st1' } }, { colWidths: { '1': 80 }, rowHeights: { '2': 30 } }),
      sheet('sb', 'Beta Sheet', 'b', 6, 6, { '0,0': fcell('Alpha!A1', 1), '2,2': { v: 3 } }),
    ], { st1: { font: { bold: true } } });
    // No merges, no frozen panes and no formula range anywhere, so there is no range for an edit to cross.
    const ops = tp1Ops().filter(
      (o) => o.type !== 'setFrozen' && o.type !== 'mergeCells' && o.type !== 'unmergeCells' && !(o.type === 'setCells' && o.cells.some((p) => typeof p.f === 'string' && p.f.includes(':'))),
    );
    const rnd = lcg(99);
    const pick = (): SheetOp[] => fixNames(S, Array.from({ length: 1 + Math.floor(rnd() * 3) }, () => ops[Math.floor(rnd() * ops.length)] as SheetOp));
    let tested = 0;
    for (let i = 0; i < 6000; i++) {
      const A = pick();
      const B = pick();
      if (A.some((a) => B.some((b) => (a.type === 'addSheet' && b.type === 'addSheet' && a.sheet.id === b.sheet.id) || (a.type === 'removeSheet' && b.type === 'removeSheet')))) continue;
      if (!validHistory(S, A) || !validHistory(S, B)) continue;
      const r = both(S, A, B);
      if (r.server.dropped > 0 || r.client.dropped > 0) continue;
      expect(canon(r.server.snapshot), JSON.stringify({ A, B })).toBe(canon(r.client.snapshot));
      tested += 1;
    }
    expect(tested).toBeGreaterThan(1500);
  });
});
