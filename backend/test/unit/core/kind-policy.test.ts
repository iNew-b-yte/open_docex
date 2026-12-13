// The kind policies (LLD Part 2 §8.3, §15; §0.5 S-55): the sheet policy member by member, the
// superseded-values helpers, and the text policy staying as it was.
import { OpenDocexError } from '@open-docex/shared/errors';
import type { ChunkLimits, OtType } from '@open-docex/shared/ot';
import { SheetOtType, type SheetOp, type Workbook } from '@open-docex/shared/sheet';
import { describe, expect, it, vi } from 'vitest';
import { resolveWorkerConfig } from '../../../src/api/validate-options.js';
import {
  DEFAULT_BLANK_SHEET,
  genericRebaseApply,
  sheetKindPolicy,
  sheetSupersededOf,
  supersedingRebaseApply,
  textAssetRefs,
  textKindPolicy,
  type BlankSheet,
} from '../../../src/core/kind-policy.js';
import { cellAt, oneSheet, S1, S2, set, sheetOf, TEST_BLANK, workbookOf } from './sheet-harness.js';

const LIMITS: ChunkLimits = { textBlocks: 3, sheetRows: 2, maxBytes: 262_144 };

/** The code of the error `fn` throws. */
function codeOf(fn: () => unknown): string | undefined {
  try {
    fn();
  } catch (e) {
    return OpenDocexError.is(e) ? e.code : 'NOT_AN_ENGINE_ERROR';
  }
  return undefined;
}

describe('sheetKindPolicy: kind, ot and chunkLimits', () => {
  it('is the sheet kind over SheetOtType, with the limits it was given', () => {
    const p = sheetKindPolicy(LIMITS);
    expect(p.kind).toBe('sheet');
    expect(p.ot).toBe(SheetOtType);
    expect(p.chunkLimits).toBe(LIMITS);
  });

  it('chunks a workbook by sheetRows rows with those limits, and the chunks assemble back', () => {
    const rows: Record<number, Record<number, { v: number }>> = {};
    for (let r = 0; r < 5; r++) rows[r] = { 0: { v: r } };
    const wb = oneSheet(rows);
    const p = sheetKindPolicy(LIMITS);
    const chunks = p.ot.chunk(wb, p.chunkLimits);
    const rowChunks = chunks.filter((c) => (c.data as { part: string }).part === 'rows');
    expect(rowChunks.map((c) => (c.data as { rows: unknown[] }).rows.length)).toEqual([2, 2, 1]); // sheetRows: 2
    expect(p.ot.assemble(chunks)).toEqual(wb);
  });

  it('splits a row chunk when it would pass maxBytes', () => {
    const wb = oneSheet({ 0: { 0: { v: 'x'.repeat(40) } }, 1: { 0: { v: 'y'.repeat(40) } } });
    const p = sheetKindPolicy({ textBlocks: 1, sheetRows: 500, maxBytes: 100 });
    const rowChunks = p.ot.chunk(wb, p.chunkLimits).filter((c) => (c.data as { part: string }).part === 'rows');
    expect(rowChunks).toHaveLength(2);
  });
});

describe('sheetKindPolicy: assetRefs', () => {
  it('is empty for every op: sheets have no assets', () => {
    const p = sheetKindPolicy(LIMITS);
    const ops: SheetOp[] = [set(S1, { r: 0, c: 0, v: 1 }), { type: 'defineStyle', styleId: 'st', style: { fill: { color: '#ff0000' } } }];
    expect(p.assetRefs(ops)).toEqual([]);
    expect(p.assetRefs([])).toEqual([]);
  });
});

