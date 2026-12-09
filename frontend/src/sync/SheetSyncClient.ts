/**
 * `SheetSyncClient`: the client side of CL-6 for spreadsheets (LLD Part 3 §8, §6, HLD §13).
 *
 * The same Jupiter state machine as `TextSyncClient`, applied to `SheetOp`s, with no inverses
 * (sheet inverse ops are V6, B2):
 * - **One batch in flight:** local ops wait in `buffer` until the batch on the wire is
 *   acknowledged. A batch holds at most {@link DEFAULT_MAX_BATCH_OPS} ops.
 * - **Transform:** every `remote` is rebased over the in-flight ops, then over the buffer, with
 *   `xformSheetOps` from `@open-docex/shared/sheet` (Part 1 §9.5, §0.5 S-55). That is the
 *   function behind `SheetOtType.rebase`, so the in-flight ops as held here equal the server's
 *   `ack.committed` (contract C-6). The client's ops are later in FIFO order, so they win the
 *   same cell (HLD §8.3).
 * - **Shadow:** `shadow` is the confirmed workbook plus the in-flight ops plus the buffer, kept
 *   with `SheetOtType.apply`, the function the server uses. It is what Univer should show.
 * - **Resume and rescue** (§6.1, §6.2, §0 PO-16, R-8): the in-flight envelope is resent after a
 *   resume; across a reload, unconfirmed ops are carried as {@link SheetOrphans} and either
 *   replayed locally or sent as a rescue that the server rebases.
 * - **Read-only** (§0 L-15): a document that turns read-only with unconfirmed ops discards them
 *   with `labels.restore.discarded`. A read-only client never sends `submit`.
 *
 * It talks to Univer only through a {@link SheetBridge}; the real bridge is `UniverBridge`
 * (§12). It implements the session's {@link SessionSync} port (§0 S-35).
 *
 * @module
 */
import type { ErrorCode } from '@open-docex/shared/errors';
import type { ClientId, Epoch } from '@open-docex/shared/ids';
import type { AckMsg, ErrorMsg, RemoteMsg, SubmitEnvelope, SubmitMsg } from '@open-docex/shared/protocol';
import { SheetOtType, xformSheetOps } from '@open-docex/shared/sheet';
import type { SheetOp, Workbook } from '@open-docex/shared/sheet';
import { policyFor } from '../errors/policy.js';
import type { SyncEvent } from '../events.js';
import { fullJitter, type RandomSource } from '../net/backoff.js';
import type { ReadOnlyReason, SessionSync } from '../session/ports.js';
import {
  SUBMIT_RETRY_BASE_MS,
  SUBMIT_RETRY_MAX_MS,
  type ReloadReason,
  type RestoreNotice,
  type SyncActivity,
} from './types.js';

/** LLD Part 3 §8: at most 100 ops per batch (LLD choice). */
export const DEFAULT_MAX_BATCH_OPS = 100;

/** The reload reasons of `TextSyncClient`, plus the one only a sheet can have (§8). */
export type SheetReloadReason =
  | ReloadReason
  /** An `ack.committed` that differs from the in-flight ops as held here: it violates C-6. */
  | 'sheet-commit-mismatch';

/**
 * What `SheetSyncClient` needs from Univer (LLD Part 3 §8, §12.3–§12.5). The real implementation
 * is `UniverBridge` (V2-05). `Sel` is whatever the bridge uses to describe the selection; the
 * client only passes it from `captureSelection` through `SheetSyncDeps.mapSelection` to
 * `restoreSelection`.
 *
 * The client keeps {@link SheetSyncClient.shadow} up to date **before** it calls
 * `applyRemote`, `applyLocalReplay` or `reconcileSheets`, so the bridge may read styles and
 * formulas from it (§12.4).
 */
