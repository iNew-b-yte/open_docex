/**
 * Local Univer mutations → `SheetOp`s (LLD Part 3 §12.3; §0.5 S-54). The pieces:
 *
 * - {@link GroupTracker}: groups the mutations of one top-level command. The bridge keeps its own
 *   command stack, because `CommandExecuted` events are not strictly nested (S1 F3).
 * - {@link StyleBook}: finds or defines the model style for a Univer style (`styleIndex`).
 * - {@link buildLocalOps}: turns a group into ops, reading cell content from the worksheet after
 *   the group ran (read-after-apply) and comparing it with the model, so a patch carries only the
 *   fields that changed (value and formula as one field, and style: LLD §0.2 L-4).
 *
 * Nothing here needs Univer's runtime: the worksheet is read through {@link WorksheetReader}.
 *
 * @module
 */
import { SheetOtType, orderKeyBetween } from '@open-docex/shared/sheet';
import type { Cell, CellPatch, CellValue, SheetOp, Sheet, Style, Workbook } from '@open-docex/shared/sheet';
import type { ICellData } from '@univerjs/core';
import {
  canonicalJson,
  formulaFromUniver,
  isEditorDefaultStyle,
  isEmptyStyle,
  sameCellValue,
  pxToPt,
  styleKey,
  univerToStyle,
  valueFromUniver,
  EDITOR_DEFAULT_TEXT_COLOUR,
} from './mapping.js';
import { isTopLeftFreeze } from './blocked.js';
import type { WorkbookReader } from './univerPorts.js';

// --- grouping ------------------------------------------------------------------------------------

/** A captured mutation: its id and params. */
export interface CapturedMutation {
  readonly id: string;
  readonly params: Readonly<Record<string, unknown>>;
}

/** How long a group may stay open with no event before the next command closes it (LLD choice; see {@link GroupTracker}). */
export const STALE_GROUP_MS = 30_000;

/** Test seams of {@link GroupTracker}. */
export interface GroupTrackerOptions {
  now?: () => number;
  /** Runs a function soon, after the current synchronous work: `queueMicrotask`. */
  defer?: (fn: () => void) => void;
  staleMs?: number;
}

/**
 * Groups mutations per top-level command (§12.3, S1 F3). A group opens at the `Before` of a
 * `COMMAND` that has no `COMMAND` below it on the stack (operations are not tracked) and closes when
 * the stack empties at a command's `After`. The mutations of a group always precede the
 * outermost command's `After` (79 of 79 in S1), so the group is complete when it closes. A
 * mutation with no command on the stack (an operation or a direct call) is its own group,
 * closed by a microtask.
 *
 * A command whose `Before` fired and whose `After` never does (it threw) would keep the stack
 * non-empty for ever and hold every later edit back. So a `Before` that finds a stack whose last
 * event is older than {@link STALE_GROUP_MS} closes the old group first and starts again.
 */
export class GroupTracker {
  readonly #onGroup: (group: CapturedMutation[]) => void;
  readonly #now: () => number;
  readonly #defer: (fn: () => void) => void;
  readonly #staleMs: number;
  #stack: string[] = [];
  #group: CapturedMutation[] = [];
  #stray: CapturedMutation[] = [];
  #strayQueued = false;
  #lastEvent = 0;

  constructor(onGroup: (group: CapturedMutation[]) => void, opts: GroupTrackerOptions = {}) {
    this.#onGroup = onGroup;
    this.#now = opts.now ?? (() => Date.now());
    this.#defer = opts.defer ?? ((fn) => queueMicrotask(fn));
    this.#staleMs = opts.staleMs ?? STALE_GROUP_MS;
  }

  /** The `Before` of a command. */
  commandStarted(id: string): void {
    const now = this.#now();
    if (this.#stack.length > 0 && now - this.#lastEvent > this.#staleMs) this.#closeGroup(true);
    this.#lastEvent = now;
    this.#stack.push(id);
  }

  /** The `After` of a command. A command the tracker did not see start is ignored. */
  commandEnded(id: string): void {
    const at = this.#stack.lastIndexOf(id);
    if (at < 0) return;
    this.#stack.splice(at, 1);
    this.#lastEvent = this.#now();
    if (this.#stack.length === 0) this.#closeGroup(false);
  }

  /** A captured mutation (already filtered). */
  mutation(m: CapturedMutation): void {
    this.#lastEvent = this.#now();
    if (this.#stack.length > 0) {
      this.#group.push(m);
      return;
    }
    this.#stray.push(m);
    if (this.#strayQueued) return;
    this.#strayQueued = true;
    this.#defer(() => {
      this.#strayQueued = false;
      const group = this.#stray;
      this.#stray = [];
      if (group.length > 0) this.#onGroup(group);
    });
  }

  /** Drops open groups and the stack (a reload, or `dispose`). */
  reset(): void {
    this.#stack = [];
    this.#group = [];
    this.#stray = [];
  }

  #closeGroup(clearStack: boolean): void {
    if (clearStack) this.#stack = [];
    const group = this.#group;
    this.#group = [];
    if (group.length > 0) this.#onGroup(group);
  }
}

