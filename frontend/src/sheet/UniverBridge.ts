/**
 * `UniverBridge`: the real `SheetBridge` (LLD Part 3 §8, §12). It connects a running Univer to the
 * sheet sync client:
 *
 * - **Local edits** (§12.3): it listens to Univer's command events, groups the mutations of one
 *   top-level command ({@link GroupTracker}), turns the group into `SheetOp`s ({@link buildLocalOps}),
 *   and hands them to `onLocalOps`. After a structural op it runs `reconcileDerived`.
 * - **Remote ops** (§12.4): `applyRemote` and `applyLocalReplay` apply ops as `fromCollab`
 *   mutations, with `applyingRemote` set so nothing Univer runs in response is captured.
 * - **Selection** (§12.5): `captureSelection` and `restoreSelection`, because Univer does not move
 *   the selection on `fromCollab` mutations (S1 F8). An open cell editor on a cell a remote op deletes is closed.
 * - **Blocking** (§12.6): menus are hidden by `univerSetup`; here the command cancel, the
 *   mutation backstop, the undo and redo cancel and `setReadOnly` are installed.
 *
 * It is created once for a mount and survives reloads: each load attaches a new unit.
 *
 * @module
 */
import {
  CanceledError,
  CommandType,
  ICommandService,
  IUniverInstanceService,
  ThemeService,
  UniverInstanceType,
  type IDisposable,
  type Injector,
  type Univer,
  type Workbook as UniverWorkbook,
} from '@univerjs/core';
import type { FUniver } from '@univerjs/core/facade';
import { SelectionMoveType, SheetsSelectionsService } from '@univerjs/sheets';
import type { SheetOp, Workbook } from '@open-docex/shared/sheet';
import type { SheetBridge } from '../sync/SheetSyncClient.js';
import { applyRemoteOps, type ExecuteFn } from './apply.js';
import {
  isBlockedCommand,
  isNotLocalEdit,
  isUndoRedo,
  MAPPED_MUTATION_IDS,
  shouldCancelMutation,
  unitIdOf,
} from './blocked.js';
import { buildLocalOps, GroupTracker, StyleBook, type CapturedMutation, type GroupTrackerOptions } from './capture.js';
import { EDITOR_DEFAULT_TEXT_COLOUR, normaliseColour } from './mapping.js';
import { reconcileDerived, reconcileSheets, type ReconcileEnv } from './reconcile.js';
import { editedCellDeleted, NO_SELECTION, type SheetSelection } from './selectionMap.js';
import { workbookReader, type WorkbookReader } from './univerPorts.js';

/** The cell editor of Univer's UI, as far as the bridge needs it (§12.5). Absent in a headless Univer. */
export interface EditorProbe {
  /** The cell the cell editor is open on, or null when it is closed. */
  openCell(): { sheetId: string; row: number; col: number } | null;
  /** Closes the editor without committing: `sheet.operation.set-cell-edit-visible` with Escape (S1 C19). */
  close(): void;
}

/** What {@link UniverBridge} needs. */
export interface UniverBridgeDeps {
  readonly univer: Univer;
  readonly api: FUniver;
  /** For new style ids (`${clientId}-${n}`). */
  readonly clientId: string;
  /** The sync client's shadow: the model, which Univer should show. */
  readonly shadow: () => Workbook;
  /** `SheetSyncClient.onLocalOps`. */
  readonly onLocalOps: (ops: readonly SheetOp[]) => void;
  readonly editor?: EditorProbe;
  /** Test seams of the command grouping. */
  readonly tracker?: GroupTrackerOptions;
}

const ROW_COUNT_MUTATION = 'sheet.mutation.set-worksheet-row-count';
const COL_COUNT_MUTATION = 'sheet.mutation.set-worksheet-column-count';

/** The ops' sheets, in order of first use. */
function sheetsOf(ops: readonly SheetOp[]): string[] {
  const ids: string[] = [];
  for (const op of ops) {
    const id = op.type === 'addSheet' ? op.sheet.id : op.type === 'defineStyle' ? null : op.sheetId;
    if (id !== null && !ids.includes(id)) ids.push(id);
  }
  return ids;
}

/** The real {@link SheetBridge}. */
export class UniverBridge implements SheetBridge<SheetSelection> {
  readonly #deps: UniverBridgeDeps;
  readonly #injector: Injector;
  readonly #commands: ICommandService;
  readonly #styles: StyleBook;
  readonly #tracker: GroupTracker;
  readonly #disposables: IDisposable[] = [];
  #unitId: string | null = null;
  #applyingRemote = false;
  #readOnly = false;
  #defaultColour = EDITOR_DEFAULT_TEXT_COLOUR;
  #disposed = false;

  constructor(deps: UniverBridgeDeps) {
    this.#deps = deps;
    this.#injector = deps.univer.__getInjector();
    this.#commands = this.#injector.get(ICommandService);
    this.#styles = new StyleBook(deps.clientId);
    this.#tracker = new GroupTracker((group) => this.#onGroup(group), deps.tracker);
    this.#install();
  }

