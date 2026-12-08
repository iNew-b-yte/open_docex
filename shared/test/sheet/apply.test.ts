/**
 * Applying sheet ops (LLD Part 1 §9.4): the effect of each op, every drop condition, formula
 * rewriting in other sheets, merge, frozen and dimension shifting, copy-on-write, and
 * `supersededValues`.
 */
import { describe, expect, it } from 'vitest';
import { applySheetOps } from '../../src/sheet/apply.js';
import type { Cell, Sheet, Workbook } from '../../src/sheet/model.js';
import { supersededValues } from '../../src/sheet/model.js';
import type { CellPatch, SheetOp } from '../../src/sheet/ops.js';
import { MAX_COLS, MAX_ROWS } from '../../src/sheet/limits.js';
import { canon, fcell, op, rect, sheet, STYLE_BOLD, STYLE_FILL, workbook } from './fixtures.js';

/** Applies one op and returns the new workbook, or `null` when the op was dropped. */
function one(wb: Workbook, o: SheetOp): Workbook | null {
  const r = applySheetOps(wb, [o]);
  return r.dropped === 1 ? null : r.snapshot;
}

const cellAt = (s: Sheet | undefined, r: number, c: number): Cell | undefined => s?.cells[String(r)]?.[String(c)];

/** A workbook for the structural tests: `sa` is 6 × 6 and `sb` refers to it. */
function base(): Workbook {
  return workbook(
    [
      sheet(
        'sa',
        'Alpha',
        'a',
        6,
        6,
        {
          '0,0': { v: 1 },
          '1,1': fcell('A1+B3', 2),
          '2,2': { v: 3, s: 'st1' },
          '4,4': fcell('SUM(A1:E5)', 4),
          '5,0': { v: 'last' },
        },
        {
          merges: [rect(0, 0, 1, 1), rect(3, 3, 5, 5)],
          colWidths: { '1': 80, '4': 40 },
          rowHeights: { '2': 30, '5': 18 },
          frozen: { rows: 2, cols: 1 },
        },
      ),
      sheet('sb', 'Beta Sheet', 'b', 3, 3, {
        '0,0': fcell('Alpha!A1+A2', 1),
        '1,1': fcell("Alpha!B3*'Beta Sheet'!A1", 2),
        '2,2': fcell('SUM(Alpha!A1:E5)', 3),
      }),
    ],
    { st1: STYLE_BOLD, st2: STYLE_FILL },
  );
}

describe('apply: the contract', () => {
  it('applies the ops in order and counts the drops (L1, L2)', () => {
    const wb = base();
    const none = applySheetOps(wb, []);
    expect(none.snapshot).toBe(wb);
    expect(none.applied).toEqual([]);
    expect(none.dropped).toBe(0);

    const ok = op.set('sa', { r: 0, c: 0, v: 9 });
    const bad = op.set('nope', { r: 0, c: 0, v: 9 });
    const r = applySheetOps(wb, [bad, ok, bad, ok]);
    expect(r.applied).toEqual([ok, ok]);
    expect(r.dropped).toBe(2);
    expect(r.applied.length + r.dropped).toBe(4);
    expect(cellAt(r.snapshot.sheets[0], 0, 0)).toEqual({ v: 9 });
  });

  it('a dropped op does not stop the ones after it, and a later op sees the earlier ones', () => {
    const r = applySheetOps(base(), [
      op.insRows('sa', 'Alpha', 0, 1),
      op.set('sa', { r: 6, c: 0, v: 'new last row' }), // row 6 exists only after the insert
      op.set('sa', { r: 7, c: 0, v: 'too far' }),
    ]);
    expect(r.dropped).toBe(1);
    expect(cellAt(r.snapshot.sheets[0], 6, 0)).toEqual({ v: 'new last row' });
  });

  it('never throws: an op that is not even well-formed is dropped', () => {
    const garbage = [null, undefined, 5, 'x', {}, { type: 'nope' }, { type: 'setCells' }, { type: 'setCells', sheetId: 'sa', cells: null }, { type: 'mergeCells', sheetId: 'sa' }, { type: 'addSheet' }, { type: 'unmergeCells', sheetId: 'sa' }] as unknown as SheetOp[];
    const wb = base();
    const r = applySheetOps(wb, garbage);
    expect(r.dropped).toBe(garbage.length);
    expect(r.applied).toEqual([]);
    expect(r.snapshot).toBe(wb);
  });

  it('does not change its input (copy-on-write) and shares what it did not change', () => {
    const wb = base();
    const before = canon(wb);
    const ops: SheetOp[] = [
      op.set('sa', { r: 0, c: 0, v: 5 }),
      op.insRows('sa', 'Alpha', 1, 2),
      op.delCols('sa', 'Alpha', 0, 1),
      op.rename('sa', 'Gamma', 'Alpha'),
      op.merge('sa', rect(4, 0, 5, 1)),
      op.colW('sa', 2, 9),
      op.add('n1', 'New'),
      op.style('st9', {}),
    ];
    const r = applySheetOps(wb, ops);
    expect(r.dropped).toBe(0);
    expect(canon(wb)).toBe(before);
    expect(r.snapshot).not.toBe(wb);
    // A setCells keeps the other sheet, the styles and the rows it did not touch.
    const w2 = applySheetOps(wb, [op.set('sa', { r: 0, c: 0, v: 5 })]).snapshot;
    expect(w2.sheets[1]).toBe(wb.sheets[1]);
    expect(w2.styles).toBe(wb.styles);
    expect(w2.sheets[0]?.cells['1']).toBe(wb.sheets[0]?.cells['1']);
    expect(w2.sheets[0]?.cells['0']).not.toBe(wb.sheets[0]?.cells['0']);
    expect(w2.sheets[0]?.merges).toBe(wb.sheets[0]?.merges);
  });

  it('builds dictionaries with a null prototype', () => {
    const r = applySheetOps(base(), [op.set('sa', { r: 3, c: 0, v: 1 }), op.insCols('sa', 'Alpha', 0, 1), op.colW('sa', 0, 1), op.rowH('sa', 0, 1), op.style('s9', {}), op.add('n', 'N')]);
    const s = r.snapshot.sheets[0] as Sheet;
    expect(Object.getPrototypeOf(s.cells)).toBe(null);
    for (const row of Object.values(s.cells)) expect(Object.getPrototypeOf(row)).toBe(null);
    expect(Object.getPrototypeOf(s.colWidths)).toBe(null);
    expect(Object.getPrototypeOf(s.rowHeights)).toBe(null);
    expect(Object.getPrototypeOf(r.snapshot.styles)).toBe(null);
    const added = r.snapshot.sheets.find((x) => x.id === 'n') as Sheet;
    expect(Object.getPrototypeOf(added.cells)).toBe(null);
    expect(Object.getPrototypeOf(added.colWidths)).toBe(null);
  });
});

