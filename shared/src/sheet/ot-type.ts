/**
 * `SheetOtType`: the OT Strategy for spreadsheets (LLD Part 1 §9.6, §7, §0 S-21). Snapshots
 * are {@link Workbook}s and ops are {@link SheetOp}s.
 */
import type { OtType } from '../ot/index.js';
import { applySheetOps } from './apply.js';
import { assembleSheet, chunkSheet } from './chunk.js';
import type { SheetChunkData } from './chunk.js';
import type { Workbook } from './model.js';
import type { SheetOp } from './ops.js';
import { xformSheetOps } from './transform.js';
import { validateSheetOps, validateWorkbook } from './validate.js';

/** The OT Strategy for sheets, plus the client's `transform(remote, pending)` (HLD §13). */
export const SheetOtType: OtType<Workbook, SheetOp, SheetChunkData> & {
  /**
   * Rebases a client's pending ops over remote ops that were committed first. `pending` is the
   * later list, because the server has not committed it yet. Returns the remote ops to apply
   * after the pending ones, and the pending ops to send on.
   */
  transform(remote: SheetOp[], pending: SheetOp[]): { remote: SheetOp[]; pending: SheetOp[] };
} = Object.freeze({
  kind: 'sheet' as const,
  apply: applySheetOps,
  /** `ops` are later than `over`. */
  rebase: (ops: SheetOp[], over: SheetOp[]): SheetOp[] => xformSheetOps(ops, over)[0],
  validateOps: validateSheetOps,
  /** A workbook is already JSON-safe. */
  serializeSnapshot: (wb: Workbook): unknown => wb,
  deserializeSnapshot: validateWorkbook,
  chunk: chunkSheet,
  assemble: assembleSheet,
  transform: (remote: SheetOp[], pending: SheetOp[]): { remote: SheetOp[]; pending: SheetOp[] } => {
    const [p, r] = xformSheetOps(pending, remote);
    return { remote: r, pending: p };
  },
});
