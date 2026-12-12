/**
 * The test authority for the sheet sync client (LLD Part 3 §8): an in-memory server that keeps a
 * workbook and a revision, rebases with the shared `SheetOtType.rebase` and applies with
 * `SheetOtType.apply`, deduplicates by `(clientId, clientSeq)` and keeps one FIFO per client with
 * controllable delivery (hold, release, drop, duplicate). Plus a fake `SheetBridge` that records
 * its calls and keeps a model of what Univer shows, and a client harness around both.
 *
 * Modelled on `fake-server.ts`, the text authority.
 */
import { expect } from 'vitest';
import type { ErrorCode } from '@open-docex/shared/errors';
import { newClientId, newEpoch, type ClientId, type Epoch } from '@open-docex/shared/ids';
import type { ServerMessage, SubmitMsg } from '@open-docex/shared/protocol';
import { SheetOtType } from '@open-docex/shared/sheet';
import type { Cell, SheetOp, Workbook } from '@open-docex/shared/sheet';
import type { SyncEvent } from '../../../src/events.js';
import { SheetSyncClient } from '../../../src/sync/SheetSyncClient.js';
import type { SheetBridge, SheetOrphans, SheetReloadReason } from '../../../src/sync/SheetSyncClient.js';
import type { RestoreNotice, SyncActivity } from '../../../src/sync/types.js';

// --- workbooks and op builders ----------------------------------------------------------------

export const S1 = 's1';
export const S2 = 's2';

/**
 * Two sheets. `Sheet1` is 20 × 6. Its cell B1 is the formula `A5` with the cached value 7, and
 * `Data!A1` refers to `Sheet1!A5` across sheets, so row ops shift both.
 */
export function baseWorkbook(): Workbook {
  return SheetOtType.deserializeSnapshot({
    sheets: [
      {
        id: S1,
        name: 'Sheet1',
        order: 'a',
        rowCount: 20,
        colCount: 6,
        cells: { '0': { '0': { v: 'start' }, '1': { v: 7, f: 'A5' } }, '4': { '0': { v: 5 } } },
        merges: [],
        colWidths: {},
        rowHeights: {},
        frozen: { rows: 0, cols: 0 },
      },
      {
        id: S2,
        name: 'Data',
        order: 'b',
        rowCount: 5,
        colCount: 3,
        cells: { '0': { '0': { v: 5, f: 'Sheet1!A5' } } },
        merges: [],
        colWidths: {},
        rowHeights: {},
        frozen: { rows: 0, cols: 0 },
      },
    ],
    styles: {},
  });
}

type Patch = Extract<SheetOp, { type: 'setCells' }>['cells'][number];

/** `setCells` on sheet `sheetId`. */
export const setCells = (sheetId: string, ...cells: Patch[]): SheetOp => ({ type: 'setCells', sheetId, cells });
/** `setCells` of one cell of `Sheet1`. */
export const set = (r: number, c: number, patch: Omit<Patch, 'r' | 'c'> = {}): SheetOp => setCells(S1, { r, c, ...patch });
export const insRows = (at: number, count = 1, sheetId = S1, sheetName = 'Sheet1'): SheetOp => ({ type: 'insertRows', sheetId, sheetName, at, count });
export const delRows = (at: number, count = 1, sheetId = S1, sheetName = 'Sheet1'): SheetOp => ({ type: 'deleteRows', sheetId, sheetName, at, count });
export const insCols = (at: number, count = 1, sheetId = S1, sheetName = 'Sheet1'): SheetOp => ({ type: 'insertCols', sheetId, sheetName, at, count });
export const delCols = (at: number, count = 1, sheetId = S1, sheetName = 'Sheet1'): SheetOp => ({ type: 'deleteCols', sheetId, sheetName, at, count });
export const colWidth = (col: number, width: number | null, sheetId = S1): SheetOp => ({ type: 'setColWidth', sheetId, col, width });

/** The cell at `(r, c)` of a sheet, or undefined. */
export function cellAt(wb: Workbook, sheetId: string, r: number, c: number): Cell | undefined {
  return wb.sheets.find((s) => s.id === sheetId)?.cells[String(r)]?.[String(c)];
}