export interface SheetBridge<Sel = unknown> {
  /** The current selection, taken before remote ops are applied (§12.5). */
  captureSelection(): Sel;
  /** Puts the selection back after remote ops. Univer does not move it on `fromCollab` mutations. */
  restoreSelection(sel: Sel): void;
  /**
   * Applies remote ops to Univer as `fromCollab` mutations, so they are not captured as local
   * changes (§12.4). These are the ops of the shadow's last update: `R2` of §8.
   */
  applyRemote(ops: readonly SheetOp[]): void;
  /**
   * Rescue `N == R` (§8, §6.2): applies orphaned local ops to Univer as `fromCollab` mutations
   * so they are not captured twice. The client puts them back into its buffer.
   */
  applyLocalReplay(ops: readonly SheetOp[]): void;
  /**
   * The slow repair path (§12.4): rewrites the named sheets in Univer from the shadow. Called
   * when Univer showed something the model rejected.
   */
  reconcileSheets(sheetIds: readonly string[]): void;
  /**
   * Locks or unlocks editing in Univer (§12.1 "Read-only and view mode", §12.6 backstop). Called
   * with `true` for a view session, for unsupported content, for a server read-only notice and
   * while a rescue is in flight (`restoring`, §6.2), and with `false` otherwise.
   */
  setReadOnly(readOnly: boolean): void;
}

/** What `SheetSyncClient` needs from its binding (LLD Part 3 §8, as `TextSyncDeps` for §7.1). */
export interface SheetSyncDeps<Sel = unknown> {
  /** The Univer bridge. Called only after `start`, when the unit exists. */
  bridge(): SheetBridge<Sel>;
  /** The workbook the binding showed at `load-done`. Read by `start`; it becomes the shadow. */
  workbook(): Workbook;
  /** Maps a captured selection through remote ops (§12.5 `mapRangeThroughOp`, `mapSelection` of §8). */
  mapSelection(sel: Sel, ops: readonly SheetOp[]): Sel;
  /** Sends a submission. False when no socket is open; the client keeps its state and resends. */
  send(m: SubmitMsg<SheetOp>): boolean;
  readonly clientId: ClientId;
  /** The `sync` event (`BindingContext.emitSync`). */
  emit(e: SyncEvent): void;
  /** Reloads the document; `discard` drops unconfirmed changes (`BindingContext.reload`). */
  reload(reason: SheetReloadReason, discard: boolean): void;
  /** Shows a `labels.restore` notice (LLD Part 3 §6.2 `notify`). */
  notify(n: RestoreNotice): void;
  /**
   * Reports an error the client found itself, with no `ErrorMsg` behind it (LLD Part 3 §6.2
   * `onError`): `SESSION_RESYNC_REQUIRED` when some changes could not be restored.
   */
  onError(code: ErrorCode): void;
  /** Called when the {@link SyncActivity} changes. */
  activity?(a: SyncActivity): void;
  /** The most ops in one batch. Default {@link DEFAULT_MAX_BATCH_OPS}. */
  readonly maxBatchOps?: number;
  /** The jitter source for the `QUEUE_FULL` retry. Default `Math.random`. */
  readonly random?: RandomSource;
}

/**
 * Unconfirmed ops carried across a reload (LLD Part 3 §6.2): the session takes them from
 * `exportOrphans` and gives them back to `restoreOrphans` after the next load.
 */
export interface SheetOrphans {
  /** The epoch the ops were made in (`E0`). */
  readonly epoch: string;
  /** The confirmed rev `R` that `pending` is based on. */
  readonly baseRev: number;
  /** The `clientSeq` of the batch that was in flight, if any (`s`). */
  readonly inflightSeq?: number;
  /** How many of `pending` were in that batch. */
  readonly inflightCount: number;
  /** In-flight ops then buffered ops, in current local form, all based on `baseRev` (`P`). */
  readonly pending: readonly SheetOp[];
  /**
   * True when these ops were already sent as a rescue that got no answer before the reload.
   * The next load does not try again (§0 PO-16; see `SheetSyncClient.restoreOrphans`).
   */
  readonly rescueSent: boolean;
}

/** The canonical `SubmitMsg` for an envelope (LLD Part 3 §6). */
function toSubmitMsg(env: SubmitEnvelope<SheetOp>): SubmitMsg<SheetOp> {
  return {
    type: 'submit',
    clientId: env.clientId,
    clientSeq: env.clientSeq,
    epoch: env.epoch,
    baseRev: env.baseRev,
    ops: env.ops,
  };
}