describe('sheetKindPolicy: emptySnapshot', () => {
  it('builds a valid workbook with one empty sheet from the blank it was given', () => {
    const wb = sheetKindPolicy(LIMITS, TEST_BLANK).emptySnapshot();
    expect(wb.sheets).toHaveLength(1);
    const s = wb.sheets[0];
    expect(s).toMatchObject({ name: TEST_BLANK.name, rowCount: TEST_BLANK.rowCount, colCount: TEST_BLANK.colCount, merges: [], frozen: { rows: 0, cols: 0 } });
    expect(Object.keys(s?.cells ?? {})).toEqual([]);
    expect(Object.keys(s?.colWidths ?? {})).toEqual([]);
    expect(Object.keys(s?.rowHeights ?? {})).toEqual([]);
    expect(Object.keys(wb.styles)).toEqual([]);
    expect(s?.id).toMatch(/^[A-Za-z0-9_-]{1,64}$/);
    expect(s?.order).toMatch(/^[0-9A-Za-z]{1,64}$/);
  });

  it('survives the model round trip (L4) and the snapshot serialization the codec gets', () => {
    const wb = sheetKindPolicy(LIMITS, TEST_BLANK).emptySnapshot();
    expect(SheetOtType.deserializeSnapshot(JSON.parse(JSON.stringify(SheetOtType.serializeSnapshot(wb))))).toEqual(wb);
  });

  it('gives each call a new sheet id', () => {
    const p = sheetKindPolicy(LIMITS, TEST_BLANK);
    expect(p.emptySnapshot().sheets[0]?.id).not.toBe(p.emptySnapshot().sheets[0]?.id);
  });

  it('with no blank given builds the built-in one: one sheet "Sheet1" of 1000 rows and 26 columns', () => {
    expect(DEFAULT_BLANK_SHEET).toEqual({ name: 'Sheet1', rowCount: 1000, colCount: 26 });
    const wb = sheetKindPolicy(LIMITS).emptySnapshot();
    expect(wb.sheets).toHaveLength(1);
    expect(wb.sheets[0]).toMatchObject({ name: 'Sheet1', rowCount: 1000, colCount: 26, merges: [] });
    expect(Object.keys(wb.sheets[0]?.cells ?? {})).toEqual([]);
  });

  it.each<[string, BlankSheet]>([
    ['an empty name', { name: '', rowCount: 1, colCount: 1 }],
    ['a name with a slash', { name: 'a/b', rowCount: 1, colCount: 1 }],
    ['a name over 31 characters', { name: 'x'.repeat(32), rowCount: 1, colCount: 1 }],
    ['zero rows', { name: 'S', rowCount: 0, colCount: 1 }],
    ['zero columns', { name: 'S', rowCount: 1, colCount: 0 }],
    ['more than 1 048 576 rows', { name: 'S', rowCount: 1_048_577, colCount: 1 }],
    ['more than 16 384 columns', { name: 'S', rowCount: 1, colCount: 16_385 }],
    ['a fractional row count', { name: 'S', rowCount: 1.5, colCount: 1 }],
  ])('throws CONFIG_INVALID for a blank with %s', (_what, blank) => {
    expect(codeOf(() => sheetKindPolicy(LIMITS, blank).emptySnapshot())).toBe('CONFIG_INVALID');
  });

  it('accepts the §9.3 extremes', () => {
    const wb = sheetKindPolicy(LIMITS, { name: 'x'.repeat(31), rowCount: 1_048_576, colCount: 16_384 }).emptySnapshot();
    expect(wb.sheets[0]).toMatchObject({ rowCount: 1_048_576, colCount: 16_384 });
    expect(sheetKindPolicy(LIMITS, { name: 'S', rowCount: 1, colCount: 1 }).emptySnapshot().sheets[0]).toMatchObject({ rowCount: 1, colCount: 1 });
  });
});