describe('apply: unknown sheetId drops every op that names a sheet', () => {
  const nope = 'zzz';
  it.each<[string, SheetOp]>([
    ['setCells', op.set(nope, { r: 0, c: 0, v: 1 })],
    ['insertRows', op.insRows(nope, 'x', 0)],
    ['deleteRows', op.delRows(nope, 'x', 0)],
    ['insertCols', op.insCols(nope, 'x', 0)],
    ['deleteCols', op.delCols(nope, 'x', 0)],
    ['removeSheet', op.remove(nope, 'x')],
    ['renameSheet', op.rename(nope, 'x', 'y')],
    ['moveSheet', op.move(nope, 'z')],
    ['mergeCells', op.merge(nope, rect(0, 0, 1, 1))],
    ['unmergeCells', op.unmerge(nope, rect(0, 0, 1, 1))],
    ['setColWidth', op.colW(nope, 0, 1)],
    ['setRowHeight', op.rowH(nope, 0, 1)],
    ['setFrozen', op.frozen(nope, 0, 0)],
  ])('%s', (_type, o) => {
    expect(one(base(), o)).toBeNull();
  });
});

describe('apply: setCells', () => {
  it('sets each field the patch names, and leaves the others', () => {
    let wb = one(base(), op.set('sa', { r: 2, c: 2, v: 'new' })) as Workbook;
    expect(cellAt(wb.sheets[0], 2, 2)).toEqual({ v: 'new', s: 'st1' });
    wb = one(wb, op.set('sa', { r: 2, c: 2, f: 'A1', s: 'st2' })) as Workbook;
    expect(cellAt(wb.sheets[0], 2, 2)).toEqual({ v: 'new', f: 'A1', s: 'st2' });
    wb = one(wb, op.set('sa', { r: 3, c: 1, v: 1 }, { r: 3, c: 2, v: true }, { r: 3, c: 3, v: { e: '#N/A' } })) as Workbook;
    expect(cellAt(wb.sheets[0], 3, 1)).toEqual({ v: 1 });
    expect(cellAt(wb.sheets[0], 3, 2)).toEqual({ v: true });
    expect(cellAt(wb.sheets[0], 3, 3)).toEqual({ v: { e: '#N/A' } });
  });

  it('null deletes the field, and a cell with no fields is removed, with its row when it was the last', () => {
    let wb = one(base(), op.set('sa', { r: 2, c: 2, s: null })) as Workbook;
    expect(cellAt(wb.sheets[0], 2, 2)).toEqual({ v: 3 });
    wb = one(wb, op.set('sa', { r: 2, c: 2, v: null })) as Workbook;
    expect(cellAt(wb.sheets[0], 2, 2)).toBeUndefined();
    expect(wb.sheets[0]?.cells['2']).toBeUndefined(); // the row is gone
    wb = one(wb, op.set('sa', { r: 1, c: 1, v: null, f: null })) as Workbook;
    expect(wb.sheets[0]?.cells['1']).toBeUndefined();
    // Clearing a cell that is not there changes nothing and is not a drop.
    const same = applySheetOps(wb, [op.set('sa', { r: 3, c: 0, v: null })]);
    expect(same.dropped).toBe(0);
    expect(canon(same.snapshot)).toBe(canon(wb));
  });

  it('several patches, including two for one cell, apply in order', () => {
    const wb = one(base(), op.set('sa', { r: 3, c: 0, v: 1 }, { r: 3, c: 0, v: 2, s: 'st1' }, { r: 3, c: 0, s: null }, { r: 3, c: 1, v: 5 })) as Workbook;
    expect(cellAt(wb.sheets[0], 3, 0)).toEqual({ v: 2 });
    expect(cellAt(wb.sheets[0], 3, 1)).toEqual({ v: 5 });
  });

  it('is atomic: one bad patch drops the whole op', () => {
    const wb = base();
    for (const bad of [
      { r: 6, c: 0, v: 1 }, // row == rowCount
      { r: 0, c: 6, v: 1 }, // col == colCount
      { r: -1, c: 0, v: 1 },
      { r: 0, c: -1, v: 1 },
      { r: 1.5, c: 0, v: 1 },
      { r: 0, c: 0, s: 'unknown-style' },
    ]) {
      const r = applySheetOps(wb, [op.set('sa', { r: 0, c: 0, v: 99 }, bad)]);
      expect(r.dropped).toBe(1);
      expect(r.snapshot).toBe(wb);
    }
    // The last row and column are inside.
    expect(one(wb, op.set('sa', { r: 5, c: 5, v: 1 }))).not.toBeNull();
    // An unknown style is fine when the patch clears the style, or when the style exists.
    expect(one(wb, op.set('sa', { r: 0, c: 0, s: null }))).not.toBeNull();
    expect(one(wb, op.set('sa', { r: 0, c: 0, s: 'st2' }))).not.toBeNull();
  });

  it('does not share the error value object of the op', () => {
    const o = op.set('sa', { r: 3, c: 0, v: { e: '#REF!' } });
    const wb = one(base(), o) as Workbook;
    const stored = cellAt(wb.sheets[0], 3, 0)?.v as { e: string };
    expect(stored).toEqual({ e: '#REF!' });
    expect(stored).not.toBe((o as { cells: Array<{ v: unknown }> }).cells[0]?.v);
  });
});

