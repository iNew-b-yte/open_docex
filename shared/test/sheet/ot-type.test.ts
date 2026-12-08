/**
 * `SheetOtType` (LLD Part 1 §9.6, §7): the laws L1–L8 through `runOtLaws`, `rebase`, and the
 * client's `transform(remote, pending)`.
 */
import { describe, expect, it } from 'vitest';
import * as root from '../../src/index.js';
import { OpenDocexError } from '../../src/errors/index.js';
import { DEFAULT_CHUNK_LIMITS } from '../../src/ot/index.js';
import type { Chunk } from '../../src/ot/index.js';
import { applySheetOps } from '../../src/sheet/apply.js';
import type { SheetChunkData } from '../../src/sheet/chunk.js';
import type { Cell, Workbook } from '../../src/sheet/model.js';
import { SheetOtType } from '../../src/sheet/ot-type.js';
import type { SheetOp } from '../../src/sheet/ops.js';
import { xformSheetOps } from '../../src/sheet/transform.js';
import { runOtLaws } from '../ot/laws.js';
import { canon, fcell, op, rect, sheet, tp1Base, workbook, STYLE_BOLD } from './fixtures.js';

function manyRows(n: number): Workbook {
  const cells: Record<string, Cell> = {};
  for (let r = 0; r < n; r++) {
    cells[`${String(r)},0`] = { v: r };
    cells[`${String(r)},1`] = r % 3 === 0 ? fcell(`A${String(r + 1)}*2`, r * 2) : { v: `row ${String(r)}`, s: 'st1' };
  }
  return workbook([sheet('big', 'Big', 'a', n, 3, cells, { colWidths: { '0': 50 }, merges: [rect(0, 0, 0, 1)] })], { st1: STYLE_BOLD });
}

const hugeRow = (): Workbook => {
  const cells: Record<string, Cell> = { '0,0': { v: 'first' }, '2,0': { v: 'last' } };
  for (let c = 0; c < 300; c++) cells[`1,${String(c)}`] = { v: 'z'.repeat(1000) };
  return workbook([sheet('s', 'S', 'a', 3, 300, cells)]);
};

const manyStyles = (): Workbook => {
  const styles: Record<string, import('../../src/sheet/model.js').Style> = {};
  for (let i = 0; i < 40; i++) styles[`s${String(i)}`] = { font: { size: 8 + i, family: 'Arial' }, fill: { color: '#aabbcc' } };
  return workbook([sheet('s', 'S', 'a', 3, 3, { '0,0': { v: 1, s: 's39' } })], styles);
};

const unitsIn = (c: Chunk<SheetChunkData>): number => {
  const d = c.data;
  if (d.part === 'rows') return d.rows.length;
  if (d.part === 'styles') return Object.keys(d.styles).length;
  return 1; // the workbook part is one unit
};