describe('sheetSupersededOf', () => {
  const wb = oneSheet({ 1: { 2: { v: 'old' } }, 3: { 0: { f: 'A1+1', v: 2 } } });

  it('reports each named cell as { sheetId, row, col, previous }, in patch order, null for an empty cell', () => {
    const out = sheetSupersededOf(wb, set(S1, { r: 3, c: 0, v: 9 }, { r: 1, c: 2, v: 'new' }, { r: 0, c: 0, v: 1 }));
    expect(out).toEqual([
      { sheetId: S1, row: 3, col: 0, previous: { f: 'A1+1', v: 2 } },
      { sheetId: S1, row: 1, col: 2, previous: { v: 'old' } },
      { sheetId: S1, row: 0, col: 0, previous: null },
    ]);
  });

  it('names a cell once even when two patches name it', () => {
    const out = sheetSupersededOf(wb, set(S1, { r: 1, c: 2, v: 'a' }, { r: 1, c: 2, v: 'b' }));
    expect(out).toEqual([{ sheetId: S1, row: 1, col: 2, previous: { v: 'old' } }]);
  });

  it('returns copies: changing a result does not touch the workbook', () => {
    const [first] = sheetSupersededOf(wb, set(S1, { r: 1, c: 2, v: 'x' }));
    (first?.previous as { v: string }).v = 'tampered';
    expect(cellAt(wb, S1, 1, 2)).toEqual({ v: 'old' });
  });

  it('does not change the workbook', () => {
    const before = JSON.stringify(wb);
    sheetSupersededOf(wb, set(S1, { r: 1, c: 2, v: 'x' }));
    expect(JSON.stringify(wb)).toBe(before);
  });

  it.each<[string, SheetOp]>([
    ['addSheet', { type: 'addSheet', sheet: { id: S2, name: 'Two', order: 'b', rowCount: 5, colCount: 5 } }],
    ['insertRows', { type: 'insertRows', sheetId: S1, sheetName: 'Data', at: 0, count: 1 }],
    ['deleteCols', { type: 'deleteCols', sheetId: S1, sheetName: 'Data', at: 0, count: 1 }],
    ['removeSheet', { type: 'removeSheet', sheetId: S1, name: 'Data' }],
    ['renameSheet', { type: 'renameSheet', sheetId: S1, name: 'New', prevName: 'Data' }],
    ['mergeCells', { type: 'mergeCells', sheetId: S1, range: { r0: 1, c0: 2, r1: 1, c1: 3 } }],
    ['setColWidth', { type: 'setColWidth', sheetId: S1, col: 2, width: 40 }],
    ['setFrozen', { type: 'setFrozen', sheetId: S1, rows: 1, cols: 0 }],
    ['defineStyle', { type: 'defineStyle', styleId: 'st', style: { numFmt: '0.00' } }],
  ])('a %s op supersedes nothing', (_name, op) => {
    expect(sheetSupersededOf(wb, op)).toEqual([]);
  });

  it.each<[string, SheetOp]>([
    ['an unknown sheet', set('nope', { r: 1, c: 2, v: 1 })],
    ['a row out of bounds', set(S1, { r: 20, c: 0, v: 1 })],
    ['a column out of bounds', set(S1, { r: 0, c: 10, v: 1 })],
    ['an unknown style', set(S1, { r: 1, c: 2, s: 'no-such-style' })],
  ])('a setCells that apply would drop (%s) supersedes nothing', (_name, op) => {
    expect(sheetSupersededOf(wb, op)).toEqual([]);
  });

  it('reads the sheet the op names when the workbook has several', () => {
    const two = workbookOf([sheetOf(S1, 'One', 'a', { 0: { 0: { v: 'one' } } }), sheetOf(S2, 'Two', 'b', { 0: { 0: { v: 'two' } } })]);
    expect(sheetSupersededOf(two, set(S2, { r: 0, c: 0, v: 'z' }))).toEqual([{ sheetId: S2, row: 0, col: 0, previous: { v: 'two' } }]);
  });
});

