/**
 * TP1 for the sheet transform (LLD Part 1 §9.5, §9.9): exhaustive enumeration over every ordered
 * pair of a fixed op generator, on a 2-sheet 5 × 5 workbook with formulas and merges. For a pair
 * `(a, b)`, `b` is earlier and `a` is later, and
 *
 *     apply(apply(S, [b]), transformSheetOp(a, b, 'later'))
 *       ==  apply(apply(S, [a]), transformSheetOp(b, a, 'earlier'))
 *
 * Because every ordered pair is checked, both sides of every rule are checked: the later op is
 * transformed with `'later'` and the earlier one with `'earlier'`, in each order.
 *
 * Three families cannot satisfy TP1 and are checked on their own, not hidden (see "known
 * corners" below): an insert at the edge of a concurrently deleted block while a range crosses
 * it, a duplicate `addSheet` id, and two `removeSheet`s that would remove every sheet.
 */
import { describe, expect, it } from 'vitest';
import { applySheetOps } from '../../src/sheet/apply.js';
import type { Workbook } from '../../src/sheet/model.js';
import type { SheetOp, StructuralOp } from '../../src/sheet/ops.js';
import { transformSheetOp } from '../../src/sheet/transform.js';
import { canon, fcell, rect, sheet, tp1Base, workbook, STYLE_BOLD, STYLE_FILL } from './fixtures.js';
import { tp1Ops } from './tp1-ops.js';

type Structural = StructuralOp;

const isStructural = (o: SheetOp): o is Structural =>
  o.type === 'insertRows' || o.type === 'deleteRows' || o.type === 'insertCols' || o.type === 'deleteCols';
const axisOf = (o: Structural): 'row' | 'col' => (o.type === 'insertRows' || o.type === 'deleteRows' ? 'row' : 'col');
const isInsert = (o: Structural): boolean => o.type === 'insertRows' || o.type === 'insertCols';

/**
 * The insert-at-the-edge corner: an insert at `p` and a delete of `[s, e)` on the same sheet and
 * axis with `s ≤ p ≤ e`. A range (a merge, a frozen pane or a formula range) whose end is inside
 * the deleted block gives a different extent depending on which of the two applies first.
 */
function isEdgeCorner(a: SheetOp, b: SheetOp): boolean {
  if (!isStructural(a) || !isStructural(b) || a.sheetId !== b.sheetId || axisOf(a) !== axisOf(b)) return false;
  if (isInsert(a) === isInsert(b)) return false;
  const ins = isInsert(a) ? a : b;
  const del = isInsert(a) ? b : a;
  return del.at <= ins.at && ins.at <= del.at + del.count;
}

const isDuplicateAdd = (a: SheetOp, b: SheetOp): boolean => a.type === 'addSheet' && b.type === 'addSheet' && a.sheet.id === b.sheet.id;
const isLastSheetPair = (a: SheetOp, b: SheetOp): boolean => a.type === 'removeSheet' && b.type === 'removeSheet' && a.sheetId !== b.sheetId;

interface Paths {
  left: ReturnType<typeof applySheetOps>;
  right: ReturnType<typeof applySheetOps>;
}

/** Both sides of TP1 for the later op `a` and the earlier op `b`. */
function paths(S: Workbook, a: SheetOp, b: SheetOp): Paths {
  const left = applySheetOps(applySheetOps(S, [b]).snapshot, transformSheetOp(a, b, 'later'));
  const right = applySheetOps(applySheetOps(S, [a]).snapshot, transformSheetOp(b, a, 'earlier'));
  return { left, right };
}

/** True when both paths end in the same workbook and neither dropped an op. */
function converges(p: Paths): boolean {
  return p.left.dropped === 0 && p.right.dropped === 0 && canon(p.left.snapshot) === canon(p.right.snapshot);
}

/** The workbook without merges, frozen panes and formulas: the parts that hold ranges. */
function withoutRanges(wb: Workbook): string {
  const copy = JSON.parse(canon(wb)) as {
    sheets: Array<{ merges: unknown[]; frozen: unknown; cells: Record<string, Record<string, { f?: string }>> }>;
  };
  for (const s of copy.sheets) {
    s.merges = [];
    s.frozen = null;
    for (const row of Object.values(s.cells)) for (const c of Object.values(row)) delete c.f;
  }
  return JSON.stringify(copy);
}

/** A base with no merges, no frozen panes and only single-cell references: no range to cross. */
function pointBase(): Workbook {
  return workbook(
    [
      sheet(
        'sa',
        'Alpha',
        'a',
        5,
        5,
        {
          '0,0': { v: 1 },
          '0,1': { v: 2, s: 'st1' },
          '1,1': fcell('A1+B1', 3),
          '2,2': fcell("'Beta Sheet'!B2*2", 4),
          '3,3': fcell('D1+Alpha!A5', 5),
          '4,0': fcell('$A$1', 6),
        },
        { colWidths: { '1': 80 }, rowHeights: { '2': 30 } },
      ),
      sheet(
        'sb',
        'Beta Sheet',
        'b',
        5,
        5,
        { '0,0': { v: 'x' }, '1,1': fcell('Alpha!A1+A2', 1), '3,1': fcell('B1', 3), '4,4': fcell("'Beta Sheet'!A1&Alpha!E5", 4) },
        { colWidths: { '2': 60 }, rowHeights: { '1': 25 } },
      ),
    ],
    { st1: STYLE_BOLD, st2: STYLE_FILL },
  );
}