  /** The unit the bridge is attached to, or null. */
  get unitId(): string | null {
    return this.#unitId;
  }

  /** True while remote ops are being applied (nothing is captured then). */
  get applyingRemote(): boolean {
    return this.#applyingRemote;
  }

  /**
   * Attaches the bridge to a freshly created unit (a load): the style index is rebuilt from the
   * loaded workbook and the editing lock is applied to it.
   */
  attach(unitId: string, loaded: Workbook): void {
    this.#unitId = unitId;
    this.#styles.rebuild(loaded.styles);
    this.#tracker.reset();
    this.#defaultColour = this.#editorDefaultColour();
    this.#applyEditable();
  }

  /** Detaches before the unit is disposed (a reload). */
  detach(): void {
    this.#unitId = null;
    this.#tracker.reset();
  }

  /** Removes every listener. The bridge cannot be used afterwards. */
  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    this.#unitId = null;
    this.#tracker.reset();
    for (const d of this.#disposables.splice(0)) d.dispose();
  }

  // --- SheetBridge ---------------------------------------------------------------------------

  captureSelection(): SheetSelection {
    const unitId = this.#unitId;
    if (unitId === null) return NO_SELECTION;
    const service = this.#injector.get(SheetsSelectionsService);
    const param = service.currentSelectionParam;
    if (param === null || param === undefined || param.unitId !== unitId) return NO_SELECTION;
    const ws = this.#workbook()?.getSheetBySheetId(param.sheetId);
    if (ws === null || ws === undefined) return NO_SELECTION;
    const selections = service.getCurrentSelections().map((s) => ({
      range: { ...s.range },
      primary: s.primary === null || s.primary === undefined ? null : { ...s.primary },
      style: s.style,
    }));
    return { sheetId: param.sheetId, rowCount: ws.getRowCount(), colCount: ws.getColumnCount(), selections };
  }

  restoreSelection(sel: SheetSelection): void {
    const unitId = this.#unitId;
    if (unitId === null || sel.sheetId === null || sel.selections.length === 0) return;
    if (this.#workbook()?.getSheetBySheetId(sel.sheetId) == null) return;
    const service = this.#injector.get(SheetsSelectionsService);
    service.setSelections(
      unitId,
      sel.sheetId,
      sel.selections.map((s) => ({ range: s.range, primary: s.primary, style: s.style as never })),
      SelectionMoveType.MOVE_END,
    );
  }

  applyRemote(ops: readonly SheetOp[]): void {
    const unitId = this.#requireUnit();
    this.#closeEditorIfDeleted(ops);
    this.#withRemote(() => {
      const r = applyRemoteOps(ops, {
        unitId,
        shadow: this.#deps.shadow(),
        univer: this.#reader(),
        styles: this.#styles,
        execute: this.#execute,
      });
      if (r.structural) reconcileDerived(this.#reconcileEnv(unitId), r.sheetIds);
    });
  }

  applyLocalReplay(ops: readonly SheetOp[]): void {
    this.applyRemote(ops);
  }

  reconcileSheets(sheetIds: readonly string[]): void {
    const unitId = this.#requireUnit();
    this.#withRemote(() => reconcileSheets(this.#reconcileEnv(unitId), sheetIds));
  }

  setReadOnly(readOnly: boolean): void {
    this.#readOnly = readOnly;
    this.#applyEditable();
  }

  // --- internals -----------------------------------------------------------------------------

  #requireUnit(): string {
    if (this.#unitId === null) throw new Error('UniverBridge: no unit is attached.');
    return this.#unitId;
  }