describe('apply: insertRows', () => {
  it('shifts cells, row heights, merges and the frozen rows, and grows rowCount', () => {
    const wb = one(base(), op.insRows('sa', 'Alpha', 2, 2)) as Workbook;
    const s = wb.sheets[0] as Sheet;
    expect(s.rowCount).toBe(8);
    expect(cellAt(s, 0, 0)).toEqual({ v: 1 });
    expect(cellAt(s, 1, 1)?.v).toBe(2);
    expect(cellAt(s, 2, 2)).toBeUndefined();
    expect(cellAt(s, 4, 2)).toEqual({ v: 3, s: 'st1' });
    expect(cellAt(s, 6, 4)?.v).toBe(4);
    expect(cellAt(s, 7, 0)).toEqual({ v: 'last' });
    expect(s.rowHeights).toEqual({ '4': 30, '7': 18 });
    expect(s.merges).toEqual([rect(0, 0, 1, 1), rect(5, 3, 7, 5)]);
    expect(s.frozen).toEqual({ rows: 2, cols: 1 }); // the insert is at the frozen boundary
  });

  it('a merge that holds the insert point grows, and a frozen pane that holds it grows', () => {
    const wb = one(base(), op.insRows('sa', 'Alpha', 1, 3)) as Workbook;
    const s = wb.sheets[0] as Sheet;
    expect(s.merges[0]).toEqual(rect(0, 0, 4, 1));
    expect(s.frozen).toEqual({ rows: 5, cols: 1 });
  });

  it('rewrites the formulas of every sheet', () => {
    const wb = one(base(), op.insRows('sa', 'Alpha', 1, 1)) as Workbook;
    const [a, b] = wb.sheets as [Sheet, Sheet];
    expect(cellAt(a, 2, 1)?.f).toBe('A1+B4'); // the cell moved down, B3 -> B4, A1 stays
    expect(cellAt(a, 5, 4)?.f).toBe('SUM(A1:E6)'); // grows
    // Another sheet: only qualified references to `Alpha`.
    expect(cellAt(b, 0, 0)?.f).toBe('Alpha!A1+A2'); // A2 is unqualified: on Beta Sheet
    expect(cellAt(b, 1, 1)?.f).toBe("Alpha!B4*'Beta Sheet'!A1");
    expect(cellAt(b, 2, 2)?.f).toBe('SUM(Alpha!A1:E6)');
  });

  it('shifts the references of the sheet that is changed, in its own sheet and in others, by its current name', () => {
    // The op says "Old", but the sheet is named Alpha: the name in state is authoritative.
    const wb = one(base(), op.insRows('sa', 'Old', 0, 1)) as Workbook;
    expect(cellAt(wb.sheets[1], 1, 1)?.f).toBe("Alpha!B4*'Beta Sheet'!A1");
  });

  it('at == rowCount appends rows; past it, or past the maximum, is dropped', () => {
    const wb = base();
    expect((one(wb, op.insRows('sa', 'Alpha', 6, 2)) as Workbook).sheets[0]?.rowCount).toBe(8);
    expect(one(wb, op.insRows('sa', 'Alpha', 7, 1))).toBeNull();
    expect(one(wb, op.insRows('sa', 'Alpha', 0, 0))).toBeNull();
    const big = workbook([sheet('s', 'S', 'a', MAX_ROWS - 1, 3)]);
    expect(one(big, op.insRows('s', 'S', 0, 1))).not.toBeNull();
    expect(one(big, op.insRows('s', 'S', 0, 2))).toBeNull(); // rowCount + count > MAX
    expect(one(big, op.insRows('s', 'S', 0, Number.MAX_SAFE_INTEGER))).toBeNull();
    const full = workbook([sheet('s', 'S', 'a', MAX_ROWS, 3)]);
    expect(one(full, op.insRows('s', 'S', 0, 1))).toBeNull();
  });

  it('a reference that is pushed off the sheet becomes #REF!', () => {
    const wb = workbook([sheet('s', 'S', 'a', 2, 2, { '0,0': fcell('A1048576+B1048575') })]);
    const r = one({ ...wb, sheets: [{ ...(wb.sheets[0] as Sheet), rowCount: 10 }] }, op.insRows('s', 'S', 0, 1)) as Workbook;
    expect(cellAt(r.sheets[0], 1, 0)?.f).toBe('#REF!+B1048576');
  });
});

