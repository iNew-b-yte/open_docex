/**
 * Blocked features, the backstop and the cached-value display (LLD Part 3 §12.6; §0 L-17, PO-18,
 * PO-30; §0.5 S-54). The ids come from spike S1 (Univer 1.5.2, `docs/spikes/S1.md`).
 *
 * Blocking has four layers, each a separate export so tests can show what each one does:
 * 1. {@link hiddenMenus} hides the menu items of features the V2 model cannot represent.
 * 2. {@link isBlockedCommand}: a `BeforeCommandExecute` listener cancels those commands, and the
 *    rich-text commands of the cell editor.
 * 3. {@link shouldCancelMutation}: the backstop cancels every local mutation on the workbook's
 *    unit that is not on the allowlist, and every local mutation while read-only.
 * 4. {@link isUndoRedo}: Univer's undo and redo are cancelled (PO-18).
 *
 * @module
 */
import { BooleanNumber, CellValueType, CommandType, RedoCommand, UndoCommand, type IExecutionOptions, type Nullable } from '@univerjs/core';
import type { ICellData, ICellDataForSheetInterceptor } from '@univerjs/core';

// --- layer 1: menus ------------------------------------------------------------------------------

/** Menu ids of features the model cannot represent (§12.6.1, S1 "Menu ids"). */
export const BLOCKED_MENU_IDS: readonly string[] = Object.freeze([
  // hide and unhide rows and columns
  'sheet.command.hide-row-confirm',
  'sheet.command.set-selected-rows-visible',
  'sheet.command.hide-col-confirm',
  'sheet.command.set-selected-cols-visible',
  // tab colour, the gridline toggle, hiding and unhiding a sheet (unhide: project owner, 2026-12-13)
  'sheet.command.set-tab-color',
  'sheet.command.toggle-gridlines',
  'sheet.command.set-worksheet-hidden',
  'ui-sheet.command.show-menu-list', // the sheet tab's Unhide item (ShowMenuListCommand, sheets-ui 1.5.2)
  // style properties the model has no field for (S-59): shrink to fit and text rotation
  'sheet.command.set-shrink-to-fit',
  'sheet.command.set-text-rotation',
  // undo and redo (PO-18)
  'univer.command.undo',
  'univer.command.redo',
  // rich text in a cell
  'doc.command.set-inline-format-bold',
  'doc.command.set-inline-format-italic',
  'doc.command.set-inline-format-underline',
  'doc.command.set-inline-format-strikethrough',
  'doc.command.set-inline-format-subscript',
  'doc.command.set-inline-format-superscript',
  'doc.command.set-inline-format-fontsize',
  'doc.command.set-inline-format-font-family',
  'doc.command.set-inline-format-text-color',
  'doc.command.set-inline-format-text-background-color',
  'doc.command.set-paragraph-named-style',
  'doc.command.order-list',
  'doc.command.bullet-list',
  'doc.command.check-list',
  'doc.command.align-action',
  // not in L-17, but V2 does not map them: copy sheet (it could be mapped instead) and protection
  'sheet.command.copy-sheet',
  'sheet.contextMenu.permission',
  'sheet.command.add-range-protection-from-toolbar',
  'sheet.command.add-range-protection-from-sheet-bar',
  'sheet.command.delete-worksheet-protection-from-sheet-bar',
  'sheet.command.change-sheet-protection-from-sheet-bar',
  'sheet.command.view-sheet-permission-from-sheet-bar',
]);

/** The `menu` option of the Univer UI plugins: `{ [id]: { hidden: true } }` (§12.1, §12.6.1). */
export type HiddenMenus = Record<string, { hidden: true }>;

/**
 * The `menu` option that hides the blocked features. `extra` hides more menu ids, for the
 * sheet toolbar configuration (`ui.toolbar.sheet`, §2.1).
 */
export function hiddenMenus(extra: readonly string[] = []): HiddenMenus {
  const menus: HiddenMenus = {};
  for (const id of [...BLOCKED_MENU_IDS, ...extra]) menus[id] = { hidden: true };
  return menus;
}

// --- layer 2: commands ---------------------------------------------------------------------------