describe('TP1: the op generator', () => {
  const ops = tp1Ops();

  it('has every op type and enough ops', () => {
    expect(ops.length).toBeGreaterThan(90);
    const types = new Set(ops.map((o) => o.type));
    expect([...types].sort()).toEqual(
      [
        'addSheet',
        'defineStyle',
        'deleteCols',
        'deleteRows',
        'insertCols',
        'insertRows',
        'mergeCells',
        'moveSheet',
        'removeSheet',
        'renameSheet',
        'setCells',
        'setColWidth',
        'setFrozen',
        'setRowHeight',
        'unmergeCells',
      ].sort(),
    );
  });

  it('only has ops that apply to the base with nothing dropped', () => {
    for (const base of [tp1Base(), pointBase()]) {
      for (const o of ops) {
        // An unmerge of a merge the point base lacks is ignored, not dropped.
        expect(applySheetOps(base, [o]).dropped, JSON.stringify(o)).toBe(0);
      }
    }
  });
});

describe('TP1: exhaustive enumeration over every ordered pair', () => {
  const ops = tp1Ops();

  it('holds on the 2-sheet 5×5 workbook with formulas and merges, outside the known corners', () => {
    const S = tp1Base();
    let checked = 0;
    const unexplained: string[] = [];
    for (const a of ops) {
      for (const b of ops) {
        if (isEdgeCorner(a, b) || isDuplicateAdd(a, b) || isLastSheetPair(a, b)) continue;
        checked += 1;
        if (!converges(paths(S, a, b))) unexplained.push(`${JSON.stringify(a)} later, ${JSON.stringify(b)} earlier`);
      }
    }
    expect(unexplained.slice(0, 5)).toEqual([]);
    expect(checked).toBeGreaterThan(8000);
  });

  it('holds for EVERY pair, the insert-at-the-edge pairs included, when no range crosses the edit', () => {
    const S = pointBase();
    let checked = 0;
    const failures: string[] = [];
    for (const a of ops) {
      for (const b of ops) {
        if (isDuplicateAdd(a, b) || isLastSheetPair(a, b)) continue;
        checked += 1;
        if (!converges(paths(S, a, b))) failures.push(`${JSON.stringify(a)} later, ${JSON.stringify(b)} earlier`);
      }
    }
    expect(failures.slice(0, 5)).toEqual([]);
    expect(checked).toBeGreaterThan(7000);
  });

  it('checks both sides: the same pair is checked as (a later, b earlier) and as (b later, a earlier)', () => {
    const S = tp1Base();
    const a = ops.find((o) => o.type === 'renameSheet' && o.name === 'Zed') as SheetOp;
    const b = ops.find((o) => o.type === 'renameSheet' && o.name === 'zed') as SheetOp;
    expect(converges(paths(S, a, b))).toBe(true);
    expect(converges(paths(S, b, a))).toBe(true);
    // The two orders disagree about who keeps the name, so the results differ.
    const names = (p: Paths): string[] => p.left.snapshot.sheets.map((s) => s.name);
    expect(names(paths(S, a, b))).toEqual(['Zed (2)', 'zed']);
    expect(names(paths(S, b, a))).toEqual(['Zed', 'zed (2)']);
  });
});

describe('TP1: known corners (the LLD §9.5 says the state decides these; the server result is authoritative)', () => {
  const ops = tp1Ops();

  it('an insert at the edge of a concurrently deleted block diverges only in merges, frozen panes and formulas', () => {
    const S = tp1Base();
    let diverging = 0;
    for (const a of ops) {
      for (const b of ops) {
        if (!isEdgeCorner(a, b)) continue;
        const p = paths(S, a, b);
        // Nothing is dropped, and everything but the ranges agrees.
        expect(p.left.dropped + p.right.dropped).toBe(0);
        expect(withoutRanges(p.left.snapshot)).toBe(withoutRanges(p.right.snapshot));
        if (canon(p.left.snapshot) !== canon(p.right.snapshot)) diverging += 1;
      }
    }
    expect(diverging).toBeGreaterThan(0);
  });

  it('a merge that ends inside the deleted block grows or not by the inserted rows, by order', () => {
    // Merge rows 0..1 of `sa`; one user deletes row 1, the other inserts a row at row 1.
    const S = tp1Base();
    const del = { type: 'deleteRows', sheetId: 'sa', sheetName: 'Alpha', at: 1, count: 1 } as const;
    const ins = { type: 'insertRows', sheetId: 'sa', sheetName: 'Alpha', at: 1, count: 1 } as const;
    const p = paths(S, ins, del); // ins later, del earlier
    expect(p.left.snapshot.sheets[0]?.merges).toEqual([rect(0, 0, 0, 1)]); // delete first: the merge shrank before the insert
    expect(p.right.snapshot.sheets[0]?.merges).toEqual([rect(0, 0, 1, 1)]); // insert first: it grew, then lost the old row
  });

  it('a duplicate addSheet id applies once, in both orders, to the same workbook', () => {
    const add = ops.find((o) => o.type === 'addSheet') as SheetOp;
    const p = paths(tp1Base(), add, add);
    expect(p.left.dropped).toBe(1);
    expect(p.right.dropped).toBe(1);
    expect(canon(p.left.snapshot)).toBe(canon(p.right.snapshot));
  });

  it('two removeSheets that would remove every sheet leave a different sheet in each order', () => {
    const rmA = ops.find((o) => o.type === 'removeSheet' && o.sheetId === 'sa') as SheetOp;
    const rmB = ops.find((o) => o.type === 'removeSheet' && o.sheetId === 'sb') as SheetOp;
    const p = paths(tp1Base(), rmA, rmB);
    expect(p.left.snapshot.sheets.map((s) => s.id)).toEqual(['sa']);
    expect(p.right.snapshot.sheets.map((s) => s.id)).toEqual(['sb']);
    expect(p.left.dropped).toBe(1);
  });
});