describe('apply: deleteRows', () => {
  it('removes and shifts cells, row heights, merges and the frozen rows', () => {
    const wb = one(base(), op.delRows('sa', 'Alpha', 0, 2)) as Workbook;
    const s = wb.sheets[0] as Sheet;
    expect(s.rowCount).toBe(4);
    expect(cellAt(s, 0, 0)).toBeUndefined(); // row 0 was deleted
    expect(cellAt(s, 0, 2)).toEqual({ v: 3, s: 'st1' }); // row 2 -> 0
    expect(cellAt(s, 2, 4)?.v).toBe(4);
    expect(cellAt(s, 3, 0)).toEqual({ v: 'last' });
    expect(s.rowHeights).toEqual({ '0': 30, '3': 18 });
    expect(s.merges).toEqual([rect(1, 3, 3, 5)]); // the first merge was inside the deleted rows
    expect(s.frozen).toEqual({ rows: 0, cols: 1 });
  });

  it('a partly deleted merge shrinks, a merge that is left with one cell is removed', () => {
    const shrunk = one(base(), op.delRows('sa', 'Alpha', 4, 1)) as Workbook;
    expect(shrunk.sheets[0]?.merges).toEqual([rect(0, 0, 1, 1), rect(3, 3, 4, 5)]);
    const wide = workbook([sheet('s', 'S', 'a', 5, 5, {}, { merges: [rect(1, 1, 2, 1), rect(3, 3, 3, 4)] })]);
    const r = one(wide, op.delRows('s', 'S', 2, 1)) as Workbook;
    expect(r.sheets[0]?.merges).toEqual([rect(2, 3, 2, 4)]); // the 2 x 1 merge became 1 x 1 and was removed
  });

  it('frozen rows lose the deleted ones that were frozen', () => {
    const f = (at: number, count: number): number => ((one(base(), op.delRows('sa', 'Alpha', at, count)) as Workbook).sheets[0] as Sheet).frozen.rows;
    expect(f(0, 1)).toBe(1);
    expect(f(1, 3)).toBe(1);
    expect(f(2, 3)).toBe(2);
    expect(f(4, 1)).toBe(2);
  });

  it('a deleted reference becomes #REF! and a shrunk range shrinks', () => {
    const wb = one(base(), op.delRows('sa', 'Alpha', 2, 1)) as Workbook;
    const [a, b] = wb.sheets as [Sheet, Sheet];
    expect(cellAt(a, 1, 1)?.f).toBe('A1+#REF!'); // B3 was deleted
    expect(cellAt(a, 3, 4)?.f).toBe('SUM(A1:E4)');
    expect(cellAt(b, 1, 1)?.f).toBe("Alpha!#REF!*'Beta Sheet'!A1");
    expect(cellAt(b, 2, 2)?.f).toBe('SUM(Alpha!A1:E4)');
  });

  it('drops a delete past the end, and a delete that would leave no rows', () => {
    const wb = base();
    expect(one(wb, op.delRows('sa', 'Alpha', 5, 2))).toBeNull(); // 5 + 2 > 6
    expect(one(wb, op.delRows('sa', 'Alpha', 6, 1))).toBeNull();
    expect(one(wb, op.delRows('sa', 'Alpha', 0, 6))).toBeNull(); // all rows
    expect(one(wb, op.delRows('sa', 'Alpha', 0, 5))).not.toBeNull(); // one row left
    expect(one(wb, op.delRows('sa', 'Alpha', 1, 5))).not.toBeNull();
    expect(one(wb, op.delRows('sa', 'Alpha', 0, 0))).toBeNull();
    expect(one(wb, op.delRows('sa', 'Alpha', Number.MAX_SAFE_INTEGER, 1))).toBeNull();
    const single = workbook([sheet('s', 'S', 'a', 1, 1)]);
    expect(one(single, op.delRows('s', 'S', 0, 1))).toBeNull();
  });
});

