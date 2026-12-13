/**
 * `SheetOp` → Univer mutations for remote ops (LLD Part 3 §12.4; §0.5 S-54).
 *
 * Ops are applied as **mutations**, not commands, with `{ fromCollab: true }`: a `fromCollab`
 * flag on a command is not passed to the mutations inside it (S1). The caller sets its
 * `applyingRemote` flag around {@link applyRemoteOps}, so nothing Univer runs in response is
 * captured as a local change.
 *
 * @module
 */
import { BooleanNumber, generateRandomId, mergeWorksheetSnapshotWithDefault } from '@univerjs/core';
import type { ICellData, IRange } from '@univerjs/core';
import { MarkDirtyRowAutoHeightOperation } from '@univerjs/sheets';
import type { CellPatch, SheetOp, Style, Workbook } from '@open-docex/shared/sheet';
import { freezeToUniver, ptToPx, styleToUniver, valueToUniver, formulaToUniver } from './mapping.js';
import type { StyleBook } from './capture.js';
import type { WorkbookReader } from './univerPorts.js';

/**
 * The options of a remote write of cell values. `fromCollab` marks the write as remote (§12.4). `onlyLocal` is
 * there because `sheets-formula`, which the cell editor needs (S-54), clears the cached `v` and `t` of every
 * formula cell that a `set-range-values` writes, unless the options say `onlyLocal`, `fromChangeset` or
 * `syncOnly`, or the write is style only (seen in the browser: after a remote row insert, `{ v: 5, f: A7 }`
 * became `{ f: A7 }`). A remote or derived write must keep the cached value (CL-16). Nothing else reads `onlyLocal` here: the
 * bridge sends nothing itself and has no Univer collaboration plugin. `fromChangeset` also skips that rule but changes
 * how the cell editor treats a remote write to the cell being edited (sheets-ui), so it is not used.
 */
export const VALUE_WRITE_OPTIONS = { fromCollab: true, onlyLocal: true } as const;

/** Runs a Univer command or mutation with options; returns what `syncExecuteCommand` returns. */
export type ExecuteFn = (id: string, params: object, options: { fromCollab?: boolean; onlyLocal?: boolean }) => boolean;

/** Everything {@link applyRemoteOps} needs. */
export interface ApplyEnv {
  readonly unitId: string;
  /** The model after the whole batch (the client updates it before calling the bridge). */
  readonly shadow: Workbook;
  readonly univer: WorkbookReader;
  readonly styles: StyleBook;
  readonly execute: ExecuteFn;
}

/** What {@link applyRemoteOps} did, for the derived reconcile that follows. */
export interface ApplyResult {
  /** The batch held an insert or delete of rows or columns. */
  readonly structural: boolean;
  /** The sheets the batch touched, in order of first use. */
  readonly sheetIds: string[];
}

const STRUCTURAL_OPS: ReadonlySet<SheetOp['type']> = new Set(['insertRows', 'deleteRows', 'insertCols', 'deleteCols']);

const fullRect = (startRow: number, endRow: number, startColumn: number, endColumn: number): IRange => ({ startRow, endRow, startColumn, endColumn });

/** The sheet an op acts on, or null for `defineStyle`. */
function sheetIdOf(op: SheetOp): string | null {
  if (op.type === 'addSheet') return op.sheet.id;
  if (op.type === 'defineStyle') return null;
  return op.sheetId;
}

/** The Univer `cellValue` entry for one patch: only the fields the patch names, with explicit nulls (§12.4, S1). */
export function patchToUniver(patch: CellPatch, styles: Workbook['styles']): ICellData {
  const cell: ICellData = {};
  if (patch.v !== undefined) {
    if (patch.v === null) cell.v = null;
    else {
      const value = valueToUniver(patch.v);
      cell.v = value.v;
      cell.t = value.t;
    }
    cell.p = null;
  }
  if (patch.f !== undefined) {
    cell.f = patch.f === null ? null : formulaToUniver(patch.f);
    cell.si = null;
  }
  if (patch.s !== undefined) {
    const style: Style | undefined = patch.s === null ? undefined : styles[patch.s];
    cell.s = style === undefined ? null : styleToUniver(style);
  }
  return cell;
}

