/**
 * LLD Part 3 §8 tests: convergence against the fake server. The transform itself
 * (`xformSheetOps`: TP1 and multi-op batches) is tested in shared (Part 1 §9.9, §0.5 S-55) and
 * is not repeated here; these tests check that the client wires it correctly.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { newClientId } from '@open-docex/shared/ids';
import type { SheetOp, Workbook } from '@open-docex/shared/sheet';
import {
  FakeSheetServer,
  S1,
  S2,
  SheetTestClient,
  cellAt,
  colWidth,
  delCols,
  delRows,
  expectSame,
  insCols,
  insRows,
  set,
  setCells,
  settle,
  tick,
} from './sheet-fake-server.js';

const OTHER = newClientId();
const clients: SheetTestClient[] = [];
afterEach(() => {
  for (const c of clients.splice(0)) c.destroy();
});

function client(server: FakeSheetServer, opts: ConstructorParameters<typeof SheetTestClient>[1] = {}): SheetTestClient {
  const c = new SheetTestClient(server, opts);
  clients.push(c);
  return c;
}

/** Every client shows the server's workbook, has nothing pending and asked for no reload. */
function expectConverged(server: FakeSheetServer, ...cs: SheetTestClient[]): void {
  for (const c of cs) {
    expectSame(c.shadow, server.wb);
    expectSame(c.univer, server.wb);
    expect(c.pending).toBe(0);
    expect(c.client.resumeInfo()?.rev).toBe(server.rev);
    expect(c.reloads).toEqual([]);
  }
}

describe('SheetSyncClient: same-cell concurrency (§8, §6)', () => {
  it.each(['A', 'B'])('setCells on one cell, the server takes %s first: the later one in FIFO order wins on both clients', async (first) => {
    const server = new FakeSheetServer();
    const a = client(server);
    const b = client(server);
    server.holdInbox = true;
    await a.edit(set(2, 2, { v: 'from A' }));
    await b.edit(set(2, 2, { v: 'from B' }));
    expect(server.inbox).toHaveLength(2);
    if (first === 'B') server.inbox.reverse();
    server.holdInbox = false;
    server.processInbox();
    await settle(a, b);

    const winner = first === 'A' ? 'from B' : 'from A';
    expectConverged(server, a, b);
    for (const wb of [server.wb, a.shadow, b.shadow, a.univer, b.univer]) {
      expect(cellAt(wb, S1, 2, 2)).toEqual({ v: winner });
    }
  });

  it('the value and the style of a cell are separate fields: one edit does not undo the other (L-4)', async () => {
    const server = new FakeSheetServer();
    const a = client(server);
    const b = client(server);
    server.holdInbox = true;
    await a.edit({ type: 'defineStyle', styleId: 'st-a', style: { font: { bold: true } } }, set(2, 2, { s: 'st-a' }));
    await b.edit(set(2, 2, { v: 'text' }));
    server.holdInbox = false;
    server.processInbox();
    await settle(a, b);
    expectConverged(server, a, b);
    expect(cellAt(server.wb, S1, 2, 2)).toEqual({ v: 'text', s: 'st-a' });
  });

  it('keeps the later local write when a remote writes the same cell while ours is in flight', async () => {
    const server = new FakeSheetServer();
    const a = client(server);
    server.holdInbox = true;
    await a.edit(set(2, 2, { v: 'ours' }));
    server.commitFrom(OTHER, [set(2, 2, { v: 'theirs' })]);
    await a.deliver();
    // Ours is later in FIFO order, so it wins: the remote has no visible effect here.
    expect(cellAt(a.shadow, S1, 2, 2)).toEqual({ v: 'ours' });
    expect(a.bridge.remote).toEqual([]); // R2 is empty, so Univer is not touched
    server.holdInbox = false;
    server.processInbox();
    await settle(a);
    expectConverged(server, a);
    expect(cellAt(server.wb, S1, 2, 2)).toEqual({ v: 'ours' });
  });
});