describe('apply: insertCols and deleteCols', () => {
  it('insertCols shifts cells, widths, merges and the frozen columns, and grows colCount', () => {
    const wb = one(base(), op.insCols('sa', 'Alpha', 1, 2)) as Workbook;
    const s = wb.sheets[0] as Sheet;
    expect(s.colCount).toBe(8);
    expect(cellAt(s, 0, 0)).toEqual({ v: 1 });
    expect(cellAt(s, 1, 3)?.v).toBe(2); // col 1 -> 3
    expect(cellAt(s, 2, 4)).toEqual({ v: 3, s: 'st1' });
    expect(cellAt(s, 4, 6)?.v).toBe(4);
    expect(s.colWidths).toEqual({ '3': 80, '6': 40 });
    expect(s.merges).toEqual([rect(0, 0, 1, 3), rect(3, 5, 5, 7)]); // the first holds the insert point: it grows
    expect(s.frozen).toEqual({ rows: 2, cols: 1 }); // the insert is at the frozen boundary
    const inside = one(base(), op.insCols('sa', 'Alpha', 0, 1)) as Workbook;
    expect(inside.sheets[0]?.frozen).toEqual({ rows: 2, cols: 2 });
  });

  it('insertCols rewrites formulas', () => {
    const wb = one(base(), op.insCols('sa', 'Alpha', 1, 1)) as Workbook;
    const [a, b] = wb.sheets as [Sheet, Sheet];
    expect(cellAt(a, 1, 2)?.f).toBe('A1+C3'); // the cell moved right and B3 -> C3
    expect(cellAt(a, 4, 5)?.f).toBe('SUM(A1:F5)');
    expect(cellAt(b, 0, 0)?.f).toBe('Alpha!A1+A2');
    expect(cellAt(b, 1, 1)?.f).toBe("Alpha!C3*'Beta Sheet'!A1");
  });

  it('deleteCols removes and shifts, and drops a row that is left empty', () => {
    const wb = one(base(), op.delCols('sa', 'Alpha', 0, 1)) as Workbook;
    const s = wb.sheets[0] as Sheet;
    expect(s.colCount).toBe(5);
    expect(cellAt(s, 0, 0)).toBeUndefined();
    expect(s.cells['0']).toBeUndefined(); // row 0 only had (0,0)
    expect(s.cells['5']).toBeUndefined(); // row 5 only had (5,0)
    expect(cellAt(s, 1, 0)?.v).toBe(2);
    expect(s.colWidths).toEqual({ '0': 80, '3': 40 });
    expect(s.merges).toEqual([rect(0, 0, 1, 0), rect(3, 2, 5, 4)]); // (0,0)-(1,1) shrank to one column
    expect(s.frozen).toEqual({ rows: 2, cols: 0 });
    const f = cellAt(s, 1, 0)?.f;
    expect(f).toBe('#REF!+A3'); // A1 was deleted, B3 -> A3
  });

  it('deleteCols shrinks ranges, removes a merge left with one cell, and keeps the rows of the other axis', () => {
    const wb = one(base(), op.delCols('sa', 'Alpha', 4, 1)) as Workbook;
    expect(wb.sheets[0]?.merges).toEqual([rect(0, 0, 1, 1), rect(3, 3, 5, 4)]);
    expect(cellAt(wb.sheets[0], 4, 4)).toBeUndefined();
    const onecol = workbook([sheet('s', 'S', 'a', 5, 5, {}, { merges: [rect(1, 1, 1, 2)] })]);
    expect((one(onecol, op.delCols('s', 'S', 2, 1)) as Workbook).sheets[0]?.merges).toEqual([]);
  });

  it('drops out-of-range and emptying column ops, and a count past the maximum', () => {
    const wb = base();
    expect(one(wb, op.delCols('sa', 'Alpha', 5, 2))).toBeNull();
    expect(one(wb, op.delCols('sa', 'Alpha', 0, 6))).toBeNull();
    expect(one(wb, op.delCols('sa', 'Alpha', 0, 5))).not.toBeNull();
    expect(one(wb, op.insCols('sa', 'Alpha', 7, 1))).toBeNull();
    expect(one(wb, op.insCols('sa', 'Alpha', 6, 1))).not.toBeNull();
    const big = workbook([sheet('s', 'S', 'a', 3, MAX_COLS - 1)]);
    expect(one(big, op.insCols('s', 'S', 0, 1))).not.toBeNull();
    expect(one(big, op.insCols('s', 'S', 0, 2))).toBeNull();
  });

  it('column and row ops do not touch the other axis', () => {
    const wb = base();
    const cols = one(wb, op.insCols('sa', 'Alpha', 0, 1)) as Workbook;
    expect(cols.sheets[0]?.rowCount).toBe(6);
    expect(cols.sheets[0]?.rowHeights).toEqual(wb.sheets[0]?.rowHeights);
    const rows = one(wb, op.insRows('sa', 'Alpha', 0, 1)) as Workbook;
    expect(rows.sheets[0]?.colCount).toBe(6);
    expect(rows.sheets[0]?.colWidths).toEqual(wb.sheets[0]?.colWidths);
  });
});