describe('supersedingRebaseApply with the sheet type', () => {
  const run = (model: Workbook, ops: SheetOp[], over: SheetOp[] = []) => supersedingRebaseApply(SheetOtType, sheetSupersededOf, model, ops, over);

  it('applies one op at a time: a later op of the batch reports the earlier op’s value', () => {
    const r = run(oneSheet({ 0: { 0: { v: 'start' } } }), [set(S1, { r: 0, c: 0, v: 'first' }), set(S1, { r: 0, c: 0, v: 'second' })]);
    expect(r.superseded).toEqual([
      { sheetId: S1, row: 0, col: 0, previous: { v: 'start' } },
      { sheetId: S1, row: 0, col: 0, previous: { v: 'first' } },
    ]);
    expect(cellAt(r.snapshot, S1, 0, 0)).toEqual({ v: 'second' });
    expect(r.applied).toHaveLength(2);
    expect(r.dropped).toBe(0);
  });

  it('reads an empty cell as null, and the earlier op of the batch as the value after that', () => {
    const r = run(oneSheet(), [set(S1, { r: 2, c: 2, v: 5 }), set(S1, { r: 2, c: 2, f: 'A1' })]);
    expect(r.superseded).toEqual([
      { sheetId: S1, row: 2, col: 2, previous: null },
      { sheetId: S1, row: 2, col: 2, previous: { v: 5 } },
    ]);
  });

  it('has an empty superseded list (not undefined) when the batch overwrote nothing', () => {
    const r = run(oneSheet(), [{ type: 'insertRows', sheetId: S1, sheetName: 'Data', at: 0, count: 1 }]);
    expect(r.superseded).toEqual([]);
    expect(r.applied).toHaveLength(1);
  });

  it('does not report an op that apply drops, and still applies the ops after it', () => {
    const r = run(oneSheet({ 0: { 0: { v: 'a' } } }), [set('nope', { r: 0, c: 0, v: 1 }), set(S1, { r: 0, c: 0, v: 'b' })]);
    expect(r.applied).toEqual([set(S1, { r: 0, c: 0, v: 'b' })]);
    expect(r.dropped).toBe(1);
    expect(r.superseded).toEqual([{ sheetId: S1, row: 0, col: 0, previous: { v: 'a' } }]);
  });

  it('an all-dropped batch returns the model unchanged and nothing superseded', () => {
    const model = oneSheet({ 0: { 0: { v: 'a' } } });
    const r = run(model, [set('nope', { r: 0, c: 0, v: 1 })]);
    expect(r).toMatchObject({ applied: [], dropped: 1, superseded: [] });
    expect(r.snapshot).toBe(model);
  });

  it('an empty batch applies nothing (L1)', () => {
    const model = oneSheet();
    const r = run(model, []);
    expect(r).toMatchObject({ applied: [], dropped: 0, superseded: [] });
    expect(r.snapshot).toBe(model);
  });

  it('gives the same snapshot and applied ops as applying the whole batch at once', () => {
    const model = oneSheet({ 0: { 0: { v: 1 } }, 4: { 1: { v: 2 } } });
    const ops: SheetOp[] = [
      set(S1, { r: 0, c: 0, v: 10 }, { r: 5, c: 5, v: 'n' }),
      { type: 'insertRows', sheetId: S1, sheetName: 'Data', at: 2, count: 2 },
      set('nope', { r: 0, c: 0, v: 0 }),
      set(S1, { r: 6, c: 1, v: 'moved?' }),
      { type: 'mergeCells', sheetId: S1, range: { r0: 0, c0: 3, r1: 1, c1: 4 } },
    ];
    const whole = SheetOtType.apply(model, ops);
    const r = run(model, ops);
    expect(r.snapshot).toEqual(whole.snapshot);
    expect(r.applied).toEqual(whole.applied);
    expect(r.dropped).toBe(whole.dropped);
  });

  it('rebases over `over` first: a row inserted by an earlier batch moves the patch, and its cell is read there', () => {
    const base = oneSheet({ 2: { 0: { v: 'was row 2' } } });
    const over: SheetOp[] = [{ type: 'insertRows', sheetId: S1, sheetName: 'Data', at: 0, count: 1 }];
    const head = SheetOtType.apply(base, over).snapshot; // the state the rebased op applies to
    const r = run(head, [set(S1, { r: 2, c: 0, v: 'edit' })], over);
    expect(r.applied).toEqual([set(S1, { r: 3, c: 0, v: 'edit' })]);
    expect(r.superseded).toEqual([{ sheetId: S1, row: 3, col: 0, previous: { v: 'was row 2' } }]);
    expect(cellAt(r.snapshot, S1, 3, 0)).toEqual({ v: 'edit' });
  });

  it('the same-cell rule (L-4): the later writer wins and the earlier writer’s value is superseded', () => {
    const base = oneSheet({ 0: { 0: { v: 'base' } } });
    const earlier: SheetOp[] = [set(S1, { r: 0, c: 0, v: 'earlier' })];
    const head = SheetOtType.apply(base, earlier).snapshot;
    const r = run(head, [set(S1, { r: 0, c: 0, v: 'later' })], earlier);
    expect(cellAt(r.snapshot, S1, 0, 0)).toEqual({ v: 'later' });
    expect(r.superseded).toEqual([{ sheetId: S1, row: 0, col: 0, previous: { v: 'earlier' } }]);
  });

  it('counts a split op once and never reports a negative dropped count', () => {
    const base = oneSheet();
    const over: SheetOp[] = [{ type: 'insertRows', sheetId: S1, sheetName: 'Data', at: 2, count: 1 }];
    const head = SheetOtType.apply(base, over).snapshot;
    // A delete of rows [1, 4) against an insert at 2 splits into two deletes (§9.5 DI).
    const r = run(head, [{ type: 'deleteRows', sheetId: S1, sheetName: 'Data', at: 1, count: 3 }], over);
    expect(r.applied).toHaveLength(2);
    expect(r.dropped).toBe(0);
  });

  it('counts an op that the rebase removes as dropped', () => {
    const base = workbookOf([sheetOf(S1, 'One', 'a'), sheetOf(S2, 'Two', 'b')]);
    const over: SheetOp[] = [{ type: 'removeSheet', sheetId: S2, name: 'Two' }];
    const head = SheetOtType.apply(base, over).snapshot;
    const r = run(head, [{ type: 'renameSheet', sheetId: S2, name: 'Zwei', prevName: 'Two' }], over);
    expect(r.applied).toEqual([]);
    expect(r.dropped).toBe(1);
    expect(r.superseded).toEqual([]);
  });

  it('does not mutate the model or the ops', () => {
    const model = oneSheet({ 0: { 0: { v: 1 } } });
    const ops = [set(S1, { r: 0, c: 0, v: 2 }), set(S1, { r: 0, c: 0, v: 3 })];
    const m = JSON.stringify(model);
    const o = JSON.stringify(ops);
    run(model, ops);
    expect(JSON.stringify(model)).toBe(m);
    expect(JSON.stringify(ops)).toBe(o);
  });
});