  #workbook(): UniverWorkbook | null {
    const id = this.#unitId;
    if (id === null) return null;
    return this.#injector.get(IUniverInstanceService).getUnit<UniverWorkbook>(id, UniverInstanceType.UNIVER_SHEET) ?? null;
  }

  #reader(): WorkbookReader {
    const wb = this.#workbook();
    if (wb === null) throw new Error('UniverBridge: the unit is gone.');
    return workbookReader(wb);
  }

  #reconcileEnv(unitId: string): ReconcileEnv {
    return { unitId, shadow: this.#deps.shadow(), univer: this.#reader(), execute: this.#execute };
  }

  /** Runs `fn` with `applyingRemote` set, so the events it causes are not captured. */
  #withRemote(fn: () => void): void {
    const was = this.#applyingRemote;
    this.#applyingRemote = true;
    try {
      fn();
    } finally {
      this.#applyingRemote = was;
    }
  }

  /** Runs a mutation synchronously (§12.4); a mutation or operation, never a command. */
  readonly #execute: ExecuteFn = (id, params, options) => this.#commands.syncExecuteCommand(id, params, options);

  /** `setEditable` on the unit (L7); the backstop covers what it does not (S1). */
  #applyEditable(): void {
    if (this.#unitId === null) return;
    const wb = this.#deps.api.getActiveWorkbook();
    wb?.setEditable(!this.#readOnly);
  }

  #editorDefaultColour(): string {
    try {
      const rgb = this.#injector.get(ThemeService).getColorFromTheme('gray.900');
      return normaliseColour({ rgb }) ?? EDITOR_DEFAULT_TEXT_COLOUR;
    } catch {
      return EDITOR_DEFAULT_TEXT_COLOUR;
    }
  }

  /** Closes the cell editor when a remote op deletes its cell (§12.5). */
  #closeEditorIfDeleted(ops: readonly SheetOp[]): void {
    const editor = this.#deps.editor;
    const open = editor?.openCell();
    if (editor === undefined || open === null || open === undefined) return;
    if (editedCellDeleted({ sheetId: open.sheetId, row: open.row, col: open.col }, ops)) editor.close();
  }

  /** A closed group of local mutations (§12.3). */
  #onGroup(group: CapturedMutation[]): void {
    const unitId = this.#unitId;
    if (unitId === null || this.#applyingRemote) return;
    const wb = this.#workbook();
    if (wb === null) return;
    let built: ReturnType<typeof buildLocalOps>;
    try {
      built = buildLocalOps(group, {
        shadow: this.#deps.shadow(),
        univer: workbookReader(wb),
        styles: this.#styles,
        editorDefaultColour: this.#defaultColour,
      });
    } catch {
      // Univer holds something the bridge cannot read as ops: show the model again.
      const ids = [...new Set(group.map((m) => m.params.subUnitId).filter((id): id is string => typeof id === 'string'))];
      this.#withRemote(() => reconcileSheets(this.#reconcileEnv(unitId), ids));
      return;
    }
    const { ops, structural } = built;
    if (ops.length === 0) return;
    this.#deps.onLocalOps(ops);
    if (structural) this.#withRemote(() => reconcileDerived(this.#reconcileEnv(unitId), sheetsOf(ops)));
  }

  /** Whether `info` is a local mutation on this unit that the capture maps (§12.3). */
  #isCaptured(e: { id: string; type: CommandType; params?: unknown; options?: Parameters<typeof isNotLocalEdit>[0] }): boolean {
    return (
      e.type === CommandType.MUTATION &&
      this.#unitId !== null &&
      MAPPED_MUTATION_IDS.has(e.id) &&
      unitIdOf(e.params) === this.#unitId &&
      !isNotLocalEdit(e.options)
    );
  }

  /** Whether a mutation would lower the row or column count: Univer keeps the cells below, so it is cancelled (§12.3, S1). */
  #isCountDecrease(id: string, params: unknown): boolean {
    if (id !== ROW_COUNT_MUTATION && id !== COL_COUNT_MUTATION) return false;
    if (typeof params !== 'object' || params === null) return false;
    const p = params as { subUnitId?: unknown; rowCount?: unknown; columnCount?: unknown };
    const ws = typeof p.subUnitId === 'string' ? this.#workbook()?.getSheetBySheetId(p.subUnitId) : null;
    if (ws === null || ws === undefined) return false;
    return id === ROW_COUNT_MUTATION
      ? typeof p.rowCount === 'number' && p.rowCount < ws.getRowCount()
      : typeof p.columnCount === 'number' && p.columnCount < ws.getColumnCount();
  }

  #install(): void {
    const { api } = this.#deps;
    const d = this.#disposables;
    // Layer 2 (§12.6.2) and the start of a group (§12.3).
    d.push(
      api.addEvent(api.Event.BeforeCommandExecute, (e) => {
        if (isBlockedCommand(e.id)) {
          e.cancel = true;
          return;
        }
        if (e.type === CommandType.COMMAND && !this.#applyingRemote) this.#tracker.commandStarted(e.id);
      }),
      // Capture (§12.3).
      api.addEvent(api.Event.CommandExecuted, (e) => {
        if (this.#applyingRemote) return;
        if (e.type === CommandType.COMMAND) this.#tracker.commandEnded(e.id);
        else if (this.#isCaptured(e)) this.#tracker.mutation({ id: e.id, params: (e.params ?? {}) as Record<string, unknown> });
      }),
      // Layer 4 (§12.6.4): undo and redo, on the facade's own events too.
      api.addEvent(api.Event.BeforeUndo, (e) => {
        e.cancel = true;
      }),
      api.addEvent(api.Event.BeforeRedo, (e) => {
        e.cancel = true;
      }),
      // Layers 3 and 4: the service-level backstop (§12.6.3).
      this.#commands.beforeCommandExecuted((info, options) => {
        if (isUndoRedo(info.id)) throw new CanceledError();
        if (info.type !== CommandType.MUTATION || this.#unitId === null) return;
        if (!isNotLocalEdit(options) && unitIdOf(info.params) === this.#unitId && this.#isCountDecrease(info.id, info.params)) {
          throw new CanceledError();
        }
        if (shouldCancelMutation(info, options, this.#unitId, this.#readOnly)) throw new CanceledError();
      }),
    );
  }
}
