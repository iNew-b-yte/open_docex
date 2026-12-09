/**
 * `SheetSyncClient`, one `describe` per public method (LLD Part 3 §8; §6, §7.3, §7.4 and §16 as
 * §8 says "as §7.3"). Convergence and the transform wiring are in `sheet-sync-convergence.test.ts`.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { newClientId } from '@open-docex/shared/ids';
import type { RemoteMsg } from '@open-docex/shared/protocol';
import { SheetSyncClient } from '../../../src/sync/SheetSyncClient.js';
import {
  FakeBridge,
  FakeSheetServer,
  S1,
  S2,
  SheetTestClient,
  baseWorkbook,
  cellAt,
  delRows,
  expectSame,
  insRows,
  mapSel,
  set,
  setCells,
  settle,
  tick,
} from './sheet-fake-server.js';

const OTHER = newClientId();
const clients: SheetTestClient[] = [];
afterEach(() => {
  for (const c of clients.splice(0)) c.destroy();
  vi.useRealTimers();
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

const remote = (fromRev: number, ops: unknown[], clientId = OTHER): RemoteMsg => ({ type: 'remote', fromRev, ops, clientId });

describe('SheetSyncClient.start', () => {
  it('takes the loaded workbook as the shadow and the load rev as the confirmed rev, and tells the bridge it may edit', () => {
    const server = new FakeSheetServer(baseWorkbook(), 4);
    const a = client(server);
    expectSame(a.shadow, server.wb);
    expect(a.client.resumeInfo()).toEqual({ epoch: server.epoch, rev: 4 });
    expect(a.bridge.readOnly).toBe(false);
    expect(a.syncs.at(-1)).toEqual({ pendingCount: 0, confirmedRev: 4 });
  });

  it('a view session starts with the bridge locked', () => {
    const v = client(new FakeSheetServer(), { readOnly: true });
    expect(v.bridge.readOnly).toBe(true);
  });

  it('a restart after a reload drops the old in-flight and buffered ops, reads the new workbook and tells the new bridge unit again', async () => {
    const server = new FakeSheetServer();
    const a = client(server);
    server.holdInbox = true;
    await a.edit(set(2, 2, { v: 'lost' }));
    await a.edit(set(3, 3, { v: 'lost too' }));
    server.inbox.splice(0);
    server.holdInbox = false;
    a.show(baseWorkbook());
    a.client.start({ epoch: server.epoch, rev: 0, readOnly: false });
    expect(a.client.exportOrphans()).toBeNull();
    expectSame(a.shadow, server.wb);
    expect(a.bridge.readOnly).toBe(false);
    a.client.start({ epoch: server.epoch, rev: 0, readOnly: true });
    expect(a.bridge.readOnly).toBe(true);
  });

  it('does nothing after destroy', () => {
    const server = new FakeSheetServer();
    const a = client(server);
    a.client.destroy();
    a.client.start({ epoch: server.epoch, rev: 9, readOnly: false });
    expect(a.client.resumeInfo()).toBeNull();
  });
});

// `flush` is private: it runs after `onLocalOps` (coalesced), `onAck`, `onReconnected` and
// `setReadOnly(false)`, so its batching rules are tested here through `onLocalOps`.
describe('SheetSyncClient.onLocalOps and the flush it schedules (§8, maxBatchOps)', () => {
  it('applies local ops to the shadow, buffers them and sends them as one batch', async () => {
    const server = new FakeSheetServer();
    const a = client(server);
    await a.edit(set(2, 2, { v: 'x' }), insRows(10, 1));
    expect(cellAt(a.shadow, S1, 2, 2)).toEqual({ v: 'x' });
    expect(a.shadow.sheets[0]?.rowCount).toBe(21);
    expect(a.sent).toHaveLength(1);
    expect(a.sent[0]).toEqual({
      type: 'submit',
      clientId: a.id,
      clientSeq: 1,
      epoch: server.epoch,
      baseRev: 0,
      ops: [set(2, 2, { v: 'x' }), insRows(10, 1)],
    });
    expect(a.syncs.at(-1)).toEqual({ pendingCount: 2, confirmedRev: 0 });
    await settle(a);
    expectConverged(server, a);
    expect(a.syncs.at(-1)).toEqual({ pendingCount: 0, confirmedRev: 2 });
  });

  it('keeps one batch in flight: later ops wait for the ack, then go with the new baseRev', async () => {
    const server = new FakeSheetServer();
    const a = client(server);
    await a.edit(set(1, 1, { v: 1 }));
    await a.edit(set(2, 2, { v: 2 }));
    await a.edit(set(3, 3, { v: 3 }));
    expect(a.sent).toHaveLength(1);
    expect(a.pending).toBe(3);
    await a.deliver(1);
    expect(a.sent).toHaveLength(2);
    expect(a.sent[1]).toMatchObject({ clientSeq: 2, baseRev: 1, epoch: server.epoch });
    expect(a.sent[1]?.ops).toHaveLength(2);
    await settle(a);
    expect(a.sent).toHaveLength(2);
    expectConverged(server, a);
  });

  it('splits the buffer into batches of maxBatchOps, with increasing clientSeq', async () => {
    const server = new FakeSheetServer();
    const a = client(server, { maxBatchOps: 2 });
    await a.edit(...[0, 1, 2, 3, 4].map((i) => set(i, 0, { v: i })));
    expect(a.sent.map((m) => m.ops.length)).toEqual([2]);
    await settle(a);
    expect(a.sent.map((m) => m.ops.length)).toEqual([2, 2, 1]);
    expect(a.sent.map((m) => m.clientSeq)).toEqual([1, 2, 3]);
    expectConverged(server, a);
  });

  it('sends at most 100 ops in a batch by default', async () => {
    const server = new FakeSheetServer();
    const a = client(server);
    await a.edit(...Array.from({ length: 250 }, (_, i) => set(i % 20, i % 6, { v: i })));
    expect(a.sent.map((m) => m.ops.length)).toEqual([100]);
    await settle(a);
    expect(a.sent.map((m) => m.ops.length)).toEqual([100, 100, 50]);
    expectConverged(server, a);
  });

  it('flushes ops reported in the same tick as one batch', async () => {
    const a = client(new FakeSheetServer());
    await Promise.all([a.edit(set(1, 1, { v: 1 })), a.edit(set(2, 2, { v: 2 }))]);
    expect(a.sent).toHaveLength(1);
    expect(a.sent[0]?.ops).toHaveLength(2);
  });

  it('while offline, ops are buffered and counted, and nothing is sent', async () => {
    const a = client(new FakeSheetServer());
    a.disconnect();
    await a.edit(set(1, 1, { v: 1 }));
    expect(a.sent).toEqual([]);
    expect(a.syncs.at(-1)?.pendingCount).toBe(1);
  });

  it('drops an op the model rejects, asks the bridge to repair that sheet, and sends only the rest', async () => {
    const server = new FakeSheetServer();
    const a = client(server);
    await a.edit(setCells('no-such-sheet', { r: 0, c: 0, v: 1 }), set(2, 2, { v: 'ok' }), set(2, 3, { s: 'undefined-style' }));
    expect(a.bridge.reconciled).toEqual([['no-such-sheet', S1]]);
    expect(a.sent).toHaveLength(1);
    expect(a.sent[0]?.ops).toEqual([set(2, 2, { v: 'ok' })]);
    expect(a.syncs.at(-1)?.pendingCount).toBe(1);
    await settle(a);
    expectConverged(server, a);
  });

  it('while read-only nothing is accepted: no shadow change, no send, and the bridge is asked to repair', async () => {
    const server = new FakeSheetServer();
    const v = client(server, { readOnly: true });
    const before = v.shadow;
    v.client.onLocalOps([set(2, 2, { v: 'sneaky' })]);
    await tick();
    expect(v.shadow).toBe(before);
    expect(v.bridge.reconciled).toEqual([[S1]]);
    expect(v.sent).toEqual([]);
    expect(server.received).toEqual([]);
  });

  it('ignores an empty list, and ops before the first start or after destroy', async () => {
    const server = new FakeSheetServer();
    const a = client(server);
    a.client.onLocalOps([]);
    await tick();
    expect(a.sent).toEqual([]);

    const bridge = new FakeBridge(baseWorkbook());
    const sent: unknown[] = [];
    const idle = new SheetSyncClient({
      bridge: () => bridge,
      workbook: baseWorkbook,
      mapSelection: mapSel,
      clientId: newClientId(),
      send: (m) => !!sent.push(m),
      emit: () => undefined,
      reload: () => undefined,
      notify: () => undefined,
      onError: () => undefined,
    });
    idle.onLocalOps([set(1, 1, { v: 1 })]);
    await tick();
    expect(sent).toEqual([]);
    expect(bridge.calls).toEqual([]);

    a.client.destroy();
    a.client.onLocalOps([set(1, 1, { v: 1 })]);
    await tick();
    expect(a.sent).toEqual([]);
  });
});

describe('SheetSyncClient.onRemote', () => {
  it('applies another client\'s ops to the shadow and to Univer, and advances the confirmed rev', async () => {
    const server = new FakeSheetServer();
    const a = client(server);
    server.commitFrom(OTHER, [set(2, 2, { v: 'theirs' })]);
    await a.deliver();
    expect(cellAt(a.shadow, S1, 2, 2)).toEqual({ v: 'theirs' });
    expect(a.bridge.remote).toEqual([[set(2, 2, { v: 'theirs' })]]);
    expect(a.client.resumeInfo()?.rev).toBe(1);
    expect(a.syncs.at(-1)).toEqual({ pendingCount: 0, confirmedRev: 1 });
  });

  it('transforms the remote over the in-flight ops, then over the buffer, before showing it', async () => {
    const server = new FakeSheetServer();
    const a = client(server);
    server.holdInbox = true;
    await a.edit(set(5, 0, { v: 'in flight' }));
    await a.edit(set(6, 0, { v: 'buffered' }));
    server.commitFrom(OTHER, [insRows(0, 1), set(5, 1, { v: 'theirs' })]);
    await a.deliver();
    // The insert shifts our two cells down. R2 is what applies on top of them: the remote's own
    // second op is already in post-insert coordinates, so it is unchanged.
    expect(a.bridge.remote).toEqual([[insRows(0, 1), set(5, 1, { v: 'theirs' })]]);
    expect(cellAt(a.shadow, S1, 6, 0)).toEqual({ v: 'in flight' });
    expect(cellAt(a.shadow, S1, 7, 0)).toEqual({ v: 'buffered' });
    expect(cellAt(a.shadow, S1, 5, 1)).toEqual({ v: 'theirs' });
    server.holdInbox = false;
    server.processInbox();
    await settle(a);
    expectConverged(server, a);
  });

  it('requests a reload on a gap in fromRev, and changes nothing', () => {
    const a = client(new FakeSheetServer());
    const before = a.shadow;
    a.client.onRemote(remote(3, [set(1, 1, { v: 1 })]));
    expect(a.reloads).toEqual([{ reason: 'gap', discard: false }]);
    expect(a.shadow).toBe(before);
    expect(a.client.resumeInfo()?.rev).toBe(0);
  });

  it('ignores a remote it already has (overlap after a resume)', async () => {
    const server = new FakeSheetServer();
    const a = client(server);
    server.commitFrom(OTHER, [set(2, 2, { v: 'theirs' })]);
    const m = server.queue(a.id)[0] as RemoteMsg;
    await a.deliver();
    a.client.onRemote(m);
    expect(a.reloads).toEqual([]);
    expect(a.bridge.remote).toHaveLength(1);
    expect(a.client.resumeInfo()?.rev).toBe(1);
  });

  it.each([
    ['an op of unknown type', [{ type: 'explode', sheetId: S1 }]],
    ['cells that are not a list', [{ type: 'setCells', sheetId: S1, cells: 'nope' }]],
    ['a patch with a bad index', [{ type: 'setCells', sheetId: S1, cells: [{ r: -1, c: 0, v: 1 }] }]],
    ['something that is not an op', ['nonsense']],
  ])('requests a reload on a malformed remote: %s', (_name, ops) => {
    const a = client(new FakeSheetServer());
    const before = a.shadow;
    a.client.onRemote(remote(0, ops));
    expect(a.reloads).toEqual([{ reason: 'bad-step', discard: false }]);
    expect(a.shadow).toBe(before);
    expect(a.bridge.remote).toEqual([]);
    expect(a.client.resumeInfo()?.rev).toBe(0);
  });

  it('requests a reload when a remote does not apply to the shadow, and changes nothing', () => {
    const a = client(new FakeSheetServer());
    const before = a.shadow;
    a.client.onRemote(remote(0, [setCells('no-such-sheet', { r: 0, c: 0, v: 1 })]));
    expect(a.reloads).toEqual([{ reason: 'remote-apply', discard: false }]);
    expect(a.shadow).toBe(before);
    expect(a.bridge.remote).toEqual([]);
    expect(a.client.resumeInfo()?.rev).toBe(0);
  });

  it('a remote that Univer cannot apply requests a reload and leaves the state as it was', () => {
    const a = client(new FakeSheetServer());
    const before = a.shadow;
    a.bridge.applyRemote = () => {
      throw new Error('Univer refused');
    };
    a.client.onRemote(remote(0, [set(1, 1, { v: 1 })]));
    expect(a.reloads).toEqual([{ reason: 'remote-apply', discard: false }]);
    expect(a.shadow).toBe(before);
    expect(a.client.resumeInfo()?.rev).toBe(0);
  });

  it('confirms the in-flight batch from a remote with its own clientId (defensive, R-8)', async () => {
    const server = new FakeSheetServer();
    const a = client(server);
    await a.edit(set(2, 2, { v: 'X' }));
    const ops = a.sent[0]?.ops as unknown[];
    server.take(a.id);
    a.client.onRemote(remote(0, ops, a.id));
    expect(a.pending).toBe(0);
    expect(a.client.resumeInfo()?.rev).toBe(1);
    expect(a.reloads).toEqual([]);
  });

  it('reloads when its own remote differs from what is in flight', async () => {
    const a = client(new FakeSheetServer());
    await a.edit(set(2, 2, { v: 'X' }));
    a.client.onRemote(remote(0, [set(2, 2, { v: 'Y' })], a.id));
    expect(a.reloads).toEqual([{ reason: 'sheet-commit-mismatch', discard: false }]);
  });

  it('reloads on its own remote with nothing in flight', () => {
    const a = client(new FakeSheetServer());
    a.client.onRemote(remote(0, [set(2, 2, { v: 'Q' })], a.id));
    expect(a.reloads).toEqual([{ reason: 'own-without-inflight', discard: false }]);
  });

  it('a view session applies remotes', async () => {
    const server = new FakeSheetServer();
    const v = client(server, { readOnly: true });
    server.commitFrom(OTHER, [set(2, 2, { v: 'theirs' })]);
    await v.deliver();
    expect(cellAt(v.shadow, S1, 2, 2)).toEqual({ v: 'theirs' });
    expect(cellAt(v.univer, S1, 2, 2)).toEqual({ v: 'theirs' });
  });

  it('ignores a remote after destroy', () => {
    const server = new FakeSheetServer();
    const a = client(server);
    server.commitFrom(OTHER, [set(2, 2, { v: 'theirs' })]);
    const m = server.take(a.id)[0] as RemoteMsg;
    a.client.destroy();
    a.client.onRemote(m);
    expect(a.bridge.remote).toEqual([]);
  });
});

describe('SheetSyncClient.onAck', () => {
  it('an ack without committed confirms the batch and sends the next with the new baseRev', async () => {
    const server = new FakeSheetServer();
    const a = client(server);
    await a.edit(set(1, 1, { v: 1 }));
    await a.edit(set(2, 2, { v: 2 }));
    expect(server.queue(a.id)[0]).toEqual({ type: 'ack', clientSeq: 1, rev: 1 });
    await a.deliver(1);
    expect(a.client.resumeInfo()?.rev).toBe(1);
    expect(a.sent[1]).toMatchObject({ clientSeq: 2, baseRev: 1 });
    expect(a.syncs.at(-1)).toEqual({ pendingCount: 1, confirmedRev: 1 });
  });

  it('an ack whose committed equals the in-flight ops as held (after a remote was transformed in) confirms them', async () => {
    const server = new FakeSheetServer();
    const a = client(server);
    server.holdInbox = true;
    await a.edit(set(5, 0, { v: 'X' }));
    server.commitFrom(OTHER, [insRows(0, 2)]);
    await a.deliver(); // the remote: our op is now at row 7
    server.holdInbox = false;
    server.processInbox();
    expect(server.queue(a.id)[0]).toMatchObject({ type: 'ack', rev: 2, committed: [set(7, 0, { v: 'X' })] });
    await a.deliver();
    expectConverged(server, a);
  });

  it('compares committed with the in-flight ops regardless of key order', async () => {
    const a = client(new FakeSheetServer());
    await a.edit(set(2, 2, { v: 'x', f: 'B1' }));
    a.client.onAck({
      type: 'ack',
      clientSeq: 1,
      rev: 1,
      committed: [{ cells: [{ f: 'B1', v: 'x', c: 2, r: 2 }], sheetId: S1, type: 'setCells' }],
    });
    expect(a.reloads).toEqual([]);
    expect(a.client.resumeInfo()?.rev).toBe(1);
  });

  it('reloads when committed differs from the in-flight ops (the server dropped one): C-6 is violated', async () => {
    const server = new FakeSheetServer();
    const a = client(server);
    server.dropLastOfNext = true;
    await a.edit(set(2, 2, { v: 1 }), set(3, 3, { v: 2 }));
    expect(server.queue(a.id)[0]).toMatchObject({ type: 'ack', rev: 1, committed: [set(2, 2, { v: 1 })] });
    await a.deliver();
    expect(a.reloads).toEqual([{ reason: 'sheet-commit-mismatch', discard: false }]);
    expect(a.client.resumeInfo()?.rev).toBe(0); // nothing was confirmed
    expect(a.orphansAtReload).toMatchObject({ baseRev: 0, inflightSeq: 1, inflightCount: 2 });
    expect(a.orphansAtReload?.pending).toEqual([set(2, 2, { v: 1 }), set(3, 3, { v: 2 })]);
  });

  it('reloads when the server committed nothing but the client holds ops (an empty committed)', async () => {
    const a = client(new FakeSheetServer());
    await a.edit(set(2, 2, { v: 1 }));
    a.client.onAck({ type: 'ack', clientSeq: 1, rev: 0, committed: [] });
    expect(a.reloads).toEqual([{ reason: 'sheet-commit-mismatch', discard: false }]);
  });

  it('an empty committed confirms an in-flight batch that the remotes emptied', async () => {
    const server = new FakeSheetServer();
    const a = client(server);
    server.holdInbox = true;
    await a.edit(set(2, 2, { v: 'ours' }));
    server.commitFrom(OTHER, [{ type: 'removeSheet', sheetId: S1, name: 'Sheet1' }]); // our op has no sheet left
    await a.deliver();
    expect(a.syncs.at(-1)?.pendingCount).toBe(0);
    server.holdInbox = false;
    server.processInbox();
    expect(server.queue(a.id)[0]).toEqual({ type: 'ack', clientSeq: 1, rev: 1, committed: [] });
    await settle(a);
    expectConverged(server, a);
  });

  it('reloads when ack.rev is not the confirmed rev plus the committed count', async () => {
    const server = new FakeSheetServer();
    const a = client(server);
    server.holdInbox = true;
    await a.edit(set(2, 2, { v: 1 }));
    a.client.onAck({ type: 'ack', clientSeq: 1, rev: 5 });
    expect(a.reloads).toEqual([{ reason: 'ack-rev', discard: false }]);
    expect(a.orphansAtReload).toMatchObject({ baseRev: 0, inflightSeq: 1, inflightCount: 1 });
  });

  it('ignores an ack for a clientSeq that is not in flight (C-4)', () => {
    const a = client(new FakeSheetServer());
    a.client.onAck({ type: 'ack', clientSeq: 9, rev: 1 });
    expect(a.reloads).toEqual([]);
    expect(a.client.resumeInfo()?.rev).toBe(0);
  });

  it('ignores a duplicate ack for a batch it has already confirmed', async () => {
    const server = new FakeSheetServer();
    const a = client(server);
    await a.edit(set(2, 2, { v: 1 }));
    const ack = server.queue(a.id)[0];
    await a.deliver();
    expect(ack).toBeDefined();
    if (ack?.type === 'ack') a.client.onAck(ack);
    expect(a.reloads).toEqual([]);
    expectConverged(server, a);
  });
});

describe('SheetSyncClient.onSubmitError (§16)', () => {
  it('QUEUE_FULL resends the same envelope after full-jitter backoff while editing keeps buffering', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const server = new FakeSheetServer();
    const a = client(server);
    server.queueFull = 2;
    await a.edit(set(2, 2, { v: 'X' }));
    await a.deliver(); // QUEUE_FULL, attempt 1: 0.5 × min(10 000, 250 × 2) = 250 ms
    expect(a.activity.at(-1)).toBe('busy');
    await a.edit(set(3, 3, { v: 'Y' }));
    expect(a.sent).toHaveLength(1);
    expect(a.pending).toBe(2);

    vi.advanceTimersByTime(249);
    expect(a.sent).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(a.sent).toHaveLength(2);
    expect(a.sent[1]).toEqual(a.sent[0]);

    await a.deliver(); // QUEUE_FULL again, attempt 2: 0.5 × 1000 = 500 ms
    vi.advanceTimersByTime(499);
    expect(a.sent).toHaveLength(2);
    vi.advanceTimersByTime(1);
    expect(a.sent).toHaveLength(3);
    expect(a.sent[2]).toEqual(a.sent[0]);

    await settle(a);
    expect(a.activity.at(-1)).toBe('idle');
    expect(a.sent).toHaveLength(4);
    expect(a.sent[3]?.clientSeq).toBe(2);
    expectConverged(server, a);
    expect(cellAt(server.wb, S1, 2, 2)).toEqual({ v: 'X' });
    expect(cellAt(server.wb, S1, 3, 3)).toEqual({ v: 'Y' });
  });

  it('the backoff is capped at 10 s', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const server = new FakeSheetServer();
    const a = client(server);
    server.queueFull = 7;
    await a.edit(set(2, 2, { v: 'X' }));
    for (let attempt = 1; attempt <= 7; attempt++) {
      await a.deliver();
      vi.advanceTimersByTime(attempt < 6 ? 250 * 2 ** (attempt - 1) : 5000); // 0.5 × the cap of attempt
    }
    expect(a.sent).toHaveLength(8);
    await settle(a);
    expectConverged(server, a);
  });

  it.each(['PROTOCOL_OP_REJECTED', 'ACCESS_DENIED', 'DOCUMENT_READ_ONLY'] as const)(
    '%s discards the pending ops with a notice and reloads',
    async (code) => {
      const server = new FakeSheetServer();
      const a = client(server);
      server.rejectNext = code;
      await a.edit(set(2, 2, { v: 'X' }));
      await a.deliver();
      expect(a.notices).toEqual(['discarded']);
      expect(a.reloads).toEqual([{ reason: code, discard: true }]);
    },
  );

  it('SESSION_RESYNC_REQUIRED reloads and keeps the ops for the rescue', async () => {
    const server = new FakeSheetServer();
    const a = client(server);
    server.rejectNext = 'SESSION_RESYNC_REQUIRED';
    await a.edit(set(2, 2, { v: 'X' }));
    await a.deliver();
    expect(a.notices).toEqual([]);
    expect(a.reloads).toEqual([{ reason: 'SESSION_RESYNC_REQUIRED', discard: false }]);
    expect(a.orphansAtReload?.pending).toEqual([set(2, 2, { v: 'X' })]);
  });

  it('a connection-level error keeps the batch for the resend after a resume', async () => {
    const server = new FakeSheetServer();
    const a = client(server);
    server.rejectNext = 'ENGINE_RESTARTING';
    await a.edit(set(2, 2, { v: 'X' }));
    await a.deliver();
    expect(a.reloads).toEqual([]);
    expect(a.notices).toEqual([]);
    a.disconnect();
    await a.resume();
    await settle(a);
    expectConverged(server, a);
  });

  it('ignores an error for a clientSeq that is not in flight, and one without a clientSeq', () => {
    const a = client(new FakeSheetServer());
    a.client.onSubmitError({ type: 'error', code: 'PROTOCOL_OP_REJECTED', retryable: false, message: '', clientSeq: 4 });
    a.client.onSubmitError({ type: 'error', code: 'PROTOCOL_OP_REJECTED', retryable: false, message: '' });
    expect(a.reloads).toEqual([]);
  });
});

describe('SheetSyncClient.onDisconnected (§6.1)', () => {
  it('keeps the in-flight batch (its fate is unknown) and the buffer, and does not resend while disconnected', async () => {
    const server = new FakeSheetServer();
    const a = client(server);
    server.holdInbox = true;
    await a.edit(set(2, 2, { v: 'X' }));
    await a.edit(set(3, 3, { v: 'Y' }));
    a.disconnect();
    expect(a.client.exportOrphans()).toMatchObject({ baseRev: 0, inflightSeq: 1, inflightCount: 1 });
    expect(a.client.exportOrphans()?.pending).toHaveLength(2);
    expect(a.sent).toHaveLength(1);
    expect(a.client.resumeInfo()).toEqual({ epoch: server.epoch, rev: 0 });
  });

  it('cancels the QUEUE_FULL retry: a batch is not resent while disconnected, the resume resends it instead', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const server = new FakeSheetServer();
    const a = client(server);
    server.queueFull = 1;
    await a.edit(set(2, 2, { v: 'X' }));
    await a.deliver();
    a.disconnect();
    vi.advanceTimersByTime(20_000);
    expect(a.sent).toHaveLength(1);
    await a.resume();
    expect(a.sent).toHaveLength(2);
    await settle(a);
    expectConverged(server, a);
  });

  it('while a rescue is in flight the activity stays "restoring"', async () => {
    const server = new FakeSheetServer();
    const a = client(server);
    server.holdInbox = true;
    await a.edit(set(2, 2, { v: 'X' }));
    server.inbox.splice(0);
    server.commitFrom(OTHER, [insRows(0, 1)]);
    server.restart();
    await a.reload();
    a.disconnect();
    expect(a.activity.at(-1)).toBe('restoring');
  });
});

describe('SheetSyncClient.onReconnected (§6.1)', () => {
  it('(a) committed before the drop: the replayed ack confirms it and the duplicate ack is ignored', async () => {
    const server = new FakeSheetServer();
    const a = client(server);
    await a.edit(set(2, 2, { v: 'X' })); // committed; the ack is lost with the socket
    a.disconnect();
    await a.edit(set(3, 3, { v: 'Y' })); // buffered while offline
    expect(a.syncs.at(-1)?.pendingCount).toBe(2);
    await a.resume();
    expect(a.sent[1]).toEqual(a.sent[0]); // the original envelope
    expect(server.queue(a.id).map((m) => m.type)).toEqual(['ack', 'ack']);
    await settle(a);
    expectConverged(server, a);
    expect(server.history.map((e) => e.q)).toEqual([1, 2]);
    expect(cellAt(server.wb, S1, 2, 2)).toEqual({ v: 'X' });
    expect(cellAt(server.wb, S1, 3, 3)).toEqual({ v: 'Y' });
  });

  it('(b) not committed: the resend commits it once', async () => {
    const server = new FakeSheetServer();
    const a = client(server);
    server.holdInbox = true;
    await a.edit(set(2, 2, { v: 'X' }));
    a.disconnect();
    server.inbox.splice(0); // lost with the socket
    server.holdInbox = false;
    await a.resume();
    await settle(a);
    expectConverged(server, a);
    expect(server.history.filter((e) => e.c === a.id)).toHaveLength(1);
  });

  it('(a) when the batch was committed after another client\'s ops, the replayed ack carries committed and confirms it', async () => {
    const server = new FakeSheetServer();
    const a = client(server);
    server.holdInbox = true;
    await a.edit(set(5, 0, { v: 'X' }));
    server.commitFrom(OTHER, [insRows(0, 1)]);
    server.processInbox(); // A's batch is committed behind the insert, rebased
    server.take(a.id); // the remote and the ack are lost with the socket
    server.holdInbox = false;
    a.disconnect();
    await a.resume();
    // Catch-up in rev order: the other client's remote, then our own ack with committed.
    expect(server.queue(a.id).map((m) => m.type)).toEqual(['remote', 'ack', 'ack']);
    await settle(a);
    expectConverged(server, a);
    expect(cellAt(server.wb, S1, 6, 0)).toEqual({ v: 'X' });
  });

  it('catches up on the remotes committed while it was offline, and its offline edits are rebased over them', async () => {
    const server = new FakeSheetServer();
    const a = client(server);
    a.disconnect();
    server.commitFrom(OTHER, [insRows(0, 2)]);
    await a.edit(set(3, 0, { v: 'offline' }));
    await a.resume();
    await settle(a);
    expectConverged(server, a);
    expect(cellAt(server.wb, S1, 5, 0)).toEqual({ v: 'offline' });
  });

  it('flushes on resume when nothing was in flight', async () => {
    const server = new FakeSheetServer();
    const a = client(server);
    a.disconnect();
    await a.edit(set(2, 2, { v: 'X' }));
    expect(a.sent).toHaveLength(0);
    await a.resume();
    expect(a.sent).toHaveLength(1);
    await settle(a);
    expectConverged(server, a);
  });

  it('a gap after the resume (a missed remote) requests a reload', async () => {
    const server = new FakeSheetServer();
    const a = client(server);
    a.disconnect();
    server.commitFrom(OTHER, [set(1, 1, { v: 1 })]);
    server.commitFrom(OTHER, [set(2, 2, { v: 2 })]);
    await a.resume();
    server.take(a.id, 1); // the first remote never arrives
    await a.deliver(Infinity, false);
    expect(a.reloads).toEqual([{ reason: 'gap', discard: false }]);
  });

  it('does nothing on reconnect before the first start or after destroy', () => {
    const a = client(new FakeSheetServer());
    a.client.destroy();
    a.client.onReconnected();
    expect(a.sent).toEqual([]);
  });
});

describe('SheetSyncClient.exportOrphans (§6.2)', () => {
  it('exports nothing when nothing is pending', () => {
    const a = client(new FakeSheetServer());
    expect(a.client.exportOrphans()).toBeNull();
  });

  it('exports the in-flight ops then the buffer, in their current form and based on the confirmed rev', async () => {
    const server = new FakeSheetServer();
    const a = client(server);
    server.holdInbox = true;
    await a.edit(set(3, 0, { v: 'in flight' }));
    await a.edit(set(4, 0, { v: 'buffered' }));
    server.commitFrom(OTHER, [insRows(0, 2)]);
    await a.deliver();
    expect(a.client.exportOrphans()).toEqual({
      epoch: server.epoch,
      baseRev: 1,
      inflightSeq: 1,
      inflightCount: 1,
      pending: [set(5, 0, { v: 'in flight' }), set(6, 0, { v: 'buffered' })],
      rescueSent: false,
    });
  });

  it('exports a rescue that is in flight as it was sent, marked rescueSent, and nothing after destroy', async () => {
    const server = new FakeSheetServer();
    const a = client(server);
    server.holdInbox = true;
    await a.edit(set(2, 2, { v: 'X' }));
    server.inbox.splice(0);
    server.commitFrom(OTHER, [insRows(0, 1)]);
    server.restart();
    await a.reload(); // N = 1 > R = 0: the rescue is on the wire
    expect(a.client.exportOrphans()).toEqual({
      epoch: server.epoch,
      baseRev: 0,
      inflightSeq: 1,
      inflightCount: 1,
      pending: [set(2, 2, { v: 'X' })],
      rescueSent: true,
    });
    a.client.destroy();
    expect(a.client.exportOrphans()).toBeNull();
  });
});

describe('SheetSyncClient.restoreOrphans (§6.2, §0 PO-16)', () => {
  it('N == R: replays the orphans in Univer and the shadow, and sends them with a fresh clientSeq', async () => {
    const server = new FakeSheetServer();
    const a = client(server);
    server.holdInbox = true;
    await a.edit(set(2, 2, { v: 'X' })); // in flight, never committed
    await a.edit(set(3, 3, { v: 'Y' }));
    server.inbox.splice(0);
    server.holdInbox = false;
    server.restart();
    const o = await a.reload();
    expect(o).toMatchObject({ baseRev: 0, inflightSeq: 1, inflightCount: 1, rescueSent: false });
    expect(o?.pending).toHaveLength(2);
    expect(a.bridge.replays).toEqual([[set(2, 2, { v: 'X' }), set(3, 3, { v: 'Y' })]]);
    expect(a.sent.at(-1)).toMatchObject({ clientSeq: 2, baseRev: 0, epoch: server.epoch });
    await settle(a);
    expectConverged(server, a);
    expect(cellAt(server.wb, S1, 2, 2)).toEqual({ v: 'X' });
    expect(cellAt(server.wb, S1, 3, 3)).toEqual({ v: 'Y' });
    expect(a.notices).toEqual([]);
  });

  it('N == R: orphans that a remote buffered during the load made moot are dropped, and the rest are replayed', async () => {
    const server = new FakeSheetServer();
    const a = client(server);
    server.holdInbox = true;
    await a.edit(set(2, 2, { v: 'X' }), setCells(S2, { r: 0, c: 1, v: 'Y' }));
    server.inbox.splice(0);
    server.holdInbox = false;
    const o = a.client.exportOrphans();
    a.client.onDisconnected();
    const snapshot = server.wb;
    server.commitFrom(OTHER, [{ type: 'removeSheet', sheetId: S1, name: 'Sheet1' }]);
    a.show(snapshot);
    a.client.start({ epoch: server.epoch, rev: 0, readOnly: false });
    await a.deliver();
    a.client.restoreOrphans(o, { epoch: server.epoch, rev: 0 });
    await tick();
    expect(a.bridge.replays).toEqual([[setCells(S2, { r: 0, c: 1, v: 'Y' })]]); // the op on the removed sheet is gone
    await settle(a);
    expectConverged(server, a);
    expect(server.wb.sheets.map((s) => s.id)).toEqual(['s2']);
    expect(cellAt(server.wb, 's2', 0, 1)).toEqual({ v: 'Y' });
  });

  it('N == R: when every orphan is moot nothing is replayed and nothing is sent', async () => {
    const server = new FakeSheetServer();
    const a = client(server);
    server.holdInbox = true;
    await a.edit(set(2, 2, { v: 'X' }));
    server.inbox.splice(0);
    server.holdInbox = false;
    const o = a.client.exportOrphans();
    a.client.onDisconnected();
    const snapshot = server.wb;
    server.commitFrom(OTHER, [{ type: 'removeSheet', sheetId: S1, name: 'Sheet1' }]);
    a.show(snapshot);
    a.client.start({ epoch: server.epoch, rev: 0, readOnly: false });
    await a.deliver();
    const sends = a.sent.length;
    a.client.restoreOrphans(o, { epoch: server.epoch, rev: 0 });
    await tick();
    expect(a.bridge.replays).toEqual([]);
    expect(a.sent).toHaveLength(sends);
    expect(a.notices).toEqual([]);
    expectConverged(server, a);
  });

  it('N == R: rebases the orphans over remotes buffered during the load', async () => {
    const server = new FakeSheetServer();
    const a = client(server);
    server.holdInbox = true;
    await a.edit(set(2, 2, { v: 'X' }));
    server.inbox.splice(0);
    server.holdInbox = false;
    const o = a.client.exportOrphans();
    a.client.onDisconnected();
    // The load: a snapshot at rev 0, then another user's remote that arrived during it.
    const snapshot = server.wb;
    server.commitFrom(OTHER, [insRows(0, 1)]);
    a.show(snapshot);
    a.client.start({ epoch: server.epoch, rev: 0, readOnly: false });
    await a.deliver();
    a.client.restoreOrphans(o, { epoch: server.epoch, rev: 0 });
    await tick();
    expect(cellAt(a.shadow, S1, 3, 2)).toEqual({ v: 'X' });
    expect(a.bridge.replays).toEqual([[set(3, 2, { v: 'X' })]]);
    await settle(a);
    expectConverged(server, a);
    expect(cellAt(server.wb, S1, 3, 2)).toEqual({ v: 'X' });
  });

  it('N > R: sends a rescue, locks Univer until the ack, then applies the server\'s version as confirmed', async () => {
    const server = new FakeSheetServer();
    const a = client(server);
    server.holdInbox = true;
    await a.edit(set(2, 2, { v: 'X' })); // in flight, never committed
    await a.edit(set(3, 3, { v: 'Y' }));
    server.inbox.splice(0);
    server.commitFrom(OTHER, [insRows(0, 2)]); // committed by someone else; a never sees it before the reload
    server.restart();
    await a.reload(); // N = 1 > R = 0
    const rescue = a.sent.at(-1);
    expect(rescue).toMatchObject({ clientSeq: 1, baseRev: 0, epoch: server.epoch });
    expect(rescue?.ops).toEqual([set(2, 2, { v: 'X' }), set(3, 3, { v: 'Y' })]);
    expect(a.bridge.readOnly).toBe(true);
    expect(a.bridge.replays).toEqual([]);
    expect(a.activity.at(-1)).toBe('restoring');
    expect(a.syncs.at(-1)?.pendingCount).toBe(2);

    // While restoring, a stray local op is not accepted and Univer is repaired.
    const sends = a.sent.length;
    a.client.onLocalOps([set(1, 1, { v: 'nope' })]);
    await tick();
    expect(a.bridge.reconciled).toEqual([[S1]]);
    expect(cellAt(a.univer, S1, 1, 1)).toBeUndefined();
    expect(a.sent).toHaveLength(sends);

    server.holdInbox = false;
    server.processInbox();
    await settle(a);
    expectConverged(server, a);
    expect(cellAt(server.wb, S1, 4, 2)).toEqual({ v: 'X' });
    expect(cellAt(server.wb, S1, 5, 3)).toEqual({ v: 'Y' });
    expect(a.bridge.readOnly).toBe(false);
    expect(a.activity.at(-1)).toBe('idle');
    expect(a.notices).toEqual([]);
    // Editing works again.
    await a.edit(set(1, 1, { v: 'again' }));
    await settle(a);
    expectConverged(server, a);
  });

  it('N > R: remotes from other users apply normally while the rescue is in flight', async () => {
    const server = new FakeSheetServer();
    const a = client(server);
    server.holdInbox = true;
    await a.edit(set(2, 2, { v: 'X' }));
    server.inbox.splice(0);
    server.commitFrom(OTHER, [insRows(0, 1)]);
    server.restart();
    await a.reload(); // N = 1: rescue held in the server's inbox
    server.commitFrom(OTHER, [set(10, 0, { v: 'later' })]); // rev 2, after the load
    await a.deliver();
    expect(cellAt(a.shadow, S1, 10, 0)).toEqual({ v: 'later' });
    expect(a.activity.at(-1)).toBe('restoring');
    server.holdInbox = false;
    server.processInbox();
    await settle(a);
    expectConverged(server, a);
    expect(cellAt(server.wb, S1, 3, 2)).toEqual({ v: 'X' });
  });

  it.each([
    ['a wrong rev', 9, [set(3, 2, { v: 'X' })], 'ack-rev'],
    ['a committed that is not a list of ops', 2, [{ type: 'nope' }], 'bad-step'],
    ['a committed that does not apply to the loaded workbook', 2, [setCells('no-such-sheet', { r: 0, c: 0, v: 1 })], 'rescue-apply'],
  ] as const)('a rescue ack with %s reloads and unlocks Univer', async (_name, rev, committed, reason) => {
    const server = new FakeSheetServer();
    const a = client(server);
    server.holdInbox = true;
    await a.edit(set(2, 2, { v: 'X' }));
    server.inbox.splice(0);
    server.commitFrom(OTHER, [insRows(0, 1)]);
    server.restart();
    await a.reload(); // N = 1 > R = 0: the rescue is on the wire
    expect(a.bridge.readOnly).toBe(true);
    a.client.onAck({ type: 'ack', clientSeq: 1, rev, committed: [...committed] });
    expect(a.reloads).toEqual([{ reason, discard: false }]);
    expect(a.bridge.readOnly).toBe(false);
    expect(a.activity.at(-1)).toBe('idle');
  });

  it('N > R with a duplicate ack: the in-flight batch was committed; buffered ops are lost with a notice', async () => {
    const server = new FakeSheetServer();
    const a = client(server);
    await a.edit(set(2, 2, { v: 'X' })); // committed at rev 1; the ack is lost
    server.take(a.id);
    await a.edit(set(3, 3, { v: 'Y' })); // buffered
    server.restart();
    await a.reload(); // N = 1 > R = 0: rescue with clientSeq 1 → duplicate
    await settle(a);
    expect(a.notices).toEqual(['partialLoss']);
    expect(a.errors).toEqual(['SESSION_RESYNC_REQUIRED']);
    expectConverged(server, a);
    expect(cellAt(server.wb, S1, 2, 2)).toEqual({ v: 'X' });
    expect(cellAt(server.wb, S1, 3, 3)).toBeUndefined();
    expect(a.bridge.readOnly).toBe(false);
  });

  it('N > R with a duplicate ack and nothing buffered: no notice', async () => {
    const server = new FakeSheetServer();
    const a = client(server);
    await a.edit(set(2, 2, { v: 'X' }));
    server.take(a.id);
    server.restart();
    await a.reload();
    await settle(a);
    expect(a.notices).toEqual([]);
    expect(a.errors).toEqual([]);
    expectConverged(server, a);
  });

  it('a rescue the server rejects is lost with a notice', async () => {
    const server = new FakeSheetServer();
    const a = client(server);
    server.holdInbox = true;
    await a.edit(set(2, 2, { v: 'X' }));
    server.inbox.splice(0);
    server.holdInbox = false;
    server.commitFrom(OTHER, [insRows(0, 1)]);
    server.restart();
    server.rejectNext = 'PROTOCOL_OP_REJECTED';
    await a.reload();
    await settle(a);
    expect(a.notices).toEqual(['lost']);
    expect(a.reloads).toEqual([{ reason: 'PROTOCOL_OP_REJECTED', discard: true }]);
    expect(a.bridge.readOnly).toBe(false);
    expect(a.syncs.at(-1)?.pendingCount).toBe(0);
  });

  it('a rescue answered with QUEUE_FULL is retried, not lost', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const server = new FakeSheetServer();
    const a = client(server);
    server.holdInbox = true;
    await a.edit(set(2, 2, { v: 'X' }));
    server.inbox.splice(0);
    server.holdInbox = false;
    server.commitFrom(OTHER, [insRows(0, 1)]);
    server.restart();
    server.queueFull = 1;
    await a.reload();
    await a.deliver();
    const sends = a.sent.length;
    vi.advanceTimersByTime(250);
    expect(a.sent).toHaveLength(sends + 1);
    expect(a.sent.at(-1)).toEqual(a.sent.at(-2));
    await settle(a);
    expect(a.notices).toEqual([]);
    expectConverged(server, a);
    expect(cellAt(server.wb, S1, 3, 2)).toEqual({ v: 'X' });
  });

  it('a rescue is resent after a reconnect if it got no answer', async () => {
    const server = new FakeSheetServer();
    const a = client(server);
    server.holdInbox = true;
    await a.edit(set(2, 2, { v: 'X' }));
    server.inbox.splice(0);
    server.commitFrom(OTHER, [insRows(0, 1)]);
    server.restart();
    await a.reload(); // the rescue is held in the inbox
    a.disconnect();
    server.inbox.splice(0); // lost with the socket
    server.holdInbox = false;
    await a.resume();
    expect(a.sent.at(-1)).toEqual(a.sent.at(-2));
    await settle(a);
    expectConverged(server, a);
    expect(cellAt(server.wb, S1, 3, 2)).toEqual({ v: 'X' });
  });

  it('PO-16: a rescue left unanswered by a reload is not sent again; the ops are dropped with a notice', async () => {
    const server = new FakeSheetServer();
    const a = client(server);
    server.holdInbox = true;
    await a.edit(set(2, 2, { v: 'X' }));
    server.inbox.splice(0);
    server.holdInbox = false;
    server.commitFrom(OTHER, [insRows(0, 1)]);
    server.restart();
    server.floorRev = 1; // the entries after R are trimmed: the server answers with resync
    await a.reload();
    expect(server.queue(a.id).map((m) => m.type)).toEqual(['resync']);
    const sends = a.sent.length;
    const o = await a.reload(); // the session's reload after the resync
    expect(o).toMatchObject({ baseRev: 0, inflightSeq: 1, rescueSent: true });
    expect(a.sent).toHaveLength(sends);
    expect(a.notices).toEqual(['partialLoss']);
    expect(a.errors).toEqual(['SESSION_RESYNC_REQUIRED']);
    expect(a.bridge.readOnly).toBe(false);
    expectConverged(server, a);
  });

  it('orphans restored into a read-only document are discarded with a notice', async () => {
    const server = new FakeSheetServer();
    const a = client(server);
    server.holdInbox = true;
    await a.edit(set(2, 2, { v: 'X' }));
    server.inbox.splice(0);
    server.holdInbox = false;
    const sends = a.sent.length;
    await a.reload({ readOnly: true });
    expect(a.notices).toEqual(['discarded']);
    expect(a.sent).toHaveLength(sends);
    expect(a.bridge.replays).toEqual([]);
    expectSame(a.shadow, server.wb);
  });

  it('restoring null orphans, or an empty list, does nothing', async () => {
    const server = new FakeSheetServer();
    const a = client(server);
    a.client.restoreOrphans(null, { epoch: server.epoch, rev: 0 });
    a.client.restoreOrphans({ epoch: server.epoch, baseRev: 0, inflightCount: 0, pending: [], rescueSent: false }, { epoch: server.epoch, rev: 0 });
    await tick();
    expect(a.sent).toEqual([]);
    expect(a.notices).toEqual([]);
  });
});

describe('SheetSyncClient.setReadOnly (§7.3, §0 L-15)', () => {
  it('a view session never sends, yet applies remotes', async () => {
    const server = new FakeSheetServer();
    const v = client(server, { readOnly: true });
    v.client.onLocalOps([set(2, 2, { v: 'X' })]);
    await tick();
    server.commitFrom(OTHER, [set(3, 3, { v: 'Q' })]);
    await v.deliver();
    expect(cellAt(v.shadow, S1, 3, 3)).toEqual({ v: 'Q' });
    v.client.onDisconnected();
    v.client.onReconnected();
    v.client.setReadOnly(true, 'view');
    await tick();
    expect(v.sent).toEqual([]);
    expect(server.received.filter((m) => m.clientId === v.id)).toEqual([]);
  });

  it('turning read-only with unconfirmed ops discards them with a notice and reloads', async () => {
    const server = new FakeSheetServer();
    const a = client(server);
    server.holdInbox = true;
    await a.edit(set(2, 2, { v: 'X' }));
    await a.edit(set(3, 3, { v: 'Y' }));
    a.client.setReadOnly(true, 'server');
    expect(a.notices).toEqual(['discarded']);
    expect(a.reloads).toEqual([{ reason: 'read-only', discard: true }]);
    expect(a.bridge.readOnly).toBe(true);
    expect(a.syncs.at(-1)?.pendingCount).toBe(0);
  });

  it('turning read-only with nothing pending only locks Univer; turning it off unlocks it and flushes', async () => {
    const server = new FakeSheetServer();
    const a = client(server);
    a.client.setReadOnly(true, 'unsupported');
    expect(a.reloads).toEqual([]);
    expect(a.notices).toEqual([]);
    expect(a.bridge.readOnly).toBe(true);
    a.client.setReadOnly(false, 'unsupported');
    expect(a.bridge.readOnly).toBe(false);
    await a.edit(set(2, 2, { v: 'X' }));
    await settle(a);
    expectConverged(server, a);
  });

  it('a view session made editable ("Edit anyway") sends what is edited from then on', async () => {
    const server = new FakeSheetServer();
    const v = client(server, { readOnly: true });
    v.client.setReadOnly(false, 'unsupported');
    await v.edit(set(2, 2, { v: 'X' }));
    await settle(v);
    expectConverged(server, v);
    expect(cellAt(server.wb, S1, 2, 2)).toEqual({ v: 'X' });
  });

  it('does nothing after destroy', () => {
    const a = client(new FakeSheetServer());
    a.client.destroy();
    a.client.setReadOnly(true, 'view');
    expect(a.reloads).toEqual([]);
  });
});

describe('SheetSyncClient.resumeInfo', () => {
  it('reports the epoch and the confirmed rev, and nothing after destroy', async () => {
    const server = new FakeSheetServer(baseWorkbook(), 4);
    const a = client(server);
    expect(a.client.resumeInfo()).toEqual({ epoch: server.epoch, rev: 4 });
    await a.edit(set(2, 2, { v: 'X' }));
    await settle(a);
    expect(a.client.resumeInfo()).toEqual({ epoch: server.epoch, rev: 5 });
    a.client.destroy();
    expect(a.client.resumeInfo()).toBeNull();
  });

  it('is null before the first start', () => {
    const idle = new SheetSyncClient({
      bridge: () => new FakeBridge(baseWorkbook()),
      workbook: baseWorkbook,
      mapSelection: mapSel,
      clientId: newClientId(),
      send: () => true,
      emit: () => undefined,
      reload: () => undefined,
      notify: () => undefined,
      onError: () => undefined,
    });
    expect(idle.resumeInfo()).toBeNull();
    expect(idle.exportOrphans()).toBeNull();
  });
});

describe('SheetSyncClient.destroy', () => {
  it('does not send after destroy, and a pending QUEUE_FULL retry does not fire', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const server = new FakeSheetServer();
    const a = client(server);
    server.queueFull = 1;
    await a.edit(set(2, 2, { v: 'X' }));
    await a.deliver();
    a.client.destroy();
    vi.advanceTimersByTime(20_000);
    await a.edit(set(3, 3, { v: 'Y' }));
    expect(a.sent).toHaveLength(1);
  });

  it('destroy is idempotent', () => {
    const a = client(new FakeSheetServer());
    a.client.destroy();
    expect(() => a.client.destroy()).not.toThrow();
  });
});

describe('SheetSyncClient.shadow', () => {
  it('is updated before the bridge is called, so the bridge can read styles and formulas from it (§12.4)', async () => {
    const server = new FakeSheetServer();
    const a = client(server);
    let seen: unknown = null;
    const original = a.bridge.applyRemote.bind(a.bridge);
    a.bridge.applyRemote = (ops) => {
      seen = cellAt(a.client.shadow, S1, 2, 2);
      original(ops);
    };
    server.commitFrom(OTHER, [{ type: 'defineStyle', styleId: 'st-x', style: { font: { bold: true } } }, set(2, 2, { v: 1, s: 'st-x' })]);
    await a.deliver();
    expect(seen).toEqual({ v: 1, s: 'st-x' });
    expect(a.client.shadow.styles['st-x']).toEqual({ font: { bold: true } });
  });

  it('delete of a row below the selection leaves the mapped selection alone', async () => {
    const server = new FakeSheetServer();
    const a = client(server);
    a.bridge.selection = { sheetId: S1, row: 2, col: 3 };
    server.commitFrom(OTHER, [delRows(10, 2)]);
    await a.deliver();
    expect(a.bridge.restored).toEqual([{ sheetId: S1, row: 2, col: 3 }]);
  });
});