// --- styles --------------------------------------------------------------------------------------

/**
 * `styleIndex` (§12.2): finds the model style id for a Univer style, or makes a fresh id.
 * New ids are `${clientId}-${n}`: unique per client, with no hashing and no collisions. (The LLD
 * text has a dot as separator, but Part 1 §9.3 allows only `[A-Za-z0-9_-]` in a style id.)
 */
export class StyleBook {
  readonly #index = new Map<string, string>();
  readonly #clientId: string;
  #next = 1;

  constructor(clientId: string) {
    this.#clientId = clientId;
  }

  /** Rebuilds the index from the model's styles (a load). The first id of equal styles wins. */
  rebuild(styles: Workbook['styles']): void {
    this.#index.clear();
    for (const id of Object.keys(styles)) this.note(id, styles[id] as Style);
  }

  /** Records a style the model now has (a `defineStyle` applied, local or remote). */
  note(id: string, style: Style): void {
    const key = styleKey(style);
    if (!this.#index.has(key)) this.#index.set(key, id);
  }

  /** The id of a model style equal to `style`, if there is one. */
  lookup(style: Style): string | undefined {
    return this.#index.get(canonicalJson(style));
  }

  /** A new id that no style of `taken` uses. */
  fresh(taken: Workbook['styles']): string {
    for (;;) {
      const id = `${this.#clientId}-${this.#next++}`;
      if (!Object.prototype.hasOwnProperty.call(taken, id)) return id;
    }
  }
}

// --- building ops --------------------------------------------------------------------------------

const STRUCTURAL = new Set([
  'sheet.mutation.insert-row',
  'sheet.mutation.remove-rows',
  'sheet.mutation.insert-col',
  'sheet.mutation.remove-col',
]);

/** Everything {@link buildLocalOps} needs. */
export interface LocalOpsEnv {
  /** The model as the sync client holds it, before the group's ops. */
  readonly shadow: Workbook;
  readonly univer: WorkbookReader;
  readonly styles: StyleBook;
  /** The editor's default text colour, `#rrggbb` lower case (S1). */
  readonly editorDefaultColour?: string;
}

/** The result of {@link buildLocalOps}. */
export interface LocalOps {
  readonly ops: SheetOp[];
  /** The group held a structural op (insert or delete of rows or columns). */
  readonly structural: boolean;
}

const isRecord = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x);
const num = (x: unknown): number | undefined => (typeof x === 'number' && Number.isFinite(x) ? x : undefined);
const str = (x: unknown): string | undefined => (typeof x === 'string' ? x : undefined);

interface Rect {
  startRow: number;
  endRow: number;
  startColumn: number;
  endColumn: number;
}

function rectOf(x: unknown): Rect | undefined {
  if (!isRecord(x)) return undefined;
  const startRow = num(x.startRow);
  const endRow = num(x.endRow);
  const startColumn = num(x.startColumn);
  const endColumn = num(x.endColumn);
  if (startRow === undefined || endRow === undefined || startColumn === undefined || endColumn === undefined) return undefined;
  return { startRow, endRow, startColumn, endColumn };
}

function rectsOf(x: unknown): Rect[] {
  if (!Array.isArray(x)) return [];
  const out: Rect[] = [];
  for (const item of x) {
    const r = rectOf(item);
    if (r !== undefined) out.push(r);
  }
  return out;
}

/** The `[row, col]` pairs named by a Univer cell matrix (`{ row: { col: … } }`). */
function coordsOf(matrix: unknown): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  if (!isRecord(matrix)) return out;
  for (const r of Object.keys(matrix)) {
    const row = matrix[r];
    if (!isRecord(row)) continue;
    for (const c of Object.keys(row)) out.push([Number(r), Number(c)]);
  }
  return out;
}