describe('SheetSyncClient: structural ops against cell edits (§8)', () => {
  it.each(['A', 'B'])('insertRows against setCells below the insertion point, the server takes %s first: the shifted cell lands on the right row', async (first) => {
    const server = new FakeSheetServer();
    const a = client(server);
    const b = client(server);
    server.holdInbox = true;
    await a.edit(insRows(1, 2));
    await b.edit(set(3, 0, { v: 'B' }));
    if (first === 'B') server.inbox.reverse();
    server.holdInbox = false;
    server.processInbox();
    await settle(a, b);

    expectConverged(server, a, b);
    for (const wb of [server.wb, a.shadow, b.shadow]) {
      expect(cellAt(wb, S1, 5, 0)).toEqual({ v: 'B' });
      expect(cellAt(wb, S1, 3, 0)).toBeUndefined();
      expect(cellAt(wb, S1, 6, 0)).toEqual({ v: 5 }); // the old A5 moved down too
    }
    expect(server.wb.sheets[0]?.rowCount).toBe(22);
  });

  it('deleteRows against setCells in the deleted rows: the cell is gone on both clients', async () => {
    const server = new FakeSheetServer();
    const a = client(server);
    const b = client(server);
    server.holdInbox = true;
    await a.edit(delRows(2, 3));
    await b.edit(set(3, 0, { v: 'doomed' }), set(8, 0, { v: 'kept' }));
    server.holdInbox = false;
    server.processInbox();
    await settle(a, b);
    expectConverged(server, a, b);
    expect(cellAt(server.wb, S1, 3, 0)).toBeUndefined();
    expect(cellAt(server.wb, S1, 5, 0)).toEqual({ v: 'kept' });
  });

  it('applies a remote once, with the selection captured, mapped and restored, while ops are in flight and buffered', async () => {
    const server = new FakeSheetServer();
    const a = client(server);
    server.holdInbox = true;
    await a.edit(set(2, 2, { v: 1 })); // in flight
    await a.edit(set(3, 3, { v: 2 })); // buffered
    a.bridge.selection = { sheetId: S1, row: 5, col: 1 };
    const calls = a.bridge.calls.length;
    server.commitFrom(OTHER, [insRows(0, 2)]);
    await a.deliver();

    // R2 is the remote as it applies on top of our own ops.
    expect(a.bridge.remote).toEqual([[insRows(0, 2)]]);
    expect(a.bridge.calls.slice(calls)).toEqual(['capture', 'applyRemote', 'restore']);
    expect(a.bridge.restored).toEqual([{ sheetId: S1, row: 7, col: 1 }]);
    expect(cellAt(a.shadow, S1, 4, 2)).toEqual({ v: 1 });
    expect(cellAt(a.shadow, S1, 5, 3)).toEqual({ v: 2 });

    server.holdInbox = false;
    server.processInbox();
    await settle(a);
    expectConverged(server, a);
    expect(cellAt(server.wb, S1, 4, 2)).toEqual({ v: 1 });
    expect(cellAt(server.wb, S1, 5, 3)).toEqual({ v: 2 });
  });

  it('merge, column width and a new sheet from two clients converge', async () => {
    const server = new FakeSheetServer();
    const a = client(server);
    const b = client(server);
    server.holdInbox = true;
    await a.edit({ type: 'mergeCells', sheetId: S1, range: { r0: 1, c0: 1, r1: 2, c1: 2 } }, colWidth(1, 80));
    await b.edit({ type: 'addSheet', sheet: { id: 's3', name: 'Extra', order: 'c', rowCount: 4, colCount: 4 } }, insCols(0, 1));
    server.holdInbox = false;
    server.processInbox();
    await settle(a, b);
    expectConverged(server, a, b);
    expect(server.wb.sheets.map((s) => s.name)).toEqual(['Sheet1', 'Data', 'Extra']);
    expect(server.wb.sheets[0]?.merges).toEqual([{ r0: 1, c0: 2, r1: 2, c1: 3 }]); // shifted by B's insertCols
    expect(server.wb.sheets[0]?.colWidths).toEqual({ '2': 80 });
  });
});

describe('SheetSyncClient: formula reference shifting through the shadow (PO-9)', () => {
  it('a local insertRows shifts the formulas in the shadow, on this sheet and across sheets', async () => {
    const server = new FakeSheetServer();
    const a = client(server);
    await a.edit(insRows(0, 1));
    expect(cellAt(a.shadow, S1, 1, 1)).toEqual({ v: 7, f: 'A6' }); // the cached value is unchanged
    expect(cellAt(a.shadow, S2, 0, 0)).toEqual({ v: 5, f: 'Sheet1!A6' });
    await settle(a);
    expectConverged(server, a);
    expect(cellAt(server.wb, S1, 1, 1)).toEqual({ v: 7, f: 'A6' });
  });

  it('a remote deleteRows of the referenced row gives #REF! in the shadow, and the cached value stays', async () => {
    const server = new FakeSheetServer();
    const a = client(server);
    const b = client(server);
    await b.edit(delRows(4, 1)); // the row of A5
    await a.deliver();
    expect(cellAt(a.shadow, S1, 0, 1)).toEqual({ v: 7, f: '#REF!' });
    expect(cellAt(a.shadow, S2, 0, 0)?.f).toBe('Sheet1!#REF!');
    expect(cellAt(a.shadow, S2, 0, 0)?.v).toBe(5);
    await settle(a, b);
    expectConverged(server, a, b);
  });

  it.each(['A', 'B'])(
    'a formula edit concurrent with an insertRows above it, the server takes %s first: the cell and its reference both shift, with no reload',
    async (first) => {
      const server = new FakeSheetServer();
      const a = client(server);
      const b = client(server);
      server.holdInbox = true;
      await a.edit(set(7, 0, { v: 1, f: 'A5' }));
      await b.edit(insRows(0, 1));
      if (first === 'B') server.inbox.reverse();
      server.holdInbox = false;
      server.processInbox();
      await settle(a, b);
      // No reload means every `committed` echo equalled the ops as the client held them (C-6).
      expectConverged(server, a, b);
      expect(cellAt(server.wb, S1, 8, 0)).toEqual({ v: 1, f: 'A6' });
    },
  );

  it('formulas keep their references through concurrent column ops', async () => {
    const server = new FakeSheetServer();
    const a = client(server);
    const b = client(server);
    server.holdInbox = true;
    await a.edit(set(3, 3, { v: 2, f: 'A5' }));
    await b.edit(insCols(0, 1), delCols(2, 1));
    server.holdInbox = false;
    server.processInbox();
    await settle(a, b);
    expectConverged(server, a, b);
    expect(cellAt(server.wb, S1, 3, 3)?.f).toBe('B5');
  });
});