/**
 * Applies remote ops to Univer (§12.4), in order. Returns what changed so the caller can run
 * `reconcileDerived`. Univer does not shift formulas, merges inside inserted rows or the freeze
 * for a remote structural mutation (S1), which is what that reconcile fixes.
 */
export function applyRemoteOps(ops: readonly SheetOp[], env: ApplyEnv): ApplyResult {
  const { unitId, shadow, univer } = env;
  const run = (id: string, params: Record<string, unknown>, options: { fromCollab?: boolean; onlyLocal?: boolean } = { fromCollab: true }): boolean =>
    env.execute(id, { unitId, ...params }, options);
  const sheetIds: string[] = [];
  const touchedRows = new Map<string, Set<number>>();
  let structural = false;

  for (const op of ops) {
    const id = sheetIdOf(op);
    if (id !== null && !sheetIds.includes(id)) sheetIds.push(id);
    if (STRUCTURAL_OPS.has(op.type)) structural = true;
    switch (op.type) {
      case 'setCells': {
        const cellValue: Record<number, Record<number, ICellData>> = {};
        const rows = touchedRows.get(op.sheetId) ?? new Set<number>();
        for (const patch of op.cells) {
          (cellValue[patch.r] ??= {})[patch.c] = patchToUniver(patch, shadow.styles);
          rows.add(patch.r);
        }
        touchedRows.set(op.sheetId, rows);
        run('sheet.mutation.set-range-values', { subUnitId: op.sheetId, cellValue, isOverrideStyle: true }, VALUE_WRITE_OPTIONS);
        break;
      }
      case 'defineStyle':
        // Styles are inlined by `setCells`; only the index learns of it.
        env.styles.note(op.styleId, op.style);
        break;
      case 'insertRows':
      case 'deleteRows': {
        const ws = univer.getSheet(op.sheetId);
        if (ws === null) break;
        run(op.type === 'insertRows' ? 'sheet.mutation.insert-row' : 'sheet.mutation.remove-rows', {
          subUnitId: op.sheetId,
          range: fullRect(op.at, op.at + op.count - 1, 0, ws.getColumnCount() - 1),
        });
        break;
      }
      case 'insertCols':
      case 'deleteCols': {
        const ws = univer.getSheet(op.sheetId);
        if (ws === null) break;
        run(op.type === 'insertCols' ? 'sheet.mutation.insert-col' : 'sheet.mutation.remove-col', {
          subUnitId: op.sheetId,
          range: fullRect(0, ws.getRowCount() - 1, op.at, op.at + op.count - 1),
        });
        break;
      }
      case 'mergeCells':
        run('sheet.mutation.add-worksheet-merge', {
          subUnitId: op.sheetId,
          ranges: [fullRect(op.range.r0, op.range.r1, op.range.c0, op.range.c1)],
        });
        break;
      case 'unmergeCells':
        run('sheet.mutation.remove-worksheet-merge', {
          subUnitId: op.sheetId,
          ranges: op.ranges.map((r) => fullRect(r.r0, r.r1, r.c0, r.c1)),
        });
        break;
      case 'setColWidth': {
        const ws = univer.getSheet(op.sheetId);
        if (ws === null) break;
        const width = op.width === null ? ws.getDefaultColumnWidth() : ptToPx(op.width);
        run('sheet.mutation.set-worksheet-col-width', {
          subUnitId: op.sheetId,
          ranges: [fullRect(0, ws.getRowCount() - 1, op.col, op.col)],
          colWidth: width,
        });
        break;
      }
      case 'setRowHeight': {
        const ws = univer.getSheet(op.sheetId);
        if (ws === null) break;
        const height = op.height === null ? ws.getDefaultRowHeight() : ptToPx(op.height);
        const ranges = [fullRect(op.row, op.row, 0, ws.getColumnCount() - 1)];
        run('sheet.mutation.set-worksheet-row-height', { subUnitId: op.sheetId, ranges, rowHeight: height });
        // `set-row-height` always runs this with the height (S1): a set height is not refit by Univer.
        run('sheet.mutation.set-worksheet-row-is-auto-height', {
          subUnitId: op.sheetId,
          ranges,
          autoHeightInfo: op.height === null ? BooleanNumber.TRUE : BooleanNumber.FALSE,
        });
        break;
      }
      case 'setFrozen':
        run('sheet.mutation.set-frozen', { subUnitId: op.sheetId, ...freezeToUniver(op.rows, op.cols) });
        break;
      case 'addSheet': {
        const index = shadow.sheets.findIndex((s) => s.id === op.sheet.id);
        run('sheet.mutation.insert-sheet', {
          index: index < 0 ? shadow.sheets.length : index,
          // The mutation adds no defaults, and a sheet without `freeze` makes it throw (S1 F4).
          sheet: mergeWorksheetSnapshotWithDefault({
            id: op.sheet.id,
            name: op.sheet.name,
            rowCount: op.sheet.rowCount,
            columnCount: op.sheet.colCount,
          }),
        });
        break;
      }
      case 'removeSheet': {
        const ws = univer.getSheet(op.sheetId);
        run('sheet.mutation.remove-sheet', { subUnitId: op.sheetId, subUnitName: ws?.getName() ?? op.name });
        break;
      }
      case 'renameSheet': {
        const ws = univer.getSheet(op.sheetId);
        run('sheet.mutation.set-worksheet-name', { subUnitId: op.sheetId, name: op.name, oldName: ws?.getName() ?? op.prevName });
        break;
      }
      case 'moveSheet': {
        const order = univer.sheetIds();
        const from = order.indexOf(op.sheetId);
        const to = shadow.sheets.findIndex((s) => s.id === op.sheetId);
        if (from < 0 || to < 0 || from === to) break;
        run('sheet.mutation.set-worksheet-order', { subUnitId: op.sheetId, fromOrder: from, toOrder: to });
        break;
      }
    }
  }

  fixSheetOrder(env);
  markAutoHeight(env, touchedRows);
  return { structural, sheetIds };
}