describe('apply: addSheet, removeSheet, renameSheet and moveSheet', () => {
  it('addSheet adds an empty sheet and sorts by (order, id)', () => {
    const wb = one(base(), op.add('n1', 'Mid', 'aV', 4, 7)) as Workbook;
    expect(wb.sheets.map((s) => s.id)).toEqual(['sa', 'n1', 'sb']);
    const s = wb.sheets[1] as Sheet;
    expect(s).toMatchObject({ name: 'Mid', order: 'aV', rowCount: 4, colCount: 7, merges: [], frozen: { rows: 0, cols: 0 } });
    expect(Object.keys(s.cells)).toEqual([]);
    // Equal order keys: the id breaks the tie.
    const tie = applySheetOps(base(), [op.add('zz', 'Z', 'a'), op.add('a0', 'A', 'a')]).snapshot;
    expect(tie.sheets.map((x) => x.id)).toEqual(['a0', 'sa', 'zz', 'sb']);
  });

  it('addSheet drops a duplicate id, and does not drop on a name collision', () => {
    const wb = base();
    expect(one(wb, op.add('sa', 'Other'))).toBeNull();
    const dup = applySheetOps(wb, [op.add('n1', 'alpha'), op.add('n2', 'ALPHA')]);
    expect(dup.dropped).toBe(0);
    expect(dup.snapshot.sheets.map((s) => s.name)).toEqual(['Alpha', 'Beta Sheet', 'alpha', 'ALPHA']);
  });

  it('addSheet drops a size that is out of range', () => {
    expect(one(base(), op.add('n', 'N', 'c', 0, 1))).toBeNull();
    expect(one(base(), op.add('n', 'N', 'c', 1, 0))).toBeNull();
    expect(one(base(), op.add('n', 'N', 'c', MAX_ROWS + 1, 1))).toBeNull();
    expect(one(base(), op.add('n', 'N', 'c', 1, MAX_COLS + 1))).toBeNull();
    expect(one(base(), op.add('n', 'N', 'c', MAX_ROWS, MAX_COLS))).not.toBeNull();
  });

  it('removeSheet removes it and turns the qualified references to it into #REF!', () => {
    const wb = one(base(), op.remove('sa', 'Alpha')) as Workbook;
    expect(wb.sheets.map((s) => s.id)).toEqual(['sb']);
    const b = wb.sheets[0] as Sheet;
    expect(cellAt(b, 0, 0)?.f).toBe('#REF!+A2');
    expect(cellAt(b, 1, 1)?.f).toBe("#REF!*'Beta Sheet'!A1");
    expect(cellAt(b, 2, 2)?.f).toBe('SUM(#REF!)');
  });

  it('removeSheet drops the last sheet, and names the sheet by its current name in state', () => {
    const one1 = workbook([sheet('only', 'Only', 'a', 1, 1)]);
    expect(one(one1, op.remove('only', 'Only'))).toBeNull();
    const wb = one(base(), op.remove('sa', 'a name that is out of date')) as Workbook;
    expect(cellAt(wb.sheets[0], 0, 0)?.f).toBe('#REF!+A2');
  });

  it('renameSheet sets the name and rewrites the formulas of all sheets that refer to it', () => {
    const wb = one(base(), op.rename('sa', 'Data 2024', 'Alpha')) as Workbook;
    expect(wb.sheets[0]?.name).toBe('Data 2024');
    expect(cellAt(wb.sheets[1], 0, 0)?.f).toBe("'Data 2024'!A1+A2");
    expect(cellAt(wb.sheets[1], 2, 2)?.f).toBe("SUM('Data 2024'!A1:E5)");
    expect(cellAt(wb.sheets[0], 1, 1)?.f).toBe('A1+B3'); // unqualified: unchanged
    const b = one(wb, op.rename('sb', 'B', 'Beta Sheet')) as Workbook;
    expect(cellAt(b.sheets[1], 1, 1)?.f).toBe("'Data 2024'!B3*B!A1"); // its own qualified reference follows
  });

  it('renameSheet takes its target from the state, and does not drop on a name collision', () => {
    const wb = one(base(), op.rename('sa', 'beta SHEET', 'something else')) as Workbook;
    expect(wb.sheets[0]?.name).toBe('beta SHEET');
    expect(cellAt(wb.sheets[1], 0, 0)?.f).toBe("'beta SHEET'!A1+A2");
  });

  it('moveSheet sets the order and re-sorts, and ties are broken by id', () => {
    const wb = one(base(), op.move('sa', 'c')) as Workbook;
    expect(wb.sheets.map((s) => s.id)).toEqual(['sb', 'sa']);
    expect(wb.sheets[1]?.order).toBe('c');
    const tied = one(base(), op.move('sb', 'a')) as Workbook;
    expect(tied.sheets.map((s) => s.id)).toEqual(['sa', 'sb']); // equal keys: 'sa' < 'sb'
  });
});

