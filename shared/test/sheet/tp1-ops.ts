/**
 * The fixed op generator of the TP1 enumeration (LLD Part 1 §9.9): every op type with small
 * index, count and range sets, valid on {@link tp1Base} (so `apply` drops none of them there).
 */
import type { SheetOp } from '../../src/sheet/ops.js';
import { op, rect } from './fixtures.js';

const SHEETS = [
  { id: 'sa', name: 'Alpha' },
  { id: 'sb', name: 'Beta Sheet' },
] as const;

/** (at, count) pairs for inserts, including `at == 5`, which appends. */
const INSERTS: Array<[number, number]> = [[0, 1], [1, 1], [1, 2], [3, 1], [5, 1]];
/** (at, count) pairs for deletes. Two of these never delete all 5 rows or columns together. */
const DELETES: Array<[number, number]> = [[0, 1], [1, 1], [1, 2], [3, 2], [4, 1]];

export function tp1Ops(): SheetOp[] {
  const ops: SheetOp[] = [];

  // setCells: one field, both fields, clears, partial fields, formulas, two sheets.
  ops.push(
    op.set('sa', { r: 1, c: 1, v: 9 }),
    op.set('sa', { r: 1, c: 1, f: 'A1*2' }),
    op.set('sa', { r: 1, c: 1, v: 5, f: null }),
    op.set('sa', { r: 1, c: 1, v: 6, f: 'B1+1' }),
    op.set('sa', { r: 1, c: 1, s: 'st1' }),
    op.set('sa', { r: 1, c: 1, s: null }),
    op.set('sa', { r: 2, c: 2, v: 7, s: 'st2' }, { r: 3, c: 0, f: 'B1+1' }),
    op.set('sa', { r: 3, c: 3, f: "'Beta Sheet'!C3+Alpha!A1" }),
    op.set('sa', { r: 0, c: 0, v: null }),
    op.set('sa', { r: 4, c: 4, f: 'SUM(B1:B5)' }, { r: 1, c: 1, v: 't' }),
    op.set('sa', { r: 2, c: 0, v: true }, { r: 0, c: 1, f: 'A1:A2', s: null }),
    op.set('sb', { r: 1, c: 1, v: 8 }),
    op.set('sb', { r: 1, c: 1, f: 'Alpha!B2' }),
    op.set('sb', { r: 2, c: 2, f: 'SUM(A1:C3)', s: 'st1' }),
    op.set('sb', { r: 4, c: 0, v: { e: '#N/A' } }),
  );

  // Structural ops on both sheets and both axes.
  for (const { id, name } of SHEETS) {
    for (const [at, count] of INSERTS) {
      ops.push(op.insRows(id, name, at, count), op.insCols(id, name, at, count));
    }
    for (const [at, count] of DELETES) {
      ops.push(op.delRows(id, name, at, count), op.delCols(id, name, at, count));
    }
  }

  // addSheet: two that collide with each other and with the rename targets below.
  ops.push(op.add('n1', 'Gamma'), op.add('n2', 'GAMMA', 'c'), op.add('n3', 'Delta', 'a5'));
  ops.push(op.remove('sa', 'Alpha'), op.remove('sb', 'Beta Sheet'));
  ops.push(
    op.rename('sa', 'Zed', 'Alpha'),
    op.rename('sa', "Q'x", 'Alpha'),
    op.rename('sb', 'zed', 'Beta Sheet'),
    op.rename('sb', 'Gamma', 'Beta Sheet'),
  );
  ops.push(op.move('sa', 'c'), op.move('sa', 'a5'), op.move('sb', 'a5'), op.move('sb', 'Z'));

  // Merges. The first four on `sa` and the last two on `sb` are valid on the base and some
  // of them overlap each other.
  ops.push(
    op.merge('sa', rect(2, 0, 3, 1)),
    op.merge('sa', rect(2, 1, 3, 3)),
    op.merge('sa', rect(4, 0, 4, 2)),
    op.merge('sa', rect(1, 3, 2, 4)),
    op.merge('sb', rect(0, 0, 1, 1)),
    op.merge('sb', rect(0, 1, 2, 2)),
    op.unmerge('sa', rect(0, 0, 1, 1)),
    op.unmerge('sb', rect(3, 3, 4, 4)),
  );

  ops.push(
    op.colW('sa', 1, 100),
    op.colW('sa', 1, null),
    op.colW('sa', 3, 50),
    op.colW('sb', 2, 70),
    op.rowH('sa', 2, 40),
    op.rowH('sa', 2, null),
    op.rowH('sa', 4, 20),
    op.rowH('sb', 1, 25),
    op.rowH('sb', 3, 35),
    op.frozen('sa', 2, 1),
    op.frozen('sa', 0, 0),
    op.frozen('sa', 3, 2),
    op.frozen('sb', 1, 1),
    op.frozen('sb', 4, 3),
    op.style('st3', { font: { bold: true } }),
    op.style('st3', { fill: { color: '#ff0000' } }),
    op.style('st4', { numFmt: '0.00' }),
  );
  return ops;
}