describe('supersedingRebaseApply with a stub type', () => {
  // The state is a number and an op is a number to add; a negative op is dropped.
  const rebaseFn = vi.fn((ops: number[], over: number[]) => ops.filter((o) => !over.includes(o)));
  const stub = {
    kind: 'sheet',
    apply: (s: number, ops: number[]) => (ops.every((o) => o >= 0) ? { snapshot: s + ops.reduce((a, b) => a + b, 0), applied: ops, dropped: 0 } : { snapshot: s, applied: [], dropped: ops.length }),
    rebase: rebaseFn,
  } as unknown as OtType<number, number, unknown>;
  const seen: number[] = [];
  const before = (s: number, op: number) => {
    seen.push(s);
    return [{ sheetId: 'x', row: s, col: op, previous: null }];
  };

  it('calls supersededOf before each op, on the state the earlier ops left', () => {
    seen.length = 0;
    const r = supersedingRebaseApply(stub, before, 100, [1, 10, -5, 2], []);
    expect(seen).toEqual([100, 101, 111, 111]); // the dropped -5 left the state at 111
    expect(r.snapshot).toBe(113);
    expect(r.applied).toEqual([1, 10, 2]);
    expect(r.dropped).toBe(1);
    expect(r.superseded.map((c) => [c.row, c.col])).toEqual([
      [100, 1],
      [101, 10],
      [111, 2],
    ]); // nothing for the dropped op
  });

  it('calls rebase only when `over` is not empty, and applies its result', () => {
    rebaseFn.mockClear();
    supersedingRebaseApply(stub, before, 0, [1, 2], []);
    expect(rebaseFn).not.toHaveBeenCalled();
    const r = supersedingRebaseApply(stub, before, 0, [1, 2, 3], [2]);
    expect(rebaseFn).toHaveBeenCalledWith([1, 2, 3], [2]);
    expect(r.applied).toEqual([1, 3]);
    expect(r.dropped).toBe(1); // 3 ops in, 2 after the rebase
  });

  it('lets a throw from supersededOf, rebase or apply through', () => {
    expect(() =>
      supersedingRebaseApply(
        stub,
        () => {
          throw new Error('boom');
        },
        0,
        [1],
        [],
      ),
    ).toThrow('boom');
  });
});

describe('textKindPolicy (unchanged)', () => {
  const page = resolveWorkerConfig({}).blankDocument.page;
  const policy = textKindPolicy({ textBlocks: 200, sheetRows: 500, maxBytes: 262_144 }, page);

  it('is the text kind, builds the blank page, and has no superseded values', () => {
    expect(policy.kind).toBe('text');
    expect(policy).not.toHaveProperty('supersededOf');
    const doc = policy.emptySnapshot();
    expect(doc.type.name).toBe('doc');
    expect(doc.attrs['size']).toEqual(page.size);
  });

  it('rebaseApply of the text policy returns no superseded key', () => {
    const doc = policy.emptySnapshot();
    const r = policy.rebaseApply(doc, [], []);
    expect(r).not.toHaveProperty('superseded');
    expect(r.applied).toEqual([]);
  });

  it('genericRebaseApply returns no superseded key either', () => {
    const r = genericRebaseApply(SheetOtType, oneSheet(), [set(S1, { r: 0, c: 0, v: 1 })], []);
    expect(r).not.toHaveProperty('superseded');
    expect(r.applied).toHaveLength(1);
  });

  it('textAssetRefs still finds image asset IDs in a slice', () => {
    const op = { stepType: 'replace', from: 1, to: 1, slice: { content: [{ type: 'image', attrs: { assetId: 'abc' } }] } };
    expect(textAssetRefs([op] as never)).toEqual(['abc']);
  });
});