/** A workbook as plain JSON, so `toEqual` compares values only (the model uses null prototypes). */
export function plain(wb: Workbook): unknown {
  return JSON.parse(JSON.stringify(wb)) as unknown;
}

export function expectSame(a: Workbook, b: Workbook): void {
  expect(plain(a)).toEqual(plain(b));
}

// --- the server -------------------------------------------------------------------------------

/** One committed batch (LLD Part 2 §8.4 journal entry). */
export interface Entry {
  /** The head before the batch. */
  f: number;
  /** The head after it. */
  r: number;
  c: ClientId;
  q: number;
  /** Whether the `ack` carries `committed` (Part 1 §6 R6). */
  x: boolean;
  o: SheetOp[];
}

export class FakeSheetServer {
  wb: Workbook;
  rev: number;
  epoch: Epoch = newEpoch();
  readonly history: Entry[] = [];
  /** The workbook at every rev that ended a batch, so a test can see the confirmed state of a client. */
  readonly snapshots = new Map<number, Workbook>();
  /** Revs below this are trimmed: a submit based on them is answered with `resync`. */
  floorRev: number;
  readonly #lastSeq = new Map<ClientId, number>();
  readonly #out = new Map<ClientId, ServerMessage[]>();
  readonly #connected = new Set<ClientId>();
  /** Submissions received while `holdInbox` is set, not yet processed. */
  readonly inbox: { from: ClientId; msg: SubmitMsg }[] = [];
  holdInbox = false;
  /** Answer the next N submissions with `QUEUE_FULL`. */
  queueFull = 0;
  /** Answer the next submission with this error. */
  rejectNext: ErrorCode | null = null;
  /** Drop the last op of the next batch after rebasing (forces a `committed` mismatch). */
  dropLastOfNext = false;
  /** Every submission processed, in order. */
  readonly received: SubmitMsg[] = [];

  constructor(wb: Workbook = baseWorkbook(), rev = 0) {
    this.wb = wb;
    this.rev = rev;
    this.floorRev = rev;
    this.snapshots.set(rev, wb);
  }