describe('apply: mergeCells and unmergeCells', () => {
  it('mergeCells adds the range and keeps the merges in order', () => {
    const wb = one(base(), op.merge('sa', rect(2, 0, 2, 3))) as Workbook;
    expect(wb.sheets[0]?.merges).toEqual([rect(0, 0, 1, 1), rect(2, 0, 2, 3), rect(3, 3, 5, 5)]);
  });

  it('mergeCells drops a range that intersects a merge, is out of bounds, is a single cell or is not normalized', () => {
    const wb = base();
    expect(one(wb, op.merge('sa', rect(1, 1, 2, 2)))).toBeNull(); // shares (1,1)
    expect(one(wb, op.merge('sa', rect(0, 0, 1, 1)))).toBeNull(); // the same range
    expect(one(wb, op.merge('sa', rect(4, 4, 5, 5)))).toBeNull(); // inside a merge
    expect(one(wb, op.merge('sa', rect(2, 0, 2, 6)))).toBeNull(); // past the last column
    expect(one(wb, op.merge('sa', rect(5, 0, 6, 0)))).toBeNull(); // past the last row
    expect(one(wb, op.merge('sa', rect(2, 2, 2, 2)))).toBeNull(); // one cell
    expect(one(wb, op.merge('sa', rect(3, 0, 2, 1)))).toBeNull(); // r0 > r1
    expect(one(wb, op.merge('sa', rect(-1, 0, 2, 1)))).toBeNull();
    expect(one(wb, op.merge('sa', rect(2, 0, 3, 2)))).not.toBeNull(); // touches the merge at an edge only
  });

  it('unmergeCells removes exactly the listed merges and ignores the others', () => {
    const wb = one(base(), op.unmerge('sa', rect(0, 0, 1, 1), rect(9, 9, 9, 9))) as Workbook;
    expect(wb.sheets[0]?.merges).toEqual([rect(3, 3, 5, 5)]);
    const partial = applySheetOps(base(), [op.unmerge('sa', rect(0, 0, 1, 0))]);
    expect(partial.dropped).toBe(0);
    expect(partial.snapshot.sheets[0]?.merges).toHaveLength(2); // not an exact match: kept
  });
});

describe('apply: dimensions, frozen panes and styles', () => {
  it('setColWidth and setRowHeight set the key, or delete it for null, and drop an index outside the sheet', () => {
    let wb = one(base(), op.colW('sa', 2, 55)) as Workbook;
    expect(wb.sheets[0]?.colWidths).toEqual({ '1': 80, '2': 55, '4': 40 });
    wb = one(wb, op.colW('sa', 1, null)) as Workbook;
    expect(wb.sheets[0]?.colWidths).toEqual({ '2': 55, '4': 40 });
    wb = one(wb, op.rowH('sa', 0, 22.5)) as Workbook;
    expect(wb.sheets[0]?.rowHeights).toEqual({ '0': 22.5, '2': 30, '5': 18 });
    wb = one(wb, op.rowH('sa', 2, null)) as Workbook;
    expect(wb.sheets[0]?.rowHeights).toEqual({ '0': 22.5, '5': 18 });
    expect(one(base(), op.colW('sa', 6, 1))).toBeNull();
    expect(one(base(), op.colW('sa', -1, 1))).toBeNull();
    expect(one(base(), op.colW('sa', 5, 1))).not.toBeNull();
    expect(one(base(), op.rowH('sa', 6, 1))).toBeNull();
    expect(one(base(), op.rowH('sa', 5, 1))).not.toBeNull();
    // Clearing a size that is not set is not a drop.
    expect(one(base(), op.colW('sa', 0, null))).not.toBeNull();
  });

  it('setFrozen sets both counts, and drops one past the sheet', () => {
    expect((one(base(), op.frozen('sa', 3, 4)) as Workbook).sheets[0]?.frozen).toEqual({ rows: 3, cols: 4 });
    expect((one(base(), op.frozen('sa', 6, 6)) as Workbook).sheets[0]?.frozen).toEqual({ rows: 6, cols: 6 });
    expect((one(base(), op.frozen('sa', 0, 0)) as Workbook).sheets[0]?.frozen).toEqual({ rows: 0, cols: 0 });
    expect(one(base(), op.frozen('sa', 7, 0))).toBeNull();
    expect(one(base(), op.frozen('sa', 0, 7))).toBeNull();
    expect(one(base(), op.frozen('sa', -1, 0))).toBeNull();
  });

  it('defineStyle adds a style, and a style id that exists is overwritten', () => {
    const style = { font: { bold: true, size: 14 } };
    let wb = one(base(), op.style('st9', style)) as Workbook;
    expect(wb.styles['st9']).toEqual(style);
    expect(Object.keys(wb.styles).sort()).toEqual(['st1', 'st2', 'st9']);
    wb = one(wb, op.style('st9', { numFmt: '0%' })) as Workbook;
    expect(wb.styles['st9']).toEqual({ numFmt: '0%' });
    // A cell can use the new style straight away.
    expect(one(wb, op.set('sa', { r: 0, c: 0, s: 'st9' }))).not.toBeNull();
    // A style named __proto__ is an ordinary key of the table.
    const p = one(base(), op.style('__proto__', style)) as Workbook;
    expect(Object.keys(p.styles)).toContain('__proto__');
    expect(({} as { font?: unknown }).font).toBeUndefined();
  });
});

