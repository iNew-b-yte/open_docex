/**
 * `capture.ts`: `GroupTracker`, `StyleBook`, `orderBetween` and `buildLocalOps`, one `describe` each
 * (LLD Part 3 §12.3; §0.5 S-54). The inputs are the S1 recorded sequences: the event streams
 * go through `GroupTracker`, and the recorded mutations run on a headless Univer behind the real
 * bridge, whose ops are checked row by row against the §12.3 table.
 */
import { readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { CommandType, type IExecutionOptions } from '@univerjs/core';
import type { SheetOp, Style } from '@open-docex/shared/sheet';
import { MAPPED_MUTATION_IDS, isNotLocalEdit, unitIdOf } from '../../../src/sheet/blocked.js';
import { GroupTracker, STALE_GROUP_MS, StyleBook, buildLocalOps, orderBetween, type CapturedMutation } from '../../../src/sheet/capture.js';
import { workbookReader } from '../../../src/sheet/univerPorts.js';
import { CLIENT_ID, COMMAND_TYPE, anyString, fixture, fixtureModel, harness, headless, plain, type Fixture, type FixtureEvent } from './helpers.js';

const S1 = `${CLIENT_ID}-1`;
const S2 = `${CLIENT_ID}-2`;
const FIXTURES = resolve(import.meta.dirname, '../../../../spikes/S1/results/fixtures');
const names = (set: string): string[] => readdirSync(resolve(FIXTURES, set)).map((n) => n.replace(/\.json$/, ''));

const hasOptions = (e: FixtureEvent): boolean => e.options !== undefined && Object.keys(e.options).length > 0;
const isSheetMutation = (e: FixtureEvent): boolean => e.type === 'MUTATION' && e.id.startsWith('sheet.mutation.');

/** What the bridge feeds `GroupTracker`, from a recorded event stream. */
function groupsOf(f: Fixture): CapturedMutation[][] {
  const groups: CapturedMutation[][] = [];
  const t = new GroupTracker((g) => groups.push(g), { defer: (fn) => fn() });
  for (const e of f.events) {
    if (e.type === 'COMMAND') {
      if (e.phase === 'before') t.commandStarted(e.id);
      else t.commandEnded(e.id);
    } else if (e.phase === 'after' && isSheetMutation(e) && MAPPED_MUTATION_IDS.has(e.id) && !hasOptions(e)) {
      t.mutation({ id: e.id, params: e.params ?? {} });
    }
  }
  return groups;
}

/** Runs a fixture's recorded mutations on a headless Univer behind the real bridge; returns the ops it sent. */
function replay(set: 'lld' | 'formula-ui', name: string): SheetOp[] {
  const f = fixture(set, name);
  const h = harness();
  for (const e of f.events) {
    if (e.phase === 'before' && isSheetMutation(e) && !hasOptions(e)) h.api.syncExecuteCommand(e.id, JSON.parse(JSON.stringify(e.params)) as object);
  }
  h.flush();
  const ops = plain(h.local.flat());
  h.dispose();
  return ops;
}

describe('GroupTracker (§12.3 grouping, S1 F3)', () => {
  it('on every recorded action: the mutations of each top-level command form exactly one group, in order (S1: 79 of 79)', () => {
    let mutations = 0;
    for (const set of ['lld', 'formula-ui']) {
      for (const name of names(set)) {
        const f = fixture(set as 'lld', name);
        const expected = f.events.filter((e) => e.phase === 'after' && isSheetMutation(e) && MAPPED_MUTATION_IDS.has(e.id) && !hasOptions(e)).map((e) => e.id);
        const groups = groupsOf(f);
        expect(groups.flat().map((m) => m.id), `${set}/${name}`).toEqual(expected);
        // One group per top-level command that has mutations: a command with no COMMAND below it on the stack
        // (row-count-set and col-count-set record two; clear-content-delete-key has a click that moves the selection first).
        let expectedGroups = 0;
        let has = false;
        for (const e of f.events) {
          if (e.phase === 'before' && e.type === 'COMMAND' && e.stack.filter((x) => x.startsWith('C:')).length === 1) {
            if (has) expectedGroups++;
            has = false;
          } else if (e.phase === 'after' && isSheetMutation(e) && MAPPED_MUTATION_IDS.has(e.id) && !hasOptions(e)) has = true;
        }
        if (has) expectedGroups++;
        expect(groups.length, `${set}/${name}`).toBe(expectedGroups);
        mutations += expected.length;
      }
    }
    expect(mutations).toBeGreaterThan(40);
  });

  it('a typed edit sits under three operations and still has its command (S1 F3: the depth-0 rule found no group for 4 typed edits)', () => {
    const f = fixture('formula-ui', 'type-value');
    const stacks = f.events.filter((e) => e.phase === 'before' && isSheetMutation(e)).map((e) => e.stack);
    expect(stacks[0]?.some((s) => s.startsWith('O:'))).toBe(true);
    expect(groupsOf(f).map((g) => g.map((m) => m.id))).toEqual([['sheet.mutation.set-range-values']]);
  });

  it('does not close the group when an inner command ends before the outer one', () => {
    const groups: CapturedMutation[][] = [];
    const t = new GroupTracker((g) => groups.push(g));
    t.commandStarted('outer');
    t.commandStarted('inner');
    t.mutation({ id: 'sheet.mutation.insert-row', params: {} });
    t.commandEnded('inner');
    expect(groups).toEqual([]);
    t.mutation({ id: 'sheet.mutation.set-range-values', params: {} });
    t.commandEnded('outer');
    expect(groups.map((g) => g.map((m) => m.id))).toEqual([['sheet.mutation.insert-row', 'sheet.mutation.set-range-values']]);
  });

  it('closes the group when the outer command ends first and the inner one last (events are not strictly nested)', () => {
    const groups: CapturedMutation[][] = [];
    const t = new GroupTracker((g) => groups.push(g));
    t.commandStarted('outer');
    t.commandStarted('inner');
    t.mutation({ id: 'a', params: {} });
    t.commandEnded('outer');
    expect(groups).toEqual([]);
    t.commandEnded('inner');
    expect(groups.map((g) => g.map((m) => m.id))).toEqual([['a']]);
  });

  it('a mutation with no command on the stack is its own group, closed by the deferred function; several in one tick share it', () => {
    const groups: CapturedMutation[][] = [];
    const queue: Array<() => void> = [];
    const t = new GroupTracker((g) => groups.push(g), { defer: (fn) => queue.push(fn) });
    t.mutation({ id: 'a', params: {} });
    t.mutation({ id: 'b', params: {} });
    expect(groups).toEqual([]);
    expect(queue).toHaveLength(1);
    queue.shift()?.();
    expect(groups.map((g) => g.map((m) => m.id))).toEqual([['a', 'b']]);
    t.mutation({ id: 'c', params: {} });
    queue.shift()?.();
    expect(groups.map((g) => g.map((m) => m.id))).toEqual([['a', 'b'], ['c']]);
  });

  it('uses queueMicrotask when no defer is given', async () => {
    const groups: CapturedMutation[][] = [];
    const t = new GroupTracker((g) => groups.push(g));
    t.mutation({ id: 'a', params: {} });
    expect(groups).toEqual([]);
    await Promise.resolve();
    expect(groups).toHaveLength(1);
  });

  it('ignores the end of a command it did not see start, and a command with no mutations gives no group', () => {
    const groups: CapturedMutation[][] = [];
    const t = new GroupTracker((g) => groups.push(g));
    t.commandEnded('unknown');
    t.commandStarted('c');
    t.commandEnded('c');
    expect(groups).toEqual([]);
  });

  it('a command that never ends does not hold edits back for ever: a later command after STALE_GROUP_MS closes the old group and starts again', () => {
    const groups: CapturedMutation[][] = [];
    let now = 1000;
    const t = new GroupTracker((g) => groups.push(g), { now: () => now });
    t.commandStarted('stuck');
    t.mutation({ id: 'old', params: {} });
    now += STALE_GROUP_MS + 1;
    t.commandStarted('next');
    expect(groups.map((g) => g.map((m) => m.id))).toEqual([['old']]);
    t.mutation({ id: 'new', params: {} });
    t.commandEnded('next');
    expect(groups.map((g) => g.map((m) => m.id))).toEqual([['old'], ['new']]);
  });

  it('a second command shortly after a stuck one still joins its group', () => {
    const groups: CapturedMutation[][] = [];
    let now = 0;
    const t = new GroupTracker((g) => groups.push(g), { now: () => now });
    t.commandStarted('a');
    now += 1000;
    t.commandStarted('b');
    t.mutation({ id: 'm', params: {} });
    t.commandEnded('b');
    expect(groups).toEqual([]);
    t.commandEnded('a');
    expect(groups).toHaveLength(1);
  });

  it('reset drops the open group, the stray ones and the stack', () => {
    const groups: CapturedMutation[][] = [];
    const queue: Array<() => void> = [];
    const t = new GroupTracker((g) => groups.push(g), { defer: (fn) => queue.push(fn) });
    t.commandStarted('a');
    t.mutation({ id: 'x', params: {} });
    t.reset();
    t.commandEnded('a');
    t.mutation({ id: 'y', params: {} });
    t.reset();
    queue.shift()?.();
    expect(groups).toEqual([]);
  });
});

describe('StyleBook (§12.2 styleIndex)', () => {
  const bold: Style = { font: { bold: true } };

  it('gives new ids as `${clientId}-${n}`: unique per client, and valid under Part 1 §9.3 (the LLD text has a dot, which that rule does not allow)', () => {
    const book = new StyleBook(CLIENT_ID);
    const a = book.fresh({});
    const b = book.fresh({});
    expect(a).toBe(`${CLIENT_ID}-1`);
    expect(b).toBe(`${CLIENT_ID}-2`);
    expect(/^[A-Za-z0-9_-]{1,64}$/.test(a)).toBe(true);
  });
  it('skips an id the model already has', () => {
    const book = new StyleBook(CLIENT_ID);
    expect(book.fresh({ [`${CLIENT_ID}-1`]: bold })).toBe(`${CLIENT_ID}-2`);
  });
  it('rebuild indexes the model styles: a style equal to an existing one finds its id', () => {
    const book = new StyleBook(CLIENT_ID);
    book.rebuild(fixtureModel().styles);
    expect(book.lookup({ font: { bold: true }, fill: { color: '#ffff00' } })).toBe('st1');
    expect(book.lookup({ font: { italic: true } })).toBeUndefined();
  });
  it('rebuild forgets the earlier index, and the first of two equal styles wins', () => {
    const book = new StyleBook(CLIENT_ID);
    book.rebuild({ a: bold, b: bold });
    expect(book.lookup(bold)).toBe('a');
    book.rebuild({ c: { font: { italic: true } } });
    expect(book.lookup(bold)).toBeUndefined();
  });
  it('note records a style the model now has (a defineStyle, local or remote), without replacing an earlier id', () => {
    const book = new StyleBook(CLIENT_ID);
    book.note('x', bold);
    book.note('y', bold);
    expect(book.lookup(bold)).toBe('x');
  });
});

describe('orderBetween', () => {
  it('gives a key between the neighbours at an index, at the ends too', () => {
    const keys = ['a', 'b', 'c'];
    const mid = orderBetween(keys, 1);
    expect(mid !== undefined && mid > 'a' && mid < 'b').toBe(true);
    const end = orderBetween(keys, 3);
    expect(end !== undefined && end > 'c').toBe(true);
    const start = orderBetween(keys, 0);
    expect(start !== undefined && start < 'a').toBe(true);
    expect(orderBetween([], 0)).toBeDefined();
  });
  it('clamps an index outside the list, and gives undefined when the neighbours are not in order', () => {
    expect(orderBetween(['a', 'b'], 99)).toBeDefined();
    expect(orderBetween(['b', 'a'], 1)).toBeUndefined();
    expect(orderBetween(['a', 'a'], 1)).toBeUndefined();
  });
});

describe('buildLocalOps: every §12.3 row, on the S1 recorded mutations', () => {
  const cells = (...c: Array<{ r: number; c: number } & Record<string, unknown>>): SheetOp => ({ type: 'setCells', sheetId: 'sh1', cells: c });
  const define = (id: string, style: Style): SheetOp => ({ type: 'defineStyle', styleId: id, style });

  describe('set-range-values: read after apply, only the fields that changed (§0.2 L-4)', () => {
    it('bold on A1:A2 defines the style once and sets only `s`: the value and formula of A2 are not part of the patch', () => {
      expect(replay('lld', 'style-bold-toolbar')).toEqual([define(S1, { font: { bold: true } }), cells({ r: 0, c: 0, s: S1 }, { r: 1, c: 0, s: S1 })]);
    });
    it.each([
      ['style-fill-color', { fill: { color: '#ff0000' } }, [{ r: 0, c: 0 }, { r: 0, c: 1 }]],
      ['style-font-family', { font: { family: 'Times New Roman' } }, [{ r: 0, c: 0 }]],
      ['style-font-size', { font: { size: 18 } }, [{ r: 0, c: 0 }]],
      ['style-text-color', { font: { color: '#0000ff' } }, [{ r: 0, c: 0 }]],
      ['style-wrap', { align: { wrap: true } }, [{ r: 0, c: 3 }]],
      ['style-align-horizontal', { align: { h: 'center' } }, [{ r: 0, c: 0 }]],
      ['style-italic-underline-strike', { font: { italic: true, underline: true, strike: true } }, [{ r: 0, c: 0 }]],
    ] as const)('%s', (name, style, at) => {
      expect(replay('lld', name)).toEqual([define(S1, style as Style), cells(...at.map((p) => ({ ...p, s: S1 })))]);
    });
    it('borders on a range that includes the styled cell B2 define two styles: the border alone, and the border with B2’s bold and fill', () => {
      const border = { top: { style: 'thin', color: '#000000' }, right: { style: 'thin', color: '#000000' }, bottom: { style: 'thin', color: '#000000' }, left: { style: 'thin', color: '#000000' } };
      expect(replay('lld', 'style-border-all')).toEqual([
        define(S1, { border } as Style),
        define(S2, { font: { bold: true }, fill: { color: '#ffff00' }, border } as Style),
        cells({ r: 0, c: 0, s: S1 }, { r: 0, c: 1, s: S1 }, { r: 1, c: 0, s: S1 }, { r: 1, c: 1, s: S2 }),
      ]);
    });
    it('clear format sets `s` to null on B2', () => {
      expect(replay('lld', 'style-clear-format')).toEqual([cells({ r: 1, c: 1, s: null })]);
    });
    it('typing a number gives `v` and `f: null`; the editor’s default text colour is no style (S1)', () => {
      expect(replay('formula-ui', 'type-number')).toEqual([cells({ r: 2, c: 1, v: 42, f: null })]);
      expect(replay('formula-ui', 'type-value')).toEqual([cells({ r: 2, c: 1, v: 'abc', f: null })]);
    });
    it('typing a formula keeps `f` without the = and leaves `v` unset (PO-30)', () => {
      expect(replay('formula-ui', 'type-formula')).toEqual([cells({ r: 2, c: 1, v: null, f: 'A1+B1' })]);
    });
    it('overwriting a formula cell with a value clears `f`', () => {
      expect(replay('formula-ui', 'overwrite-formula-cell-with-value')).toEqual([cells({ r: 0, c: 2, v: 7, f: null })]);
    });
    it('clearing content gives null value and formula', () => {
      expect(replay('formula-ui', 'clear-content-delete-key')).toEqual([cells({ r: 0, c: 3, v: null, f: null })]);
    });
    it('an empty set-range-values (unmerge, append row) gives no op', () => {
      expect(replay('lld', 'unmerge')).toEqual([{ type: 'unmergeCells', sheetId: 'sh1', ranges: [{ r0: 0, c0: 4, r1: 1, c1: 5 }] }]);
    });
  });

  describe('structural mutations', () => {
    const rows = (type: 'insertRows' | 'deleteRows', at: number, count = 1): SheetOp => ({ type, sheetId: 'sh1', sheetName: 'Sheet1', at, count });
    const cols = (type: 'insertCols' | 'deleteCols', at: number, count = 1): SheetOp => ({ type, sheetId: 'sh1', sheetName: 'Sheet1', at, count });
    it('insert-row → insertRows, then setCells for the cells of the new rows (inherited styles, reusing the id of an equal style)', () => {
      expect(replay('lld', 'row-insert-above')).toEqual([rows('insertRows', 2), cells({ r: 2, c: 1, s: 'st1' })]);
      expect(replay('lld', 'row-insert-below')).toEqual([rows('insertRows', 3)]);
    });
    it('remove-rows → deleteRows', () => {
      expect(replay('lld', 'row-delete')).toEqual([rows('deleteRows', 4, 2)]);
    });
    it('insert-col and remove-col → insertCols and deleteCols (+ setCells for new columns)', () => {
      expect(replay('lld', 'col-insert-left')).toEqual([cols('insertCols', 1)]);
      expect(replay('lld', 'col-insert-right')).toEqual([cols('insertCols', 2), cells({ r: 1, c: 2, s: 'st1' })]);
      expect(replay('lld', 'col-delete')).toEqual([cols('deleteCols', 1, 2)]);
    });
    it('with sheets-formula registered, the set-range-values that rewrite shifted formulas are not sent (S1): only the inserted row’s style is', () => {
      expect(replay('formula-ui', 'row-insert-above')).toEqual([rows('insertRows', 2), cells({ r: 2, c: 1, s: 'st1' })]);
      expect(replay('formula-ui', 'row-delete')).toEqual([rows('deleteRows', 4, 2)]);
      expect(replay('formula-ui', 'col-delete')).toEqual([cols('deleteCols', 1, 2)]);
      expect(replay('formula-ui', 'col-insert-left')).toEqual([cols('insertCols', 1)]);
    });
    it('the derived rewrite on ANOTHER sheet is not sent, even when its cell lies inside the rows inserted on this one (found in the browser: A1 of Sheet2 has the same index as the new row 0)', () => {
      const h = harness();
      h.api.syncExecuteCommand('sheet.mutation.insert-row', { unitId: 'wb-s1', subUnitId: 'sh1', range: { startRow: 0, endRow: 0, startColumn: 0, endColumn: 11 } });
      h.api.syncExecuteCommand('sheet.mutation.set-range-values', { unitId: 'wb-s1', subUnitId: 'sh2', cellValue: { 0: { 0: { f: '=Sheet1!C2', si: null, v: null } } } });
      h.flush();
      expect(plain(h.local.flat())).toEqual([rows('insertRows', 0)]);
      h.dispose();
    });
    it('a group with a structural mutation skips merge mutations: the server derives merges from the structural op', () => {
      const h = harness();
      const ws = h.reader.getSheet('sh1');
      expect(ws).not.toBeNull();
      const ops = buildLocalOps(
        [
          { id: 'sheet.mutation.insert-row', params: { unitId: 'wb-s1', subUnitId: 'sh1', range: { startRow: 0, endRow: 0, startColumn: 0, endColumn: 11 } } },
          { id: 'sheet.mutation.add-worksheet-merge', params: { unitId: 'wb-s1', subUnitId: 'sh1', ranges: [{ startRow: 5, endRow: 6, startColumn: 4, endColumn: 5 }] } },
          { id: 'sheet.mutation.remove-worksheet-merge', params: { unitId: 'wb-s1', subUnitId: 'sh1', ranges: [{ startRow: 0, endRow: 1, startColumn: 4, endColumn: 5 }] } },
        ],
        { shadow: h.shadow(), univer: h.reader, styles: new StyleBook(CLIENT_ID) },
      );
      expect(ops.structural).toBe(true);
      expect(ops.ops).toEqual([rows('insertRows', 0)]);
      h.dispose();
    });
  });

  describe('merges, sizes and the frozen pane', () => {
    it('add-worksheet-merge → mergeCells, and the setCells of the cells the merge cleared', () => {
      expect(replay('lld', 'merge-all')).toEqual([{ type: 'mergeCells', sheetId: 'sh1', range: { r0: 8, c0: 0, r1: 9, c1: 1 } }]);
      expect(replay('lld', 'merge-all-nonempty-confirm')).toEqual([cells({ r: 4, c: 1, v: null, f: null }, { r: 5, c: 0, v: null, f: null }), { type: 'mergeCells', sheetId: 'sh1', range: { r0: 4, c0: 0, r1: 5, c1: 1 } }]);
    });
    it('set-worksheet-col-width and -row-height → setColWidth and setRowHeight in pt (px × 3/4, §12.2)', () => {
      expect(replay('lld', 'col-width-drag')).toEqual([{ type: 'setColWidth', sheetId: 'sh1', col: 0, width: 96 }]);
      expect(replay('lld', 'row-height-drag')).toEqual([{ type: 'setRowHeight', sheetId: 'sh1', row: 0, height: 31.5 }]);
      expect(replay('lld', 'col-width-command')).toEqual([expect.objectContaining({ type: 'setColWidth', sheetId: 'sh1' })]);
      expect(replay('lld', 'row-height-command')).toEqual([expect.objectContaining({ type: 'setRowHeight', sheetId: 'sh1' })]);
    });
    it('set-worksheet-row-is-auto-height is not mapped (local only)', () => {
      expect(replay('lld', 'row-height-drag').some((op) => op.type !== 'setRowHeight')).toBe(false);
    });
    it('set-frozen → setFrozen{ rows: ySplit, cols: xSplit } for a top-left freeze', () => {
      expect(replay('lld', 'freeze-first-row')).toEqual([{ type: 'setFrozen', sheetId: 'sh1', rows: 1, cols: 0 }]);
      expect(replay('lld', 'freeze-first-column')).toEqual([{ type: 'setFrozen', sheetId: 'sh1', rows: 0, cols: 1 }]);
      expect(replay('lld', 'freeze-to-selection')).toEqual([{ type: 'setFrozen', sheetId: 'sh1', rows: 3, cols: 2 }]);
      expect(replay('lld', 'freeze-cancel')).toEqual([{ type: 'setFrozen', sheetId: 'sh1', rows: 0, cols: 0 }]);
    });
    it('a freeze that is not top-left sends nothing, even if it reached the capture (the backstop cancels it first)', () => {
      const h = headless(fixtureModel());
      const out = buildLocalOps([{ id: 'sheet.mutation.set-frozen', params: { unitId: 'wb-s1', subUnitId: 'sh1', startRow: 19, startColumn: -1, xSplit: 0, ySplit: 9 } }], {
        shadow: fixtureModel(),
        univer: workbookReader(h.workbook),
        styles: new StyleBook(CLIENT_ID),
      });
      expect(out.ops).toEqual([]);
      h.dispose();
    });
  });

  describe('sheets', () => {
    it('insert-sheet → addSheet with a fractional order key for its index', () => {
      expect(replay('lld', 'sheet-add-ui')).toEqual([{ type: 'addSheet', sheet: { id: '4ZjtSpzQvq7OWTAvWNjjh', name: 'Sheet4', order: anyString(), rowCount: 1000, colCount: 20 } }]);
      const ops = replay('lld', 'sheet-add-ui');
      const order = ops[0]?.type === 'addSheet' ? ops[0].sheet.order : '';
      expect(order > 'c').toBe(true);
    });
    it('a copied sheet becomes addSheet between its neighbours, plus setCells for its content', () => {
      const ops = replay('lld', 'sheet-copy');
      expect(ops[0]).toMatchObject({ type: 'addSheet', sheet: { name: 'Sheet1 (Copy)', rowCount: 30, colCount: 12 } });
      const order = ops[0]?.type === 'addSheet' ? ops[0].sheet.order : '';
      expect(order > 'a' && order < 'b').toBe(true);
      const copy = ops[1];
      expect(copy?.type).toBe('setCells');
      expect(copy?.type === 'setCells' ? copy.cells : []).toContainEqual({ r: 2, c: 0, v: null, f: '1+1' });
      expect(copy?.type === 'setCells' ? copy.cells : []).toContainEqual({ r: 1, c: 1, v: 'styled', f: null, s: 'st1' });
    });
    it('remove-sheet → removeSheet, set-worksheet-name → renameSheet, set-worksheet-order → moveSheet with an order key', () => {
      expect(replay('lld', 'sheet-remove')).toEqual([{ type: 'removeSheet', sheetId: 'sh3', name: 'Sheet3' }]);
      expect(replay('lld', 'sheet-rename')).toEqual([{ type: 'renameSheet', sheetId: 'sh2', name: 'Data', prevName: 'Sheet2' }]);
      const move = replay('lld', 'sheet-move');
      expect(move).toEqual([{ type: 'moveSheet', sheetId: 'sh3', order: anyString() }]);
      const order = move[0]?.type === 'moveSheet' ? move[0].order : '';
      expect(order < 'a').toBe(true);
    });
  });

  describe('move-range, row and column counts, number formats', () => {
    it('move-range → setCells for the cells it cleared and the cells it filled, read after apply', () => {
      const ops = replay('lld', 'range-move-command');
      expect(ops).toEqual([
        cells({ r: 4, c: 0, v: null, f: null }, { r: 4, c: 1, v: null, f: null }, { r: 5, c: 0, v: null, f: null }),
        cells({ r: 11, c: 0, v: 'row5', f: null }, { r: 11, c: 1, v: 5, f: 'A5' }, { r: 12, c: 0, v: 'row6', f: null }),
      ]);
    });
    it('an increase of the row or column count becomes insertRows or insertCols at the old end', () => {
      expect(replay('lld', 'row-count-set')).toEqual([{ type: 'insertRows', sheetId: 'sh1', sheetName: 'Sheet1', at: 30, count: 10 }]);
      expect(replay('lld', 'col-count-set')).toEqual([{ type: 'insertCols', sheetId: 'sh1', sheetName: 'Sheet1', at: 12, count: 3 }]);
    });
    it('a decrease sends nothing: the bridge cancels it, because Univer keeps the cells below the new count (settled here, C8)', () => {
      const h = harness();
      const ok = h.api.syncExecuteCommand('sheet.mutation.set-worksheet-row-count', { unitId: 'wb-s1', subUnitId: 'sh1', rowCount: 10 });
      h.flush();
      expect(ok).toBe(false);
      expect(h.workbook.getSheetBySheetId('sh1')?.getRowCount()).toBe(30);
      expect(h.local).toEqual([]);
      h.dispose();
    });
    it('"add rows at the end" runs insert-row at the end and becomes insertRows (S1)', () => {
      expect(replay('lld', 'row-count-append')).toEqual([{ type: 'insertRows', sheetId: 'sh1', sheetName: 'Sheet1', at: 30, count: 1 }]);
    });
    it('set.numfmt and remove.numfmt → setCells with the changed style, for the populated cells of the ranges', () => {
      const h = harness();
      h.api.syncExecuteCommand('sheet.mutation.set.numfmt', {
        unitId: 'wb-s1',
        subUnitId: 'sh1',
        values: { n1: { ranges: [{ startRow: 0, endRow: 0, startColumn: 0, endColumn: 1 }] } },
        refMap: { n1: { pattern: '0.00' } },
      });
      h.flush();
      const set = plain(h.local.flat());
      expect(set[0]).toEqual({ type: 'defineStyle', styleId: S1, style: { numFmt: '0.00' } });
      expect(set[1]).toEqual(cells({ r: 0, c: 0, s: S1 }, { r: 0, c: 1, s: S1 }));
      h.api.syncExecuteCommand('sheet.mutation.remove.numfmt', { unitId: 'wb-s1', subUnitId: 'sh1', ranges: [{ startRow: 0, endRow: 0, startColumn: 0, endColumn: 1 }] });
      h.flush();
      expect(plain(h.local.flat().slice(2))).toEqual([cells({ r: 0, c: 0, s: null }, { r: 0, c: 1, s: null })]);
      h.dispose();
    });
  });

  describe('what is read', () => {
    it('rich text is flattened to its plain text (L-17, OQ-10)', () => {
      const h = harness();
      h.api.syncExecuteCommand('sheet.mutation.set-range-values', {
        unitId: 'wb-s1',
        subUnitId: 'sh1',
        cellValue: { 7: { 0: { p: { id: 'x', documentStyle: {}, body: { dataStream: 'abc\r\n', textRuns: [{ st: 0, ed: 1, ts: { bl: 1 } }] } }, v: null } } },
      });
      h.flush();
      expect(plain(h.local.flat())).toEqual([cells({ r: 7, c: 0, v: 'abc', f: null })]);
      h.dispose();
    });
    it('a string equal to the error the model holds stays that error: a style change on an error cell does not turn it into text', () => {
      const model = fixtureModel();
      const sheet = model.sheets[0];
      if (sheet === undefined) throw new Error('fixture');
      (sheet.cells['9'] ??= {})['0'] = { v: { e: '#REF!' } };
      const h = harness(model);
      h.api.syncExecuteCommand('sheet.mutation.set-range-values', { unitId: 'wb-s1', subUnitId: 'sh1', cellValue: { 9: { 0: { s: { bl: 1 } } } } });
      h.flush();
      const ops = plain(h.local.flat());
      expect(ops[1]).toEqual(cells({ r: 9, c: 0, s: S1 }));
      h.dispose();
    });
    it('a patch that changes nothing is dropped', () => {
      const h = harness();
      h.api.syncExecuteCommand('sheet.mutation.set-range-values', { unitId: 'wb-s1', subUnitId: 'sh1', cellValue: { 0: { 0: { v: 1 } } } });
      h.flush();
      expect(h.local).toEqual([]);
      h.dispose();
    });
    it('ignores mutations that are not captured: other units, fromCollab, onlyLocal, doc mutations and unmapped ids', () => {
      const captured = (e: { id: string; type: CommandType; params: object; options?: IExecutionOptions }): boolean =>
        e.type === CommandType.MUTATION && MAPPED_MUTATION_IDS.has(e.id) && unitIdOf(e.params) === 'wb-s1' && !isNotLocalEdit(e.options);
      const base = { id: 'sheet.mutation.set-range-values', type: CommandType.MUTATION, params: { unitId: 'wb-s1' } };
      expect(captured(base)).toBe(true);
      expect(captured({ ...base, options: { fromCollab: true } })).toBe(false);
      expect(captured({ ...base, options: { onlyLocal: true } })).toBe(false);
      expect(captured({ ...base, params: { unitId: 'other' } })).toBe(false);
      expect(captured({ ...base, id: 'doc.mutation.rich-text-editing' })).toBe(false);
      expect(captured({ ...base, id: 'sheet.mutation.set-worksheet-row-auto-height' })).toBe(false);
      expect(COMMAND_TYPE.MUTATION).toBe(CommandType.MUTATION);
    });
  });
});