const contains = (r: Rect, row: number, col: number): boolean =>
  row >= r.startRow && row <= r.endRow && col >= r.startColumn && col <= r.endColumn;

const modelSheet = (wb: Workbook, id: string): Sheet | undefined => wb.sheets.find((s) => s.id === id);

/**
 * Builds the ops for one group of captured mutations (§12.3). Each mutation gives ops in order;
 * a working copy of the model follows the ops as they are built, so a later mutation is compared
 * with the model as it will be when the ops before it have applied. `set-range-values` inside a
 * group that holds a structural mutation is read for the inserted rows and columns only (their
 * inherited styles): the other writes there are Univer's own rewrites of shifted formulas, which
 * the server derives (PO-9, S1), and merge mutations are skipped for the same reason.
 */
export function buildLocalOps(group: readonly CapturedMutation[], env: LocalOpsEnv): LocalOps {
  const defaultColour = env.editorDefaultColour ?? EDITOR_DEFAULT_TEXT_COLOUR;
  const structural = group.some((m) => STRUCTURAL.has(m.id));
  const inserted: Array<{ sheetId: string; rect: Rect }> = [];
  const ops: SheetOp[] = [];
  let working = env.shadow;

  const push = (op: SheetOp): void => {
    ops.push(op);
    const r = SheetOtType.apply(working, [op]);
    if (r.applied.length > 0) {
      working = r.snapshot;
      if (op.type === 'defineStyle') env.styles.note(op.styleId, op.style);
    }
  };

  /** The style id for a Univer cell's style, defining it first when the model has none like it. Undefined for no style. */
  const styleIdFor = (style: Style): string => {
    const existing = env.styles.lookup(style);
    if (existing !== undefined && Object.prototype.hasOwnProperty.call(working.styles, existing)) return existing;
    const id = env.styles.fresh(working.styles);
    push({ type: 'defineStyle', styleId: id, style });
    return id;
  };

  /** `setCells` for the cells at `coords` of a sheet, with only the fields that differ from the model. */
  const readCells = (sheetId: string, coords: ReadonlyArray<readonly [number, number]>): void => {
    const ws = env.univer.getSheet(sheetId);
    if (ws === null || modelSheet(working, sheetId) === undefined) return;
    const patches: CellPatch[] = [];
    const seen = new Set<string>();
    for (const [r, c] of coords) {
      const key = `${String(r)},${String(c)}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const sheet = modelSheet(working, sheetId);
      const before = sheet?.cells[String(r)]?.[String(c)];
      const raw = ws.getCellRaw(r, c) ?? undefined;
      const after = readCell(raw, before, env, defaultColour);
      const patch: CellPatch = { r, c };
      let changed = false;
      if (!sameCellValue(after.v, before?.v) || after.f !== before?.f) {
        patch.v = after.v ?? null;
        patch.f = after.f ?? null;
        changed = true;
      }
      const beforeKey = before?.s !== undefined && working.styles[before.s] !== undefined ? styleKey(working.styles[before.s] as Style) : null;
      const afterKey = after.style === undefined ? null : canonicalJson(after.style);
      if (beforeKey !== afterKey) {
        patch.s = after.style === undefined ? null : styleIdFor(after.style);
        changed = true;
      }
      if (changed) patches.push(patch);
    }
    if (patches.length > 0) push({ type: 'setCells', sheetId, cells: patches });
  };

  /** Cells of the model and of Univer inside `rects`: the populated ones only, so a huge range costs nothing extra. */
  const populatedIn = (sheetId: string, rects: readonly Rect[]): Array<[number, number]> => {
    const out: Array<[number, number]> = [];
    const sheet = modelSheet(working, sheetId);
    const ws = env.univer.getSheet(sheetId);
    for (const rect of rects) {
      const r0 = Math.max(0, rect.startRow);
      const r1 = Math.min(rect.endRow, (ws?.getRowCount() ?? sheet?.rowCount ?? 0) - 1);
      const c0 = Math.max(0, rect.startColumn);
      const c1 = Math.min(rect.endColumn, (ws?.getColumnCount() ?? sheet?.colCount ?? 0) - 1);
      // Model cells first (cleared in Univer), then Univer cells, bounded by the rectangle.
      if (sheet !== undefined) {
        for (const rk of Object.keys(sheet.cells)) {
          const r = Number(rk);
          if (r < r0 || r > r1) continue;
          for (const ck of Object.keys(sheet.cells[rk] ?? {})) {
            const c = Number(ck);
            if (c >= c0 && c <= c1) out.push([r, c]);
          }
        }
      }
      if (ws !== null && (r1 - r0 + 1) * (c1 - c0 + 1) <= 100_000) {
        for (let r = r0; r <= r1; r++) for (let c = c0; c <= c1; c++) if (ws.getCellRaw(r, c)) out.push([r, c]);
      }
    }
    return out;
  };

  for (const m of group) {
    if (m.id === 'sheet.mutation.insert-row') {
      const r = rectOf(m.params.range);
      if (r !== undefined) inserted.push({ sheetId: str(m.params.subUnitId) ?? '', rect: { ...r, startColumn: 0, endColumn: Number.MAX_SAFE_INTEGER } });
    } else if (m.id === 'sheet.mutation.insert-col') {
      const r = rectOf(m.params.range);
      if (r !== undefined) inserted.push({ sheetId: str(m.params.subUnitId) ?? '', rect: { ...r, startRow: 0, endRow: Number.MAX_SAFE_INTEGER } });
    }
  }

  for (const m of group) {
    const p = m.params;
    const sheetId = str(p.subUnitId) ?? '';
    switch (m.id) {
      case 'sheet.mutation.set-range-values': {
        const coords = coordsOf(p.cellValue);
        readCells(sheetId, structural ? coords.filter(([r, c]) => inserted.some((i) => i.sheetId === sheetId && contains(i.rect, r, c))) : coords);
        break;
      }
      case 'sheet.mutation.insert-row':
      case 'sheet.mutation.remove-rows':
      case 'sheet.mutation.insert-col':
      case 'sheet.mutation.remove-col': {
        const range = rectOf(p.range);
        const sheet = modelSheet(working, sheetId);
        if (range === undefined || sheet === undefined) break;
        const rows = m.id.endsWith('row') || m.id.endsWith('rows');
        const at = rows ? range.startRow : range.startColumn;
        const count = rows ? range.endRow - range.startRow + 1 : range.endColumn - range.startColumn + 1;
        const type = m.id === 'sheet.mutation.insert-row' ? 'insertRows' : m.id === 'sheet.mutation.remove-rows' ? 'deleteRows' : m.id === 'sheet.mutation.insert-col' ? 'insertCols' : 'deleteCols';
        push({ type, sheetId, sheetName: sheet.name, at, count });
        break;
      }
      case 'sheet.mutation.add-worksheet-merge': {
        if (structural) break;
        for (const r of rectsOf(p.ranges)) push({ type: 'mergeCells', sheetId, range: { r0: r.startRow, c0: r.startColumn, r1: r.endRow, c1: r.endColumn } });
        break;
      }
      case 'sheet.mutation.remove-worksheet-merge': {
        if (structural) break;
        for (const r of rectsOf(p.ranges)) push({ type: 'unmergeCells', sheetId, ranges: [{ r0: r.startRow, c0: r.startColumn, r1: r.endRow, c1: r.endColumn }] });
        break;
      }
      case 'sheet.mutation.set-worksheet-col-width': {
        const ws = env.univer.getSheet(sheetId);
        if (ws === null) break;
        for (const r of rectsOf(p.ranges)) {
          for (let col = r.startColumn; col <= r.endColumn; col++) push({ type: 'setColWidth', sheetId, col, width: clampPt(pxToPt(ws.getColumnWidth(col)), 2000) });
        }
        break;
      }
      case 'sheet.mutation.set-worksheet-row-height': {
        const ws = env.univer.getSheet(sheetId);
        if (ws === null) break;
        for (const r of rectsOf(p.ranges)) {
          for (let row = r.startRow; row <= r.endRow; row++) push({ type: 'setRowHeight', sheetId, row, height: clampPt(pxToPt(ws.getRowHeight(row)), 409) });
        }
        break;
      }
      case 'sheet.mutation.set-frozen': {
        // A freeze that is not top-left is cancelled before it applies (blocked.ts); this is the guard.
        if (!isTopLeftFreeze(p)) break;
        push({ type: 'setFrozen', sheetId, rows: num(p.ySplit) ?? 0, cols: num(p.xSplit) ?? 0 });
        break;
      }
      case 'sheet.mutation.insert-sheet': {
        const sheet = isRecord(p.sheet) ? p.sheet : undefined;
        const id = str(sheet?.id);
        const name = str(sheet?.name);
        if (sheet === undefined || id === undefined || name === undefined) break;
        const index = num(p.index) ?? working.sheets.length;
        const order = orderBetween(working.sheets.map((s) => s.order), index);
        if (order === undefined) break;
        push({
          type: 'addSheet',
          sheet: { id, name, order, rowCount: num(sheet.rowCount) ?? 1000, colCount: num(sheet.columnCount) ?? 20 },
        });
        readCells(id, coordsOf(sheet.cellData));
        break;
      }
      case 'sheet.mutation.remove-sheet': {
        const sheet = modelSheet(working, sheetId);
        push({ type: 'removeSheet', sheetId, name: sheet?.name ?? str(p.subUnitName) ?? '' });
        break;
      }
      case 'sheet.mutation.set-worksheet-name': {
        const name = str(p.name);
        if (name === undefined) break;
        push({ type: 'renameSheet', sheetId, name, prevName: modelSheet(working, sheetId)?.name ?? str(p.oldName) ?? '' });
        break;
      }
      case 'sheet.mutation.set-worksheet-order': {
        const to = num(p.toOrder);
        if (to === undefined || to === num(p.fromOrder)) break;
        const others = working.sheets.filter((s) => s.id !== sheetId).map((s) => s.order);
        const order = orderBetween(others, to);
        if (order !== undefined) push({ type: 'moveSheet', sheetId, order });
        break;
      }
      case 'sheet.mutation.move-range': {
        for (const side of [p.from, p.to]) {
          if (!isRecord(side)) continue;
          const id = str(side.subUnitId) ?? sheetId;
          readCells(id, coordsOf(side.value));
        }
        break;
      }
      case 'sheet.mutation.set-worksheet-row-count':
      case 'sheet.mutation.set-worksheet-column-count': {
        const sheet = modelSheet(working, sheetId);
        const rows = m.id === 'sheet.mutation.set-worksheet-row-count';
        const next = num(rows ? p.rowCount : p.columnCount);
        if (sheet === undefined || next === undefined) break;
        const old = rows ? sheet.rowCount : sheet.colCount;
        // A decrease is cancelled before it applies (UniverBridge), because Univer keeps the cells below the new count.
        if (next > old) push({ type: rows ? 'insertRows' : 'insertCols', sheetId, sheetName: sheet.name, at: old, count: next - old });
        break;
      }
      case 'sheet.mutation.set.numfmt':
      case 'sheet.mutation.remove.numfmt': {
        const rects: Rect[] = [];
        if (m.id === 'sheet.mutation.remove.numfmt') rects.push(...rectsOf(p.ranges));
        else if (isRecord(p.values)) for (const v of Object.values(p.values)) if (isRecord(v)) rects.push(...rectsOf(v.ranges));
        readCells(sheetId, populatedIn(sheetId, rects));
        break;
      }
      default:
        break;
    }
  }
  return { ops, structural };
}

/** pt clamped into `[0, max]`, so the model's size limits hold (Part 1 §9.3). */
const clampPt = (pt: number, max: number): number => Math.max(0, Math.min(max, pt));

/**
 * A sheet order key for position `index` among sheets whose keys are `orders`, in order: between
 * the key before and the key after. Undefined when no key fits (equal or unordered neighbours).
 */
export function orderBetween(orders: readonly string[], index: number): string | undefined {
  const at = Math.max(0, Math.min(index, orders.length));
  try {
    return orderKeyBetween(orders[at - 1] ?? null, orders[at] ?? null);
  } catch {
    return undefined;
  }
}

interface ReadCell {
  v?: CellValue;
  f?: string;
  /** The cell's style as the model has it; undefined for none. */
  style?: Style;
}

/** What Univer holds in a cell, as model fields (read-after-apply, §12.3 `cellOut`). */
function readCell(raw: ICellData | undefined, before: Cell | undefined, env: LocalOpsEnv, defaultColour: string): ReadCell {
  if (raw === undefined) return {};
  const out: ReadCell = {};
  const v = valueFromUniver(raw, before?.v);
  if (v !== undefined) out.v = v;
  if (typeof raw.f === 'string' && raw.f !== '') out.f = formulaFromUniver(raw.f);
  if (raw.s !== undefined && raw.s !== null) {
    const resolved = env.univer.styleOf(raw);
    if (resolved !== undefined && resolved !== null) {
      const style = univerToStyle(resolved);
      if (!isEmptyStyle(style) && !isEditorDefaultStyle(style, defaultColour)) out.style = style;
    }
  }
  return out;
}