describe('apply: formula rewriting', () => {
  it('uses the sheet name in state, so a rename and an insert in one batch agree', () => {
    const r = applySheetOps(base(), [op.rename('sa', 'Data', 'Alpha'), op.insRows('sa', 'Data', 0, 1)]);
    expect(r.dropped).toBe(0);
    expect(cellAt(r.snapshot.sheets[1], 0, 0)?.f).toBe('Data!A2+A2');
  });

  it('a removed sheet leaves #REF! that a later rename and a later insert keep', () => {
    const r = applySheetOps(base(), [op.remove('sa', 'Alpha'), op.rename('sb', 'Q', 'Beta Sheet'), op.insRows('sb', 'Q', 0, 1)]);
    expect(r.dropped).toBe(0);
    expect(cellAt(r.snapshot.sheets[0], 1, 0)?.f).toBe('#REF!+A3');
  });

  it('a cell value is never changed by a rewrite, only the formula', () => {
    const wb = one(base(), op.insRows('sa', 'Alpha', 0, 1)) as Workbook;
    expect(cellAt(wb.sheets[0], 2, 1)?.v).toBe(2);
  });

  it('opaque formulas are kept as they are', () => {
    const wb = workbook([sheet('s', 'S', 'a', 3, 3, { '0,0': fcell('Table1[Col]+A1'), '0,1': fcell('Sheet1:Sheet3!A1') })]);
    const r = one(wb, op.insRows('s', 'S', 0, 1)) as Workbook;
    expect(cellAt(r.sheets[0], 1, 0)?.f).toBe('Table1[Col]+A1');
    expect(cellAt(r.sheets[0], 1, 1)?.f).toBe('Sheet1:Sheet3!A1');
  });

  it('shares the cells and rows whose formula did not change', () => {
    const wb = base();
    const r = one(wb, op.insRows('sa', 'Alpha', 6, 1)) as Workbook; // after every row: nothing to rewrite
    expect(r.sheets[1]).toBe(wb.sheets[1]);
    expect(r.sheets[0]?.cells['0']).toBe(wb.sheets[0]?.cells['0']);
  });
});

describe('supersededValues', () => {
  const wb = base();
  const set = (...cells: CellPatch[]): Extract<SheetOp, { type: 'setCells' }> => op.set('sa', ...cells) as Extract<SheetOp, { type: 'setCells' }>;

  it('gives the cell that each patch would overwrite, in patch order', () => {
    expect(supersededValues(wb, set({ r: 0, c: 0, v: 5 }, { r: 2, c: 2, s: null }))).toEqual([
      { sheetId: 'sa', r: 0, c: 0, before: { v: 1 } },
      { sheetId: 'sa', r: 2, c: 2, before: { v: 3, s: 'st1' } },
    ]);
  });

  it('gives null for an empty cell, and all the fields of a cell with a formula', () => {
    expect(supersededValues(wb, set({ r: 3, c: 0, v: 1 }, { r: 1, c: 1, v: 1 }))).toEqual([
      { sheetId: 'sa', r: 3, c: 0, before: null },
      { sheetId: 'sa', r: 1, c: 1, before: { f: 'A1+B3', v: 2 } },
    ]);
  });

  it('names a cell once even when two patches name it', () => {
    expect(supersededValues(wb, set({ r: 0, c: 0, v: 5 }, { r: 0, c: 0, v: 6 }))).toEqual([{ sheetId: 'sa', r: 0, c: 0, before: { v: 1 } }]);
  });

  it('gives nothing for an op that apply would drop', () => {
    expect(supersededValues(wb, op.set('nope', { r: 0, c: 0, v: 1 }) as never)).toEqual([]);
    expect(supersededValues(wb, set({ r: 0, c: 0, v: 5 }, { r: 6, c: 0, v: 5 }))).toEqual([]);
    expect(supersededValues(wb, set({ r: 0, c: 0, s: 'no-such-style' }))).toEqual([]);
    expect(supersededValues(wb, set())).toEqual([]);
  });

  it('gives copies, and does not change the workbook', () => {
    const before = canon(wb);
    const out = supersededValues(wb, set({ r: 4, c: 4, v: 1 }, { r: 0, c: 0, v: { e: '#N/A' } }));
    (out[0]?.before as Cell).f = 'changed';
    expect(canon(wb)).toBe(before);
    const errCell = workbook([sheet('sa', 'A', 'a', 2, 2, { '0,0': { v: { e: '#DIV/0!' } } })]);
    const e = supersededValues(errCell, set({ r: 0, c: 0, v: 1 }));
    expect(e[0]?.before).toEqual({ v: { e: '#DIV/0!' } });
    expect((e[0]?.before as { v: object }).v).not.toBe((errCell.sheets[0]?.cells['0']?.['0'] as { v: object }).v);
  });

  it('reports what the earlier op of a batch wrote, when it is called on the workbook after it', () => {
    const first = set({ r: 3, c: 0, v: 'first' });
    const second = set({ r: 3, c: 0, v: 'second' });
    expect(supersededValues(wb, first)).toEqual([{ sheetId: 'sa', r: 3, c: 0, before: null }]);
    const after = applySheetOps(wb, [first]).snapshot;
    expect(supersededValues(after, second)).toEqual([{ sheetId: 'sa', r: 3, c: 0, before: { v: 'first' } }]);
  });
});