/** Commands cancelled in `BeforeCommandExecute` (§12.6.2; S1 `blocked/*`). */
export const BLOCKED_COMMAND_IDS: ReadonlySet<string> = new Set([
  // hide and unhide rows and columns
  'sheet.command.hide-row-confirm',
  'sheet.command.hide-col-confirm',
  'sheet.command.set-rows-hidden',
  'sheet.command.set-col-hidden',
  'sheet.command.set-selected-rows-visible',
  'sheet.command.set-selected-cols-visible',
  'sheet.command.set-specific-rows-visible',
  'sheet.command.set-col-visible-on-cols',
  // move rows and columns
  'sheet.command.move-rows',
  'sheet.command.move-cols',
  // tab colour, gridlines, hidden sheets
  'sheet.command.set-tab-color',
  'sheet.command.toggle-gridlines',
  'sheet.command.set-gridlines-color',
  'sheet.command.set-worksheet-hidden',
  'sheet.command.set-worksheet-show',
  // row and column styles
  'sheet.command.set-row-data',
  'sheet.command.set-col-data',
  // style properties the model has no field for (S-59): shrink to fit, text rotation, subscript, superscript
  'sheet.command.set-shrink-to-fit',
  'sheet.command.set-text-rotation',
  'sheet.command.set-range-subscript',
  'sheet.command.set-range-superscript',
  // rich text in a cell (the cell editor's own commands)
  'doc.command.order-list',
  'doc.command.bullet-list',
  'doc.command.check-list',
  'doc.command.align-action',
  'doc.command.set-paragraph-named-style',
]);

const BLOCKED_COMMAND_PREFIXES: readonly string[] = ['doc.command.set-inline-format-'];

/** Whether the command is one of the blocked features (§12.6.2). */
export function isBlockedCommand(id: string): boolean {
  return BLOCKED_COMMAND_IDS.has(id) || BLOCKED_COMMAND_PREFIXES.some((p) => id.startsWith(p));
}

// --- layer 3: the mutation backstop --------------------------------------------------------------

/** Mutations that run inside local style and row-height commands and are never mapped: display-only (§12.3). */
export const LOCAL_ONLY_MUTATION_IDS: ReadonlySet<string> = new Set([
  'sheet.mutation.set-worksheet-row-auto-height',
  'sheet.mutation.set-worksheet-row-is-auto-height',
]);

/** The mutations the bridge maps (§12.3). */
export const MAPPED_MUTATION_IDS: ReadonlySet<string> = new Set([
  'sheet.mutation.set-range-values',
  'sheet.mutation.insert-row',
  'sheet.mutation.remove-rows',
  'sheet.mutation.insert-col',
  'sheet.mutation.remove-col',
  'sheet.mutation.add-worksheet-merge',
  'sheet.mutation.remove-worksheet-merge',
  'sheet.mutation.set-worksheet-col-width',
  'sheet.mutation.set-worksheet-row-height',
  'sheet.mutation.set-frozen',
  'sheet.mutation.insert-sheet',
  'sheet.mutation.remove-sheet',
  'sheet.mutation.set-worksheet-name',
  'sheet.mutation.set-worksheet-order',
  'sheet.mutation.move-range',
  'sheet.mutation.set-worksheet-row-count',
  'sheet.mutation.set-worksheet-column-count',
  'sheet.mutation.set.numfmt',
  'sheet.mutation.remove.numfmt',
]);

/** The backstop's allowlist: the mapped mutations plus the two local-only auto-height ones (§12.6.3, S1 F2). */
export const ALLOWED_MUTATION_IDS: ReadonlySet<string> = new Set([...MAPPED_MUTATION_IDS, ...LOCAL_ONLY_MUTATION_IDS]);

/** The command id of a mutation for a frozen pane. */
export const SET_FROZEN_MUTATION_ID = 'sheet.mutation.set-frozen';

/** The parts of an `ICommandInfo` the backstop reads. */
export interface CommandInfoLike {
  readonly id: string;
  readonly type?: CommandType;
  readonly params?: unknown;
}

