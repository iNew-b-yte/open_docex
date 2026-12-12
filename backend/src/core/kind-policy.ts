/**
 * Kind policies: what differs between text and sheet documents inside the Core (LLD Part 2
 * §8.3): the text policy (V1) and the sheet policy (V2).
 *
 * @module
 */
import { newRandomId } from '@open-docex/shared/ids';
import type { ChunkLimits, OtType } from '@open-docex/shared/ot';
import type { DocKind } from '@open-docex/shared/protocol';
import { orderKeyBetween, SheetOtType, supersededValues } from '@open-docex/shared/sheet';
import type { SheetOp, Workbook } from '@open-docex/shared/sheet';
import { parseTextOps, rebaseStepsOnDoc, TextOtType, textSchema } from '@open-docex/shared/text';
import type { PageSettings, TextOp, TextSnapshot } from '@open-docex/shared/text';
import type { SupersededCell } from '../api/events.js';
import { engineError } from '../errors/engine-error.js';

/** The result of {@link KindPolicy.rebaseApply}. */
export interface RebaseApplyResult<S, O> {
  snapshot: S;
  /** The applied ops, as stored and broadcast. */
  applied: O[];
  /**
   * Ops dropped by the rebase or by apply. When `over` is not empty the count is a lower bound,
   * because a rebase can also split an op in two; the instance reads it as `dropped > 0` next to
   * `over.length > 0` only.
   */
  dropped: number;
  /**
   * Kinds with {@link KindPolicy.supersededOf} (sheets): the cells the applied ops overwrote, in
   * op order (LLD Part 2 §15). Absent for the other kinds.
   */
  superseded?: SupersededCell[];
}

/** Per-kind behaviour of a {@link DocumentInstance}. */
export interface KindPolicy<S, O> {
  kind: DocKind;
  ot: OtType<S, O, unknown>;
  /** Text uses `textBlocks` and `maxBytes`; sheets use `sheetRows` and `maxBytes`. */
  chunkLimits: ChunkLimits;
  /** A new, empty document. */
  emptySnapshot(): S;
  /** Asset IDs the ops refer to. Text: image `assetId`s inside inserted slices and `attr` steps. */
  assetRefs(ops: readonly O[]): string[];
  /**
   * V2 (§8.3, §15): the cells `op` would overwrite in `before`, with their current content.
   * Present for sheets only. The instance never calls it directly: the sheet policy's
   * `rebaseApply` calls it once per op, on the state the op applies to.
   */
  supersededOf?(before: S, op: O): SupersededCell[];
  /**
   * Rebases validated `ops` over the committed `over` and applies the result to `model` (the
   * head). Pure: never mutates its inputs. Text uses `rebaseStepsOnDoc` (§0 R-6).
   */
  rebaseApply(model: S, ops: O[], over: O[]): RebaseApplyResult<S, O>;
}

/** The generic `rebaseApply`: `ot.rebase` then `ot.apply`, as in the §8.4 pseudocode. */
export function genericRebaseApply<S, O>(ot: OtType<S, O, unknown>, model: S, ops: O[], over: O[]): RebaseApplyResult<S, O> {
  const rebased = over.length > 0 ? ot.rebase(ops, over) : ops;
  const r = ot.apply(model, rebased);
  return { snapshot: r.snapshot, applied: r.applied, dropped: r.dropped + (ops.length - rebased.length) };
}

/**
 * `rebaseApply` for kinds that report superseded values (LLD Part 2 §8.4 step 5, §15): `ot.rebase`,
 * then the ops are applied **one at a time**, and before each one `supersededOf` reads the cells it
 * overwrites from the state the earlier ops of the batch left. A later op of the same batch therefore
 * reports the earlier op's value. An op that `apply` drops is not applied, so its cells are not
 * reported. Pure: `ot.apply` never mutates its inputs (N11).
 */
export function supersedingRebaseApply<S, O>(
  ot: OtType<S, O, unknown>,
  supersededOf: (before: S, op: O) => SupersededCell[],
  model: S,
  ops: O[],
  over: O[],
): RebaseApplyResult<S, O> & { superseded: SupersededCell[] } {
  const rebased = over.length > 0 ? ot.rebase(ops, over) : ops;
  let working = model;
  const applied: O[] = [];
  const superseded: SupersededCell[] = [];
  let dropped = 0;
  for (const op of rebased) {
    const cells = supersededOf(working, op);
    const r = ot.apply(working, [op]);
    dropped += r.dropped;
    if (r.applied.length === 0) continue;
    working = r.snapshot;
    for (const a of r.applied) applied.push(a);
    for (const c of cells) superseded.push(c);
  }
  return { snapshot: working, applied, dropped: dropped + Math.max(0, ops.length - rebased.length), superseded };
}