/** A small deterministic generator, so the interleavings below are the same on every run. */
function mulberry32(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * One user edit on the workbook the user sees. Values, single-cell formulas, row and column
 * inserts and deletes and column widths: the ops for which TP1 holds without the known corners
 * of Part 1 §9.5 (ranges, merges and frozen panes are left out). Deletes are budgeted so that
 * the clients together can never delete every row or column.
 */
function randomEdit(rand: () => number, wb: Workbook, budget: { rows: number; cols: number }): SheetOp[] {
  const pick = (n: number): number => Math.floor(rand() * n);
  const s1 = wb.sheets.find((s) => s.id === S1);
  if (s1 === undefined) return [];
  const ref = (): string => `${String.fromCharCode(65 + pick(6))}${String(1 + pick(10))}`;
  switch (pick(11)) {
    case 0:
    case 1:
    case 2:
    case 3:
      return [set(pick(s1.rowCount), pick(s1.colCount), { v: pick(1000) })];
    case 4:
      return [set(pick(s1.rowCount), pick(s1.colCount), { v: pick(1000), f: ref() })];
    case 5:
      return [insRows(pick(s1.rowCount + 1), 1 + pick(2))];
    case 6:
      if (budget.rows <= 0 || s1.rowCount < 8) return [];
      budget.rows -= 1;
      return [delRows(pick(s1.rowCount - 1), 1)];
    case 7:
      return [insCols(pick(s1.colCount + 1), 1)];
    case 8:
      if (budget.cols <= 0 || s1.colCount < 4) return [];
      budget.cols -= 1;
      return [delCols(pick(s1.colCount - 1), 1)];
    case 9:
      return [setCells(S2, { r: pick(5), c: pick(3), v: pick(1000), f: `Sheet1!${ref()}` })];
    default:
      return [colWidth(pick(s1.colCount), 20 + pick(100))];
  }
}

describe('SheetSyncClient: the shadow equals the server model after every delivery (§8)', () => {
  it('a scripted conversation of three clients: every delivery keeps shadow = Univer = confirmed + pending, and all converge', async () => {
    const server = new FakeSheetServer();
    const cs = [client(server), client(server), client(server)];
    server.holdInbox = true;
    await cs[0]?.edit(set(1, 1, { v: 'a' }));
    await cs[1]?.edit(insRows(0, 1), set(6, 2, { v: 'b' }));
    await cs[2]?.edit(delRows(3, 2), colWidth(1, 90));
    await cs[0]?.edit(set(2, 2, { v: 'c', f: 'B2' }));
    for (const step of [1, 3, 2, 1, 3, 2]) {
      server.processOne();
      for (const c of cs) await c.deliver(step); // every delivery is checked
    }
    server.holdInbox = false;
    server.processInbox();
    await settle(...cs);
    expectConverged(server, ...cs);
  });

  // 400 seeds were run once while writing this (17 s); 25 stay in the suite.
  it.each(Array.from({ length: 25 }, (_, i) => i))('seed %i: 3 clients, 300 random steps with held deliveries, one in-flight batch each, converge with no reload', async (seed) => {
    const rand = mulberry32(seed);
    const server = new FakeSheetServer();
    const cs = [client(server), client(server), client(server)];
    const budget = { rows: 6, cols: 2 };
    server.holdInbox = true;
    for (let step = 0; step < 300; step++) {
      const c = cs[Math.floor(rand() * cs.length)] as SheetTestClient;
      const roll = rand();
      if (roll < 0.45) {
        const ops = randomEdit(rand, c.shadow, budget);
        if (ops.length > 0) {
          await c.edit(...ops);
          c.expectConsistent();
        }
      } else if (roll < 0.7) {
        server.processOne();
      } else {
        await c.deliver(1 + Math.floor(rand() * 2));
      }
    }
    server.holdInbox = false;
    server.processInbox();
    await settle(...cs);
    expectConverged(server, ...cs);
    // The run really was concurrent: batches were committed, and some were rebased over others.
    expect(server.history.length).toBeGreaterThan(20);
    expect(server.history.some((e) => e.x)).toBe(true);
    await tick();
  });
});