/**
 * Makes Univer's sheet order the model's. The index of a `moveSheet` is read from the final
 * model, so this only repairs a batch that added or moved sheets more than once. Sheets the model
 * lacks (still to be removed) are left where they are.
 */
function fixSheetOrder(env: ApplyEnv): void {
  const want = env.shadow.sheets.map((s) => s.id);
  for (let i = 0; i < want.length; i++) {
    const all = env.univer.sheetIds();
    const have = all.filter((id) => want.includes(id));
    const id = want[i];
    const here = have[i];
    if (id === undefined || here === undefined || have[i] === id || !have.includes(id)) continue;
    env.execute(
      'sheet.mutation.set-worksheet-order',
      { unitId: env.unitId, subUnitId: id, fromOrder: all.indexOf(id), toOrder: all.indexOf(here) },
      { fromCollab: true },
    );
  }
}

/**
 * Univer does not refit rows after a remote `setCells`, because its auto-height runs inside local
 * commands (S1; §0.5 S-54). So the touched rows are marked dirty locally: `onlyLocal`, never
 * sent. The auto-height service then measures them when it can and writes the heights as local-only mutations.
 */
function markAutoHeight(env: ApplyEnv, touched: ReadonlyMap<string, ReadonlySet<number>>): void {
  for (const [sheetId, rows] of touched) {
    if (rows.size === 0 || env.univer.getSheet(sheetId) === null) continue;
    const ranges = [...rows]
      .sort((a, b) => a - b)
      .map((r) => fullRect(r, r, 0, 0));
    env.execute(
      MarkDirtyRowAutoHeightOperation.id,
      { unitId: env.unitId, subUnitId: sheetId, ranges, id: generateRandomId() },
      { onlyLocal: true },
    );
  }
}