describe('SheetOtType: laws L1–L8 (LLD Part 1 §7)', () => {
  runOtLaws(SheetOtType, {
    snapshots: [
      tp1Base(),
      workbook([sheet('only', 'Only', 'a', 1, 1)]),
      manyRows(1200),
      manyRows(501),
      hugeRow(),
      manyStyles(),
    ],
    applyCases: [
      { snapshot: tp1Base(), ops: [op.set('sa', { r: 0, c: 0, v: 9 }), op.set('nope', { r: 0, c: 0, v: 1 }), op.insRows('sa', 'Alpha', 1, 2), op.set('sa', { r: 7, c: 0, v: 'x' })] },
      { snapshot: tp1Base(), ops: [op.delRows('sa', 'Alpha', 0, 5), op.delRows('sb', 'Beta Sheet', 0, 4), op.remove('sa', 'Alpha'), op.remove('sb', 'Beta Sheet')] },
      { snapshot: tp1Base(), ops: [op.add('n1', 'Gamma'), op.add('n1', 'Again'), op.rename('sa', 'Zed', 'Alpha'), op.merge('sa', rect(0, 0, 1, 1))] },
      { snapshot: manyRows(30), ops: [op.insCols('big', 'Big', 1, 2), op.delCols('big', 'Big', 0, 1), op.colW('big', 9, 1), op.frozen('big', 3, 1), op.style('s9', {})] },
    ],
    rebaseCases: [
      { ops: [op.set('sa', { r: 1, c: 1, v: 1 }), op.insRows('sa', 'Alpha', 2, 1)], over: [op.insRows('sa', 'Alpha', 0, 2)] },
      { ops: [op.delRows('sa', 'Alpha', 1, 3)], over: [op.insRows('sa', 'Alpha', 2, 2), op.set('sa', { r: 0, c: 0, v: 1 })] },
      { ops: [op.add('n1', 'Gamma')], over: [op.rename('sb', 'gamma', 'Beta Sheet')] },
      { ops: [op.merge('sa', rect(2, 0, 3, 1))], over: [op.merge('sa', rect(3, 0, 4, 1))] },
    ],
    limits: [
      DEFAULT_CHUNK_LIMITS,
      { textBlocks: 200, sheetRows: 1, maxBytes: 262144 },
      { textBlocks: 200, sheetRows: 3, maxBytes: 1000 },
      { textBlocks: 200, sheetRows: 500, maxBytes: 200 },
      { textBlocks: 200, sheetRows: 500, maxBytes: 20_000 },
    ],
    unitsIn,
    validOps: [
      {
        input: [{ type: 'setCells', sheetId: 'sa', junk: 1, cells: [{ r: 0, c: 0, v: 5, extra: true }] }, { type: 'moveSheet', sheetId: 'sa', order: 'aV' }],
        expected: [{ type: 'setCells', sheetId: 'sa', cells: [{ r: 0, c: 0, v: 5 }] }, { type: 'moveSheet', sheetId: 'sa', order: 'aV' }],
      },
      { input: [{ type: 'mergeCells', sheetId: 'sa', range: { r0: 0, c0: 0, r1: 1, c1: 1, x: 0 } }], expected: [op.merge('sa', rect(0, 0, 1, 1))] },
    ],
    invalidOps: [
      undefined,
      null,
      [],
      {},
      [{}],
      [{ type: 'setCells', sheetId: 'sa', cells: [{ r: -1, c: 0 }] }],
      [{ type: 'insertRows', sheetId: 'sa', sheetName: 'Alpha', at: 0, count: 0 }],
      [{ type: 'mergeCells', sheetId: 'sa', range: rect(0, 0, 0, 0) }],
    ],
  });

  it('is the sheet kind and is frozen', () => {
    expect(SheetOtType.kind).toBe('sheet');
    expect(Object.isFrozen(SheetOtType)).toBe(true);
  });

  it('is exported from the package root and from ./sheet', async () => {
    expect(root.SheetOtType).toBe(SheetOtType);
    expect(typeof root.transformSheetOp).toBe('function');
    expect(typeof root.xformSheetOps).toBe('function');
    expect(typeof root.orderKeyBetween).toBe('function');
    expect(typeof root.shiftFormulaReferences).toBe('function');
    expect(typeof root.isShiftableFormula).toBe('function');
    expect(typeof root.quoteSheetName).toBe('function');
    expect(typeof root.supersededValues).toBe('function');
    expect(typeof root.validateWorkbook).toBe('function');
    // The other modules are still there.
    expect(typeof root.TextOtType.apply).toBe('function');
    expect(typeof root.encodeMessage).toBe('function');
    const sub = await import('@open-docex/shared/sheet');
    expect(sub.SheetOtType).toBe(SheetOtType);
    expect(Object.keys(sub).sort()).toEqual(
      ['SheetOtType', 'isShiftableFormula', 'orderKeyBetween', 'quoteSheetName', 'shiftFormulaReferences', 'supersededValues', 'transformSheetOp', 'validateWorkbook', 'xformSheetOps'].sort(),
    );
  });

  it('serializeSnapshot gives JSON-safe data and deserializeSnapshot rebuilds the workbook', () => {
    const wb = tp1Base();
    const json = JSON.parse(JSON.stringify(SheetOtType.serializeSnapshot(wb))) as unknown;
    expect(canon(SheetOtType.deserializeSnapshot(json))).toBe(canon(wb));
    try {
      SheetOtType.deserializeSnapshot({ sheets: [{ id: 'x' }], styles: {} });
      expect.unreachable();
    } catch (e) {
      expect(OpenDocexError.is(e, 'DOCUMENT_FAULTED')).toBe(true);
    }
  });

  it('apply is applySheetOps: it keeps going after a dropped op and reports the count', () => {
    const r = SheetOtType.apply(tp1Base(), [op.set('nope', { r: 0, c: 0, v: 1 }), op.set('sa', { r: 0, c: 0, v: 2 })]);
    expect(r.dropped).toBe(1);
    expect(r.applied).toHaveLength(1);
    expect(r.snapshot.sheets[0]?.cells['0']?.['0']).toEqual({ v: 2 });
  });
});