/** An envelope on the wire, resent unchanged after `QUEUE_FULL` or a resume (dedupe-safe, CL-12). */
interface Sent {
  readonly clientSeq: number;
  readonly sent: SubmitEnvelope<SheetOp>;
  /** `QUEUE_FULL` answers so far: the backoff attempt. */
  attempts: number;
}

/** The batch in flight (§8): `ops` is its current local form, after the remotes rebased over it. */
interface Inflight extends Sent {
  ops: SheetOp[];
}

/** A rescue in flight (§6.2): orphans sent with their old `baseRev` for the server to rebase. */
interface Rescue extends Sent {
  /** `P`: the ops sent, based on `baseRev`. */
  readonly ops: readonly SheetOp[];
  readonly baseRev: number;
  /** `N`: the rev of the load that started the rescue. An ack at or below it is a duplicate. */
  readonly loadRev: number;
  /** How many of `ops` were the batch in flight before the reload. */
  readonly inflightCount: number;
}

/** Checks untrusted ops with the shared validator. Null when they are not a non-empty list of valid ops. */
function parseOps(ops: readonly unknown[]): SheetOp[] | null {
  try {
    return SheetOtType.validateOps(ops);
  } catch {
    return null;
  }
}

/** The id of the sheet an op acts on, or null for an op that names none (`defineStyle`). */
function sheetIdOf(op: SheetOp): string | null {
  switch (op.type) {
    case 'addSheet':
      return op.sheet.id;
    case 'defineStyle':
      return null;
    default:
      return op.sheetId;
  }
}

/** The distinct sheet ids that `ops` act on, in order of first use (the argument of `reconcileSheets`). */
function sheetsOf(ops: readonly SheetOp[]): string[] {
  const ids = new Set<string>();
  for (const op of ops) {
    const id = sheetIdOf(op);
    if (id !== null) ids.add(id);
  }
  return [...ids];
}

/**
 * The ops `applySheetOps` dropped. It reports a count, and its `applied` list is the input
 * without the dropped ops, in order and by identity.
 */
function droppedOps(ops: readonly SheetOp[], applied: readonly SheetOp[]): SheetOp[] {
  const out: SheetOp[] = [];
  let next = 0;
  for (const op of ops) {
    if (applied[next] === op) next++;
    else out.push(op);
  }
  return out;
}

/** Keys of `o` whose value is not `undefined`: JSON drops the others on the wire. */
function definedKeys(o: object): string[] {
  return Object.keys(o).filter((k) => (o as Record<string, unknown>)[k] !== undefined);
}

/**
 * Structural equality of two JSON values that ignores key order, because JSON key order is not
 * guaranteed after the server serialised an op (LLD Part 3 §7.3 "Deep equality"). A key whose
 * value is `undefined` counts as absent, as it does on the wire.
 */
function jsonEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    return a.every((x, i) => jsonEqual(x, b[i]));
  }
  const ka = definedKeys(a);
  const kb = definedKeys(b);
  if (ka.length !== kb.length) return false;
  return ka.every(
    (k) =>
      Object.prototype.hasOwnProperty.call(b, k) && jsonEqual((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]),
  );
}

/** The sheet sync client (LLD Part 3 §8). One per mount; it survives reloads. */
export class SheetSyncClient<Sel = unknown> implements SessionSync<SheetOrphans> {
  readonly #deps: SheetSyncDeps<Sel>;
  readonly #maxBatch: number;
  #started = false;
  #destroyed = false;
  #epoch = '';
  #confirmedRev = 0;
  /** `clientSeq` starts at 1 per `clientId` and only goes up, across reloads (R9). */
  #nextSeq = 1;
  #connected = false;
  #inflight: Inflight | null = null;
  #buffer: SheetOp[] = [];
  #shadow: Workbook = { sheets: [], styles: Object.create(null) as Workbook['styles'] };
  #rescue: Rescue | null = null;
  #retryTimer: ReturnType<typeof setTimeout> | null = null;
  #flushQueued = false;
  /** Read-only from outside: view access, unsupported content or the server. */
  #baseReadOnly = false;
  /** What the bridge was last told, or null when it has not been told since `start`. */
  #bridgeReadOnly: boolean | null = null;
  #activity: SyncActivity = 'idle';
  #lastSync: SyncEvent | null = null;
  /**
   * The remote ops applied since `start`, until `restoreOrphans` runs. The session applies the
   * remotes buffered during the load first, so orphans replayed locally must be rebased over them.
   */
  #sinceStart: SheetOp[] | null = null;