  connect(id: ClientId): void {
    this.#connected.add(id);
    if (!this.#out.has(id)) this.#out.set(id, []);
  }

  disconnect(id: ClientId): void {
    this.#connected.delete(id);
    this.#out.set(id, []);
  }

  /** The messages waiting for `id`. */
  queue(id: ClientId): ServerMessage[] {
    return this.#out.get(id) ?? [];
  }

  /** Removes and returns the first `n` messages waiting for `id` (all by default). */
  take(id: ClientId, n = Infinity): ServerMessage[] {
    const q = this.queue(id);
    return q.splice(0, Math.min(n, q.length));
  }

  #push(id: ClientId, m: ServerMessage): void {
    if (this.#connected.has(id)) this.queue(id).push(m);
  }

  receive(from: ClientId, msg: SubmitMsg): void {
    if (this.holdInbox) this.inbox.push({ from, msg });
    else this.#process(from, msg);
  }

  /** Processes every held submission, in arrival order. */
  processInbox(): void {
    for (const { from, msg } of this.inbox.splice(0)) this.#process(from, msg);
  }

  /** Processes the oldest held submission. */
  processOne(): void {
    const next = this.inbox.shift();
    if (next !== undefined) this.#process(next.from, next.msg);
  }

  /** `hello { resume: { rev } }` with the current epoch (LLD Part 1 §6 R11, §0 R-8). */
  resume(id: ClientId, rev: number): void {
    this.connect(id);
    for (const e of this.history) {
      if (e.f < rev) continue;
      if (e.c === id) this.#push(id, { type: 'ack', clientSeq: e.q, rev: e.r, ...(e.x ? { committed: e.o } : {}) });
      else if (e.o.length > 0) this.#push(id, { type: 'remote', fromRev: e.f, ops: e.o, clientId: e.c });
    }
  }

  /** Commits ops directly, as another client would (no ack to anyone we track). */
  commitFrom(id: ClientId, ops: SheetOp[]): void {
    const seq = (this.#lastSeq.get(id) ?? 0) + 1;
    this.#process(id, { type: 'submit', clientId: id, clientSeq: seq, epoch: this.epoch, baseRev: this.rev, ops });
  }

  /** A restart: a new epoch, with the rev and history kept (C-5). Every client is disconnected. */
  restart(): void {
    this.epoch = newEpoch();
    for (const id of [...this.#connected]) this.disconnect(id);
  }

  #process(from: ClientId, msg: SubmitMsg): void {
    this.received.push(msg);
    const err = (code: ErrorCode, retryable: boolean): void =>
      this.#push(from, { type: 'error', code, retryable, message: code, clientSeq: msg.clientSeq });
    if (this.queueFull > 0) {
      this.queueFull--;
      return err('QUEUE_FULL', true);
    }
    if (this.rejectNext !== null) {
      const code = this.rejectNext;
      this.rejectNext = null;
      return err(code, false);
    }
    if (msg.clientSeq <= (this.#lastSeq.get(from) ?? 0)) {
      const h = this.history.find((e) => e.c === from && e.q === msg.clientSeq);
      if (h === undefined) return this.#push(from, { type: 'resync', reason: 'history-unavailable' });
      return this.#push(from, { type: 'ack', clientSeq: h.q, rev: h.r, ...(h.x ? { committed: h.o } : {}) });
    }
    if (msg.baseRev > this.rev || msg.baseRev < this.floorRev) {
      return this.#push(from, { type: 'resync', reason: 'history-unavailable' });
    }
    const ops = SheetOtType.validateOps(msg.ops);
    const over = this.history.filter((e) => e.f >= msg.baseRev).flatMap((e) => e.o);
    let rebased = over.length > 0 ? SheetOtType.rebase(ops, over) : ops;
    let forced = 0;
    if (this.dropLastOfNext) {
      this.dropLastOfNext = false;
      rebased = rebased.slice(0, -1);
      forced = 1;
    }
    const r = SheetOtType.apply(this.wb, rebased);
    const e: Entry = {
      f: this.rev,
      r: this.rev + r.applied.length,
      c: from,
      q: msg.clientSeq,
      x: over.length > 0 || r.dropped + forced > 0,
      o: r.applied,
    };
    this.wb = r.snapshot;
    this.rev = e.r;
    this.snapshots.set(e.r, r.snapshot);
    this.history.push(e);
    this.#lastSeq.set(from, msg.clientSeq);
    this.#push(from, { type: 'ack', clientSeq: e.q, rev: e.r, ...(e.x ? { committed: e.o } : {}) });
    if (e.o.length > 0) {
      for (const id of this.#connected) {
        if (id !== from) this.#push(id, { type: 'remote', fromRev: e.f, ops: e.o, clientId: from });
      }
    }
  }
}

/** Lets queued microtasks (the client's coalesced flush) run. */
export async function tick(): Promise<void> {
  for (let i = 0; i < 5; i++) await Promise.resolve();
}

// --- the bridge -------------------------------------------------------------------------------

/** What the fake bridge calls a selection: one cell. */
export interface Sel {
  sheetId: string;
  row: number;
  col: number;
}

/** A stand-in for `mapSelection` of §8: rows and columns shift through structural ops on the selected sheet. */
export function mapSel(sel: Sel, ops: readonly SheetOp[]): Sel {
  let { row, col } = sel;
  for (const op of ops) {
    if (op.type === 'insertRows' && op.sheetId === sel.sheetId && row >= op.at) row += op.count;
    else if (op.type === 'insertCols' && op.sheetId === sel.sheetId && col >= op.at) col += op.count;
    else if (op.type === 'deleteRows' && op.sheetId === sel.sheetId && row >= op.at) row = Math.max(op.at, row - op.count);
    else if (op.type === 'deleteCols' && op.sheetId === sel.sheetId && col >= op.at) col = Math.max(op.at, col - op.count);
  }
  return { sheetId: sel.sheetId, row, col };
}

/**
 * A `SheetBridge` that records its calls in order and keeps a model of what Univer shows:
 * `univer` follows `applyRemote`, `applyLocalReplay` and the user's edits, and `reconcileSheets`
 * repairs it from the client's shadow.
 */
export class FakeBridge implements SheetBridge<Sel> {
  univer: Workbook;
  selection: Sel = { sheetId: S1, row: 0, col: 0 };
  /** The last `setReadOnly`, or null when never called since the unit was created. */
  readOnly: boolean | null = null;
  /** Every call, in order: `capture`, `applyRemote`, `restore`, `replay`, `reconcile`, `readOnly`. */
  readonly calls: string[] = [];
  readonly remote: SheetOp[][] = [];
  readonly replays: SheetOp[][] = [];
  readonly reconciled: string[][] = [];
  readonly restored: Sel[] = [];
  /** Set by the harness: the client's shadow, which `reconcileSheets` copies. */
  shadowOf: () => Workbook = () => this.univer;

  constructor(wb: Workbook) {
    this.univer = wb;
  }

  /** A new Univer unit, as the session creates at `load-done`. */
  reset(wb: Workbook): void {
    this.univer = wb;
    this.readOnly = null;
  }

  captureSelection(): Sel {
    this.calls.push('capture');
    return this.selection;
  }

  restoreSelection(sel: Sel): void {
    this.calls.push('restore');
    this.restored.push(sel);
    this.selection = sel;
  }

  applyRemote(ops: readonly SheetOp[]): void {
    this.calls.push('applyRemote');
    this.remote.push([...ops]);
    this.univer = SheetOtType.apply(this.univer, [...ops]).snapshot;
  }

  applyLocalReplay(ops: readonly SheetOp[]): void {
    this.calls.push('replay');
    this.replays.push([...ops]);
    this.univer = SheetOtType.apply(this.univer, [...ops]).snapshot;
  }

  reconcileSheets(sheetIds: readonly string[]): void {
    this.calls.push('reconcile');
    this.reconciled.push([...sheetIds]);
    this.univer = this.shadowOf();
  }

  setReadOnly(readOnly: boolean): void {
    this.calls.push('readOnly');
    this.readOnly = readOnly;
  }
}

// --- the client harness -----------------------------------------------------------------------

export interface HarnessOptions {
  readOnly?: boolean;
  maxBatchOps?: number;
}

/** One client: a `SheetSyncClient`, a fake bridge and recorders. */
export class SheetTestClient {
  readonly id: ClientId = newClientId();
  readonly client: SheetSyncClient<Sel>;
  readonly bridge: FakeBridge;
  readOnly: boolean;
  /** Whether `send` reaches the server. */
  online = true;
  readonly sent: SubmitMsg[] = [];
  readonly syncs: SyncEvent[] = [];
  readonly notices: RestoreNotice[] = [];
  readonly errors: ErrorCode[] = [];
  readonly reloads: { reason: SheetReloadReason; discard: boolean }[] = [];
  readonly activity: SyncActivity[] = [];
  /** What `exportOrphans` returned when the client asked for a reload. */
  orphansAtReload: SheetOrphans | null = null;
  #loaded: Workbook;

  constructor(
    readonly server: FakeSheetServer,
    opts: HarnessOptions = {},
  ) {
    this.readOnly = opts.readOnly ?? false;
    this.#loaded = server.wb;
    this.bridge = new FakeBridge(server.wb);
    this.client = new SheetSyncClient<Sel>({
      bridge: () => this.bridge,
      workbook: () => this.#loaded,
      mapSelection: mapSel,
      clientId: this.id,
      send: (m) => {
        this.sent.push(m);
        if (this.online) this.server.receive(this.id, m);
        return this.online;
      },
      emit: (e) => this.syncs.push(e),
      reload: (reason, discard) => {
        this.reloads.push({ reason, discard });
        // Like the session: orphans are taken at once, unless discarded.
        this.orphansAtReload = discard ? null : this.client.exportOrphans();
      },
      notify: (n) => this.notices.push(n),
      onError: (code) => this.errors.push(code),
      activity: (a) => this.activity.push(a),
      random: () => 0.5,
      ...(opts.maxBatchOps !== undefined ? { maxBatchOps: opts.maxBatchOps } : {}),
    });
    this.bridge.shadowOf = () => this.client.shadow;
    server.connect(this.id);
    this.client.start({ epoch: server.epoch, rev: server.rev, readOnly: this.readOnly });
  }

  /** Shows a loaded workbook in a fresh Univer unit, as the binding does at `load-done`. */
  show(wb: Workbook): void {
    this.#loaded = wb;
    this.bridge.reset(wb);
  }

  get shadow(): Workbook {
    return this.client.shadow;
  }

  /** What Univer shows. */
  get univer(): Workbook {
    return this.bridge.univer;
  }

  /** Unconfirmed ops, in flight plus buffered (the last `sync` event). */
  get pending(): number {
    return this.syncs.at(-1)?.pendingCount ?? 0;
  }

  /**
   * A user edit: Univer shows the ops, the bridge reports them with `onLocalOps`, and the
   * coalesced flush runs. Several ops in one call are one group, as `UniverBridge` reports.
   */
  async edit(...ops: SheetOp[]): Promise<void> {
    this.bridge.univer = SheetOtType.apply(this.bridge.univer, ops).snapshot;
    this.client.onLocalOps(ops);
    await tick();
  }

  /**
   * Delivers up to `n` waiting server messages, routing them like the session does, and runs
   * {@link expectConsistent} after each one unless `check` is false.
   */
  async deliver(n = Infinity, check = true): Promise<void> {
    for (const m of this.server.take(this.id, n)) {
      if (m.type === 'remote') this.client.onRemote(m);
      else if (m.type === 'ack') this.client.onAck(m);
      else if (m.type === 'error' && m.clientSeq !== undefined) this.client.onSubmitError(m);
      await tick();
      if (check) this.expectConsistent();
    }
  }

  /**
   * The invariants that hold after every delivery with no reload pending:
   * - the shadow is exactly what Univer shows;
   * - the shadow is the server's workbook at the client's confirmed rev, plus the unconfirmed ops.
   */
  expectConsistent(): void {
    expectSame(this.shadow, this.univer);
    const info = this.client.resumeInfo();
    const confirmed = info === null ? undefined : this.server.snapshots.get(info.rev);
    if (confirmed === undefined) return;
    const orphans = this.client.exportOrphans();
    // A rescue in flight is not in the shadow: the editor is locked and the shadow is confirmed.
    const unconfirmed = orphans === null || orphans.rescueSent ? [] : [...orphans.pending];
    expectSame(this.shadow, SheetOtType.apply(confirmed, unconfirmed).snapshot);
  }

  /** The socket drops (§6.1). */
  disconnect(): void {
    this.online = false;
    this.server.disconnect(this.id);
    this.client.onDisconnected();
  }

  /** Reconnects with `hello { resume }` (§6.1): the server replays, then the client resends. */
  async resume(): Promise<void> {
    const info = this.client.resumeInfo();
    if (info === null) throw new Error('not started');
    this.online = true;
    this.server.resume(this.id, info.rev);
    this.client.onReconnected();
    await tick();
  }

  /**
   * A full reload like the session's (§3, §6.2): exports orphans, shows the server's current
   * workbook in a fresh unit, starts, then restores the orphans.
   */
  async reload(opts: { readOnly?: boolean; orphans?: SheetOrphans | null } = {}): Promise<SheetOrphans | null> {
    const orphans = opts.orphans !== undefined ? opts.orphans : this.client.exportOrphans();
    this.client.onDisconnected();
    this.readOnly = opts.readOnly ?? this.readOnly;
    this.online = true;
    this.server.connect(this.id);
    this.server.take(this.id);
    this.show(this.server.wb);
    this.client.start({ epoch: this.server.epoch, rev: this.server.rev, readOnly: this.readOnly });
    this.client.restoreOrphans(orphans, { epoch: this.server.epoch, rev: this.server.rev });
    await tick();
    return orphans;
  }

  destroy(): void {
    this.client.destroy();
  }
}

/** Delivers to every client until no messages are left. */
export async function settle(...clients: SheetTestClient[]): Promise<void> {
  for (let round = 0; round < 50; round++) {
    if (clients.every((c) => c.server.queue(c.id).length === 0)) return;
    for (const c of clients) await c.deliver();
  }
  throw new Error('did not settle');
}