describe('SheetOtType.rebase(ops, over)', () => {
  it('is xformSheetOps(ops, over)[0], with ops later than over', () => {
    const ops = [op.insRows('sa', 'Alpha', 2, 1), op.set('sa', { r: 3, c: 3, v: 1 })];
    const over = [op.insRows('sa', 'Alpha', 2, 2)];
    expect(SheetOtType.rebase(ops, over)).toEqual(xformSheetOps(ops, over)[0]);
    expect(SheetOtType.rebase(ops, over)).toEqual([op.insRows('sa', 'Alpha', 4, 1), op.set('sa', { r: 5, c: 3, v: 1 })]);
  });

  it('applies on top of the committed ops, as the server does: validate, rebase, apply', () => {
    const S = tp1Base();
    const over: SheetOp[] = [op.delRows('sa', 'Alpha', 0, 2), op.set('sa', { r: 0, c: 0, v: 'committed' })];
    const head = applySheetOps(S, over).snapshot;
    const raw = [{ type: 'setCells', sheetId: 'sa', cells: [{ r: 3, c: 3, v: 'mine', stray: 1 }] }];
    const rebased = SheetOtType.rebase(SheetOtType.validateOps(raw), over);
    const r = SheetOtType.apply(head, rebased);
    expect(r.dropped).toBe(0);
    expect(r.snapshot.sheets[0]?.cells['1']?.['3']?.v).toBe('mine'); // row 3 moved up by 2; its formula is not touched
  });
});

describe('SheetOtType.transform(remote, pending) for the client (HLD §13)', () => {
  it('pending is the later list: [p, r] = xformSheetOps(pending, remote)', () => {
    const remote = [op.insRows('sa', 'Alpha', 1, 2), op.set('sa', { r: 0, c: 0, v: 'remote' })];
    const pending = [op.set('sa', { r: 0, c: 0, v: 'local' }), op.delRows('sa', 'Alpha', 3, 1)];
    const [p, r] = xformSheetOps(pending, remote);
    expect(SheetOtType.transform(remote, pending)).toEqual({ remote: r, pending: p });
  });

  it('the client and the server end in the same workbook, and the local (pending) change wins a shared cell', () => {
    const S = tp1Base();
    const remote = [op.set('sa', { r: 1, c: 1, v: 'remote', f: null }), op.insRows('sa', 'Alpha', 4, 1)];
    const pending = [op.set('sa', { r: 1, c: 1, v: 'local', f: null }), op.colW('sa', 2, 33)];
    // The server commits `remote` first and then the rebased `pending`.
    const t = SheetOtType.transform(remote, pending);
    const server = applySheetOps(applySheetOps(S, remote).snapshot, t.pending);
    // The client already applied `pending`, and now applies the transformed `remote`.
    const client = applySheetOps(applySheetOps(S, pending).snapshot, t.remote);
    expect(server.dropped + client.dropped).toBe(0);
    expect(canon(server.snapshot)).toBe(canon(client.snapshot));
    expect(server.snapshot.sheets[0]?.cells['1']?.['1']).toEqual({ v: 'local' });
  });

  it('a pending addSheet that collides with a remote rename is renamed, and the client follows', () => {
    const S = tp1Base();
    const remote = [op.rename('sb', 'gamma', 'Beta Sheet')];
    const pending = [op.add('n1', 'Gamma', 'c'), op.set('sa', { r: 0, c: 2, f: 'Gamma!A1' })];
    const t = SheetOtType.transform(remote, pending);
    const server = applySheetOps(applySheetOps(S, remote).snapshot, t.pending);
    const client = applySheetOps(applySheetOps(S, pending).snapshot, t.remote);
    expect(canon(server.snapshot)).toBe(canon(client.snapshot));
    expect(server.snapshot.sheets.map((s) => s.name)).toEqual(['Alpha', 'gamma', 'Gamma (2)']);
    expect(server.snapshot.sheets[0]?.cells['0']?.['2']?.f).toBe("'Gamma (2)'!A1");
  });

  it('with nothing pending, the remote ops come back as they are, and with nothing remote the pending ops do', () => {
    const ops = [op.set('sa', { r: 0, c: 0, v: 1 })];
    expect(SheetOtType.transform(ops, [])).toEqual({ remote: ops, pending: [] });
    expect(SheetOtType.transform([], ops)).toEqual({ remote: [], pending: ops });
    expect(SheetOtType.transform([], [])).toEqual({ remote: [], pending: [] });
  });

  it('does not change its inputs', () => {
    const remote = [op.insRows('sa', 'Alpha', 1, 2)];
    const pending = [op.delRows('sa', 'Alpha', 0, 3)];
    const before = JSON.stringify([remote, pending]);
    SheetOtType.transform(remote, pending);
    expect(JSON.stringify([remote, pending])).toBe(before);
  });
});