  constructor(deps: SheetSyncDeps<Sel>) {
    this.#deps = deps;
    this.#maxBatch = Math.max(1, deps.maxBatchOps ?? DEFAULT_MAX_BATCH_OPS);
  }

  /**
   * The confirmed workbook plus the in-flight ops plus the buffer: exactly what Univer should
   * show. The bridge reads styles and formulas from it (§12.4, §12.3). Never mutate it.
   */
  get shadow(): Workbook {
    return this.#shadow;
  }

  /**
   * Starts (or restarts, after a reload) from a loaded workbook. The binding has already shown
   * the snapshot, so nothing is pending. The socket is open.
   */
  start(p: { epoch: string; rev: number; readOnly: boolean }): void {
    if (this.#destroyed) return;
    this.#clearRetry();
    this.#started = true;
    this.#epoch = p.epoch;
    this.#confirmedRev = p.rev;
    this.#connected = true;
    this.#inflight = null;
    this.#buffer = [];
    this.#rescue = null;
    this.#shadow = this.#deps.workbook();
    this.#baseReadOnly = p.readOnly;
    this.#sinceStart = [];
    this.#bridgeReadOnly = null;
    this.#syncReadOnly();
    this.#setActivity('idle');
    this.#emitSync();
  }

  /**
   * Local ops from `UniverBridge`, already visible in Univer (§8). They apply to the shadow and
   * join the buffer. An op the model rejects was shown by Univer anyway, so the bridge is asked
   * to repair those sheets. While read-only nothing is accepted: Univer is repaired too.
   */
  onLocalOps(ops: readonly SheetOp[]): void {
    if (!this.#started || this.#destroyed || ops.length === 0) return;
    const bridge = this.#bridge();
    if (this.#readOnlyNow()) return bridge.reconcileSheets(sheetsOf(ops));
    const r = SheetOtType.apply(this.#shadow, [...ops]);
    this.#shadow = r.snapshot;
    if (r.dropped > 0) bridge.reconcileSheets(sheetsOf(droppedOps(ops, r.applied)));
    this.#buffer.push(...r.applied);
    this.#scheduleFlush();
  }

  /** Another client's committed ops, or (defensively, R-8) our own replayed (§8, §7.3). */
  onRemote(m: RemoteMsg): void {
    if (!this.#started || this.#destroyed) return;
    const end = m.fromRev + m.ops.length;
    if (end <= this.#confirmedRev) return; // overlap after a resume
    if (m.fromRev !== this.#confirmedRev) return this.#reload('gap', false);
    if (m.clientId === this.#deps.clientId) {
      if (this.#rescue !== null) return this.#finishRescue(m.ops, end);
      return this.#inflight !== null ? this.#confirm(m.ops, end) : this.#reload('own-without-inflight', false);
    }
    const remote = parseOps(m.ops);
    if (remote === null) return this.#reload('bad-step', false);
    if (!this.#integrate(remote, 'remote-apply')) return;
    this.#confirmedRev = end;
    this.#sinceStart?.push(...remote);
    this.#emitSync();
  }

  /** The server committed one of our batches (§8). Acks we have nothing in flight for are ignored (C-4). */
  onAck(m: AckMsg): void {
    if (!this.#started || this.#destroyed) return;
    if (this.#rescue !== null && m.clientSeq === this.#rescue.clientSeq) return this.#rescueAck(m);
    if (this.#inflight === null || m.clientSeq !== this.#inflight.clientSeq) return;
    this.#confirm(m.committed, m.rev);
  }

  /** An `ErrorMsg` with `clientSeq`: applies the §16 policy to the batch it answers. */
  onSubmitError(m: ErrorMsg): void {
    if (!this.#started || this.#destroyed || m.clientSeq === undefined) return;
    if (this.#rescue !== null && m.clientSeq === this.#rescue.clientSeq) return this.#rescueFailed(m);
    const inflight = this.#inflight;
    if (inflight === null || m.clientSeq !== inflight.clientSeq) return;
    switch (policyFor({ code: m.code, retryable: m.retryable, clientSeq: m.clientSeq }, 'live')) {
      case 'retry-submit':
        this.#setActivity('busy');
        return this.#scheduleRetry(inflight);
      case 'reload':
        return this.#reload(m.code, false);
      case 'discard-reload':
        if (this.#pendingCount() > 0) this.#deps.notify('discarded');
        return this.#reload(m.code, true);
      default:
        // Connection-level (reconnect, terminal): the server closes the socket and the session
        // decides. The batch stays in flight and is resent after a resume.
        return;
    }
  }

  /** The socket closed. In-flight and buffered ops are kept; their fate is unknown (§6.1). */
  onDisconnected(): void {
    this.#connected = false;
    this.#clearRetry();
    this.#setActivity(this.#rescue !== null ? 'restoring' : 'idle');
  }

  /** Called right after `hello { resume }`: resends the original envelope, or flushes (§6.1). */
  onReconnected(): void {
    if (!this.#started || this.#destroyed) return;
    this.#connected = true;
    if (this.#baseReadOnly) return;
    if (this.#rescue !== null) this.#send(this.#rescue.sent);
    else if (this.#inflight !== null) this.#send(this.#inflight.sent);
    else this.#flush();
  }

  /**
   * Switches read-only on or off. Turning it on with unconfirmed ops discards them with the
   * `restore.discarded` notice and reloads (§0 L-15). Turning it off flushes.
   */
  setReadOnly(ro: boolean, reason: ReadOnlyReason): void {
    void reason; // The bridge only needs on/off; the session shows the reason.
    if (!this.#started || this.#destroyed) return;
    this.#baseReadOnly = ro;
    this.#syncReadOnly();
    if (!ro) return this.#flush();
    if (this.#pendingCount() === 0) return;
    this.#clearRetry();
    this.#inflight = null;
    this.#buffer = [];
    this.#rescue = null;
    this.#setActivity('idle');
    this.#emitSync();
    this.#deps.notify('discarded');
    this.#reload('read-only', true);
  }

  /**
   * Captures unconfirmed ops before a reload (§6.2): `P` is the in-flight ops followed by the
   * buffer, all based on the confirmed rev. A rescue that got no answer is exported as is,
   * marked `rescueSent`. Null when nothing is unconfirmed.
   */
  exportOrphans(): SheetOrphans | null {
    if (!this.#started || this.#destroyed) return null;
    const rescue = this.#rescue;
    if (rescue !== null) {
      return {
        epoch: this.#epoch,
        baseRev: rescue.baseRev,
        inflightSeq: rescue.clientSeq,
        inflightCount: rescue.inflightCount,
        pending: rescue.ops,
        rescueSent: true,
      };
    }
    const inflight = this.#inflight;
    const pending = [...(inflight?.ops ?? []), ...this.#buffer];
    if (pending.length === 0) return null;
    return {
      epoch: this.#epoch,
      baseRev: this.#confirmedRev,
      ...(inflight !== null ? { inflightSeq: inflight.clientSeq } : {}),
      inflightCount: inflight !== null ? inflight.ops.length : 0,
      pending,
      rescueSent: false,
    };
  }

  /**
   * Restores orphans after `load-done { rev: N }` (§6.2, §0 PO-16, L-15):
   * - read-only document: they are discarded with `restore.discarded`;
   * - `N == R`: nothing was committed after their base, so they are replayed locally (rebased
   *   over the remotes applied since `start`, dropping ops that no longer apply) through
   *   `bridge.applyLocalReplay`, and become buffered ops that `flush` sends with a fresh
   *   `clientSeq`;
   * - `N > R`: they are sent as a rescue with `baseRev: R`, reusing the in-flight `clientSeq`
   *   so a batch committed before the restart is deduplicated, and the editor is read-only
   *   (`restoring`) until the answer;
   * - a rescue that already went unanswered, or `N < R`: the server cannot rebase them, so
   *   they are dropped with `restore.partialLoss` and `SESSION_RESYNC_REQUIRED` (PO-16).
   */
  restoreOrphans(o: SheetOrphans | null, load: { epoch: string; rev: number }): void {
    const sinceStart = this.#sinceStart ?? [];
    this.#sinceStart = null;
    if (!this.#started || this.#destroyed || o === null || o.pending.length === 0) return;
    if (this.#baseReadOnly) return this.#deps.notify('discarded');
    const n = load.rev;
    const r = o.baseRev;
    if (n === r) {
      const pending = [...o.pending];
      return this.#replayLocal(sinceStart.length > 0 ? xformSheetOps(pending, sinceStart)[0] : pending);
    }
    if (o.rescueSent || n < r) {
      this.#deps.notify('partialLoss');
      this.#deps.onError('SESSION_RESYNC_REQUIRED');
      return;
    }
    const clientSeq = o.inflightSeq ?? this.#nextSeq++;
    const sent: SubmitEnvelope<SheetOp> = {
      clientId: this.#deps.clientId,
      clientSeq,
      epoch: load.epoch as Epoch,
      baseRev: r,
      ops: [...o.pending],
    };
    this.#rescue = { clientSeq, sent, attempts: 0, ops: o.pending, baseRev: r, loadRev: n, inflightCount: o.inflightCount };
    this.#syncReadOnly();
    this.#setActivity('restoring');
    this.#emitSync();
    if (this.#connected) this.#send(sent);
  }

  /** `{ epoch, rev: confirmedRev }` for `hello.resume`, or null before the first load. */
  resumeInfo(): { epoch: string; rev: number } | null {
    if (!this.#started || this.#destroyed) return null;
    return { epoch: this.#epoch, rev: this.#confirmedRev };
  }

  /** Stops timers and drops the network state. Idempotent. */
  destroy(): void {
    this.#destroyed = true;
    this.#connected = false;
    this.#clearRetry();
    this.#inflight = null;
    this.#buffer = [];
    this.#rescue = null;
    this.#sinceStart = null;
  }

  // --- internals ------------------------------------------------------------------------------

  #bridge(): SheetBridge<Sel> {
    return this.#deps.bridge();
  }

  /** Same-tick local ops share one flush (§8 `scheduleFlush`). */
  #scheduleFlush(): void {
    if (this.#flushQueued || this.#destroyed) return;
    this.#flushQueued = true;
    queueMicrotask(() => {
      this.#flushQueued = false;
      if (!this.#destroyed) this.#flush();
    });
  }

  /** Sends the next batch when connected, idle and editable and something is buffered (§8, §7.3). */
  #flush(): void {
    if (!this.#started || this.#destroyed) return;
    if (this.#connected && this.#inflight === null && this.#rescue === null && !this.#baseReadOnly && this.#buffer.length > 0) {
      const ops = this.#buffer.splice(0, this.#maxBatch);
      const sent: SubmitEnvelope<SheetOp> = {
        clientId: this.#deps.clientId,
        clientSeq: this.#nextSeq++,
        epoch: this.#epoch as Epoch,
        baseRev: this.#confirmedRev,
        ops: [...ops],
      };
      this.#inflight = { clientSeq: sent.clientSeq, sent, ops, attempts: 0 };
      this.#send(sent);
    }
    // Also reports buffered ops while offline or waiting, so `pendingCount` is never stale (L-14).
    this.#emitSync();
  }

  /**
   * Rebases `remote` (committed on the server, based on the confirmed state) over the in-flight
   * ops and then the buffer, and shows the result (§8):
   *
   * ```
   * [I′, R1] ← xformSheetOps(inflight?.ops ?? [], R)    // ours are later: they win the same cell
   * [B′, R2] ← xformSheetOps(buffer, R1)
   * ```
   *
   * R2 applies to the shadow, to Univer (`fromCollab`) and, through `mapSelection`, to the
   * selection. Per Part 1 §9.5, an `apply` that drops an op of R2 is a state-dependent corner
   * where the transform cannot be trusted: nothing changes and a reload is requested.
   *
   * @returns false when a reload was requested and the state is unchanged.
   */
  #integrate(remote: SheetOp[], reason: 'remote-apply' | 'rescue-apply'): boolean {
    const inflight = this.#inflight;
    const [i1, r1] = xformSheetOps(inflight?.ops ?? [], remote);
    const [b1, r2] = xformSheetOps(this.#buffer, r1);
    const r = SheetOtType.apply(this.#shadow, r2);
    if (r.dropped > 0) {
      this.#reload(reason, false);
      return false;
    }
    // The shadow is updated before the bridge is called: the bridge reads styles and formulas
    // from it (§12.4).
    const before = this.#shadow;
    this.#shadow = r.snapshot;
    if (r2.length > 0) {
      const bridge = this.#bridge();
      try {
        const sel = bridge.captureSelection();
        bridge.applyRemote(r2);
        bridge.restoreSelection(this.#deps.mapSelection(sel, r2));
      } catch {
        // Univer could not show it: the state stays as it was and the document reloads.
        this.#shadow = before;
        this.#reload(reason, false);
        return false;
      }
    }
    if (inflight !== null) inflight.ops = i1;
    this.#buffer = b1;
    return true;
  }

  /**
   * Confirms the in-flight batch at `rev` (§8). `committed` is the server's version of it, or
   * absent when the server changed nothing. It must equal the in-flight ops as held here
   * (contract C-6); a difference means the client and server have diverged: reload.
   */
  #confirm(committed: readonly unknown[] | undefined, rev: number): void {
    const inflight = this.#inflight as Inflight;
    const n = committed !== undefined ? committed.length : inflight.ops.length;
    if (rev !== this.#confirmedRev + n) return this.#reload('ack-rev', false);
    if (committed !== undefined && !jsonEqual(committed, inflight.ops)) return this.#reload('sheet-commit-mismatch', false);
    this.#confirmedRev = rev;
    this.#inflight = null;
    this.#clearRetry();
    this.#setActivity('idle');
    this.#emitSync();
    this.#flush();
  }

  /** Replays orphans on the shadow and in Univer, as local buffered ops (§8 rescue `N == R`). */
  #replayLocal(ops: readonly SheetOp[]): void {
    const r = SheetOtType.apply(this.#shadow, [...ops]);
    if (r.applied.length === 0) return;
    this.#shadow = r.snapshot;
    this.#bridge().applyLocalReplay(r.applied);
    this.#buffer.push(...r.applied);
    this.#scheduleFlush();
  }

  /** The answer to a rescue (§6.2). */
  #rescueAck(m: AckMsg): void {
    const rescue = this.#rescue as Rescue;
    if (m.rev <= rescue.loadRev) {
      // A duplicate: the in-flight batch was committed before the restart and is in the
      // snapshot. Anything buffered after it is lost.
      if (rescue.ops.length > rescue.inflightCount) {
        this.#deps.notify('partialLoss');
        this.#deps.onError('SESSION_RESYNC_REQUIRED');
      }
      return this.#endRescue();
    }
    this.#finishRescue(m.committed ?? rescue.ops, m.rev);
  }

  /** Applies the server's version of a committed rescue as confirmed, not pending (§6.2). */
  #finishRescue(committed: readonly unknown[], rev: number): void {
    // The rescue is answered either way: on a reload below, the new load contains it.
    this.#rescue = null;
    if (rev !== this.#confirmedRev + committed.length) {
      this.#endRescue(false);
      return this.#reload('ack-rev', false);
    }
    let ops: SheetOp[] = [];
    if (committed.length > 0) {
      const parsed = parseOps(committed);
      if (parsed === null) {
        this.#endRescue(false);
        return this.#reload('bad-step', false);
      }
      ops = parsed;
    }
    if (ops.length > 0 && !this.#integrate(ops, 'rescue-apply')) return this.#endRescue(false);
    this.#confirmedRev = rev;
    this.#endRescue();
  }

  /**
   * A submit error for the rescue (§6.2). `QUEUE_FULL` retries it like any batch, and a
   * connection-level error keeps it for the resend after a resume. Any other error means the
   * server will not apply it: `restore.lost`, then the code's own policy.
   */
  #rescueFailed(m: ErrorMsg): void {
    const rescue = this.#rescue as Rescue;
    const policy = policyFor({ code: m.code, retryable: m.retryable, clientSeq: rescue.clientSeq }, 'live');
    if (policy === 'retry-submit') return this.#scheduleRetry(rescue);
    if (policy !== 'reload' && policy !== 'discard-reload') return;
    this.#rescue = null;
    this.#deps.notify('lost');
    this.#endRescue(false);
    this.#reload(m.code, policy === 'discard-reload');
  }

  /** Leaves rescue mode: editable again (unless read-only from outside), then flushes. */
  #endRescue(flush = true): void {
    this.#rescue = null;
    this.#clearRetry();
    this.#syncReadOnly();
    this.#setActivity('idle');
    this.#emitSync();
    if (flush) this.#flush();
  }

  /** Resends `target`'s original envelope after full-jitter backoff (§7.3, LLD choice). */
  #scheduleRetry(target: Sent): void {
    target.attempts++;
    this.#clearRetry();
    const delay = fullJitter(SUBMIT_RETRY_BASE_MS, SUBMIT_RETRY_MAX_MS, target.attempts, this.#deps.random);
    this.#retryTimer = setTimeout(() => {
      this.#retryTimer = null;
      const current = this.#rescue ?? this.#inflight;
      if (this.#connected && current === target && !this.#destroyed) this.#send(target.sent);
    }, delay);
  }

  #clearRetry(): void {
    if (this.#retryTimer !== null) clearTimeout(this.#retryTimer);
    this.#retryTimer = null;
  }

  /** Sends an envelope. A read-only client never submits (HLD §13): a violation is a bug. */
  #send(env: SubmitEnvelope<SheetOp>): void {
    if (this.#baseReadOnly) throw new Error('SheetSyncClient: submit while read-only.');
    this.#deps.send(toSubmitMsg(env));
  }

  #reload(reason: SheetReloadReason, discard: boolean): void {
    this.#deps.reload(reason, discard);
  }

  /** Read-only from outside, or restoring: local edits are not accepted (§6.2, §7.3). */
  #readOnlyNow(): boolean {
    return this.#baseReadOnly || this.#rescue !== null;
  }

  /** Tells the bridge to lock or unlock editing when that changed (a fresh `start` always tells it). */
  #syncReadOnly(): void {
    const want = this.#readOnlyNow();
    if (this.#bridgeReadOnly === want) return;
    this.#bridgeReadOnly = want;
    this.#bridge().setReadOnly(want);
  }

  /** Unconfirmed ops: in flight, buffered, and a rescue on the wire. */
  #pendingCount(): number {
    return (this.#inflight?.ops.length ?? 0) + this.#buffer.length + (this.#rescue?.ops.length ?? 0);
  }

  /** Emits `sync` when the pending count or the confirmed rev changed. */
  #emitSync(): void {
    if (!this.#started || this.#destroyed) return;
    const e: SyncEvent = { pendingCount: this.#pendingCount(), confirmedRev: this.#confirmedRev };
    const last = this.#lastSync;
    if (last !== null && last.pendingCount === e.pendingCount && last.confirmedRev === e.confirmedRev) return;
    this.#lastSync = e;
    this.#deps.emit(e);
  }

  #setActivity(a: SyncActivity): void {
    if (this.#activity === a) return;
    this.#activity = a;
    this.#deps.activity?.(a);
  }
}