function collectAssetIds(x: unknown, out: Set<string>): void {
  if (Array.isArray(x)) {
    for (const v of x) collectAssetIds(v, out);
    return;
  }
  if (typeof x !== 'object' || x === null) return;
  const o = x as Record<string, unknown>;
  if (o['type'] === 'image') {
    const attrs = o['attrs'] as Record<string, unknown> | undefined;
    const id = attrs?.['assetId'];
    if (typeof id === 'string') out.add(id);
  }
  if (o['content'] !== undefined) collectAssetIds(o['content'], out);
}

/** Image asset IDs referenced by text ops. */
export function textAssetRefs(ops: readonly TextOp[]): string[] {
  const out = new Set<string>();
  for (const op of ops) {
    if (op.stepType === 'attr' && op['attr'] === 'assetId' && typeof op['value'] === 'string') out.add(op['value']);
    const slice = op['slice'] as { content?: unknown } | undefined;
    if (slice?.content !== undefined) collectAssetIds(slice.content, out);
  }
  return [...out];
}

/**
 * Builds the text policy with the configured chunk limits and the blank-document page
 * settings (`WorkerConfig.blankDocument.page`, PO-26).
 */
export function textKindPolicy(chunkLimits: ChunkLimits, blankPage: PageSettings): KindPolicy<TextSnapshot, TextOp> {
  return {
    kind: 'text',
    ot: TextOtType,
    chunkLimits,
    emptySnapshot(): TextSnapshot {
      const { size, orientation, margins } = blankPage;
      const doc = textSchema.topNodeType.createAndFill({ size, orientation, margins });
      if (doc === null) throw new Error('The text schema cannot create an empty document.');
      return doc;
    },
    assetRefs: textAssetRefs,
    rebaseApply(model, ops, over) {
      const steps = parseTextOps(ops);
      const r = rebaseStepsOnDoc(steps, parseTextOps(over), model);
      return {
        snapshot: r.doc,
        applied: r.steps.map((s) => s.toJSON() as TextOp),
        dropped: steps.length - r.steps.length,
      };
    },
  };
}

/**
 * What a blank spreadsheet holds (LLD Part 2 §2.6 `documents.create`, HLD §10.6): one empty sheet.
 * Nothing in the BRD, HLD or LLD says what these three values are (PO-26 and R-20 cover text page
 * settings only), so no default is built in: see {@link sheetKindPolicy}.
 */
export interface BlankSheet {
  /** The sheet's name: 1–31 characters (Part 1 §9.3). */
  name: string;
  /** 1 to 1 048 576. */
  rowCount: number;
  /** 1 to 16 384. */
  colCount: number;
}

/**
 * `supersededOf` of the sheet policy (§15): for a `setCells` op, one entry per cell it names, with
 * the cell as it is in `before` (`null` when empty). Any other op, and a `setCells` that `apply`
 * would drop, supersedes nothing. Built on the shared `supersededValues`, whose
 * `{ sheetId, r, c, before }` becomes `{ sheetId, row, col, previous }`.
 */
export function sheetSupersededOf(before: Workbook, op: SheetOp): SupersededCell[] {
  if (op.type !== 'setCells') return [];
  return supersededValues(before, op).map((v) => ({ sheetId: v.sheetId, row: v.r, col: v.c, previous: v.before }));
}

/**
 * Builds the sheet policy (V2, LLD Part 2 §8.3). It has no assets, and its `rebaseApply` applies a
 * batch one op at a time to capture superseded values ({@link supersedingRebaseApply}).
 *
 * @param chunkLimits the configured limits; a sheet chunk uses `sheetRows` and `maxBytes`.
 * @param blank what `emptySnapshot()` builds. It is optional, because the blank workbook is not
 *   defined yet (see {@link BlankSheet}); loading and editing never call `emptySnapshot()`. Without
 *   it, `emptySnapshot()` throws `CONFIG_INVALID`.
 */
export function sheetKindPolicy(chunkLimits: ChunkLimits, blank?: BlankSheet): KindPolicy<Workbook, SheetOp> {
  return {
    kind: 'sheet',
    ot: SheetOtType,
    chunkLimits,
    emptySnapshot(): Workbook {
      if (blank === undefined) {
        throw engineError('CONFIG_INVALID', { message: 'blank spreadsheet: the sheet name and size are not defined.' });
      }
      try {
        // `deserializeSnapshot` checks the §9.3 limits and builds the null-prototype dictionaries.
        return SheetOtType.deserializeSnapshot({
          sheets: [
            {
              id: newRandomId(),
              name: blank.name,
              order: orderKeyBetween(null, null),
              rowCount: blank.rowCount,
              colCount: blank.colCount,
              cells: {},
              merges: [],
              colWidths: {},
              rowHeights: {},
              frozen: { rows: 0, cols: 0 },
            },
          ],
          styles: {},
        });
      } catch (err) {
        throw engineError('CONFIG_INVALID', { message: 'blank spreadsheet: the sheet name or size is out of range.', cause: err });
      }
    },
    assetRefs: () => [],
    supersededOf: sheetSupersededOf,
    rebaseApply: (model, ops, over) => supersedingRebaseApply(SheetOtType, sheetSupersededOf, model, ops, over),
  };
}