/** True when the options mark a mutation as remote or local-only: the bridge itself, or Univer's own derived writes. */
export const isNotLocalEdit = (options: Nullable<IExecutionOptions>): boolean =>
  options?.fromCollab === true || options?.onlyLocal === true || options?.fromChangeset === true;

/** The `params.unitId` of a command, or undefined. */
export function unitIdOf(params: unknown): string | undefined {
  if (typeof params !== 'object' || params === null) return undefined;
  const id = (params as { unitId?: unknown }).unitId;
  return typeof id === 'string' ? id : undefined;
}

/**
 * Whether the frozen pane of a `set-frozen` mutation is at the top left (§12.3, S1 F7): its
 * first scrolled row and column equal the split (or the split is 0). A freeze made with a
 * scrolled viewport sends `startRow − ySplit > 0`.
 */
export function isTopLeftFreeze(params: unknown): boolean {
  if (typeof params !== 'object' || params === null) return false;
  const p = params as { startRow?: unknown; startColumn?: unknown; xSplit?: unknown; ySplit?: unknown };
  const { startRow, startColumn, xSplit, ySplit } = p;
  if (typeof startRow !== 'number' || typeof startColumn !== 'number' || typeof xSplit !== 'number' || typeof ySplit !== 'number') return false;
  return (ySplit === 0 || startRow === ySplit) && (xSplit === 0 || startColumn === xSplit);
}

/**
 * The backstop (§12.6.3): whether a local mutation must be cancelled. It applies to
 * `MUTATION`s on the workbook's unit only (the cell editor's `doc.mutation.*` run on other
 * units and are never cancelled, S1 F2), and never to `fromCollab`, `onlyLocal` or
 * `fromChangeset` ones. It cancels a mutation that is not on the allowlist, any local
 * mutation while read-only (except the display-only auto-height ones), and a frozen pane that is not top-left.
 */
export function shouldCancelMutation(
  info: CommandInfoLike,
  options: Nullable<IExecutionOptions>,
  unitId: string,
  readOnly: boolean,
): boolean {
  if (info.type !== CommandType.MUTATION) return false;
  if (isNotLocalEdit(options)) return false;
  if (unitIdOf(info.params) !== unitId) return false;
  if (LOCAL_ONLY_MUTATION_IDS.has(info.id)) return false;
  if (readOnly) return true;
  if (!ALLOWED_MUTATION_IDS.has(info.id)) return true;
  return info.id === SET_FROZEN_MUTATION_ID && !isTopLeftFreeze(info.params);
}

// --- layer 4: undo and redo ----------------------------------------------------------------------

/** Whether the command id is Univer's undo or redo (PO-18). */
export const isUndoRedo = (id: string): boolean => id === UndoCommand.id || id === RedoCommand.id;

// --- the cached-value display (CL-16, PO-30) -----------------------------------------------------

/** The text colour of a formula that has no calculated value yet. */
export const UNCALCULATED_COLOUR = '#7a7f87';

/**
 * PO-30: a formula typed before V6 has no cached value (`{ f }` with no `v`), and Univer draws
 * such a cell empty (S1). It is shown as its formula text, in italics and grey ("not
 * calculated"). This is a display change only: the cell data is not touched, so nothing is
 * captured and the model keeps `{ f }`. It is the handler of Univer's `CELL_CONTENT`
 * interceptor, registered by `univerSetup.ts`.
 *
 * `raw` is the cell as stored; `cell` is what the chain has produced so far. A cell with a
 * cached value, a rich-text body or no formula goes through unchanged.
 */
export function uncalculatedDisplay(
  cell: Nullable<ICellDataForSheetInterceptor>,
  raw: Nullable<ICellData>,
): Nullable<ICellDataForSheetInterceptor> {
  if (raw === null || raw === undefined) return cell;
  if (typeof raw.f !== 'string' || raw.f === '') return cell;
  if (raw.v !== undefined && raw.v !== null) return cell;
  if (raw.p !== undefined && raw.p !== null) return cell;
  return {
    ...(cell ?? raw),
    v: raw.f,
    t: CellValueType.STRING,
    interceptorStyle: { ...(cell?.interceptorStyle ?? {}), it: BooleanNumber.TRUE, cl: { rgb: UNCALCULATED_COLOUR } },
  };
}
