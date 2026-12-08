/**
 * Transforming sheet ops over each other (LLD Part 1 §9.5, §0 L-4, R-7, PO-29).
 *
 * `transformSheetOp(a, b, side)` rebases `a` to apply after `b`. It is a function of the two
 * ops only: it never looks at a workbook. The rule ids in the comments are the ones of §9.5:
 * `=`, X, LW, SC, P, F, II, ID, DI, DD, N, NC, MO, UM and FR.
 *
 * **TP1.** For a state S, an op `a` (later) and an op `b` (earlier),
 * `apply(apply(S, [b]), transformSheetOp(a, b, 'later'))` and
 * `apply(apply(S, [a]), transformSheetOp(b, a, 'earlier'))` are equal, except in these corners,
 * where the answer depends on the state and no stateless transform can give it:
 *
 * - a drop that depends on the state: a row or column count that would pass the maximum, a
 *   delete that two users together would make leave 0 rows, and two `removeSheet`s that would
 *   remove every sheet (LLD §9.5, known corners);
 * - a duplicate `addSheet` id (an id collision);
 * - sheet names that collide with a name already in the workbook, which formulas cannot tell
 *   apart (LLD §9.5, NC);
 * - **an insert at the edge of a block of rows or columns that another user deletes, while a
 *   range crosses that edge.** The range is a merge, a frozen pane or a formula reference. Its
 *   end is inside the deleted block, so which way the inserted rows fall (into the range or
 *   outside it) depends on which op applies first. An insert at `p` against a delete of
 *   `[s, e)` with `s ≤ p ≤ e` is in this corner. Nothing is dropped and cells, sizes and names
 *   agree; only the extent of such a range can differ, and a reload fixes it.
 *
 * The test suite enumerates every ordered pair of a fixed op generator and checks all of this.
 */
import { shiftFormulaReferences } from './shift.js';
import type { FormulaChange, FormulaTarget } from './shift.js';
import { rectsEqual, rectsIntersect } from './internal.js';
import type { CellPatch, SheetOp, StructuralOp } from './ops.js';
import type { RangeRect } from './model.js';
import type { Axis } from './range.js';
import { deleteIndex, insertIndex, overlapWithPrefix, shiftRect } from './range.js';

/** `a`'s place in FIFO order relative to `b`: `'later'` means `a` was submitted after `b`. */
export type Side = 'later' | 'earlier';

type Op<T extends SheetOp['type']> = Extract<SheetOp, { type: T }>;
type SetCells = Op<'setCells'>;

// ---------------------------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------------------------

function isStructural(op: SheetOp): op is StructuralOp {
  return op.type === 'insertRows' || op.type === 'deleteRows' || op.type === 'insertCols' || op.type === 'deleteCols';
}

function axisOf(op: StructuralOp): Axis {
  return op.type === 'insertRows' || op.type === 'deleteRows' ? 'row' : 'col';
}

function isInsert(op: StructuralOp): boolean {
  return op.type === 'insertRows' || op.type === 'insertCols';
}

/** Sheet names are the same when they are equal after `toUpperCase` (§9.3). */
function sameName(a: string, b: string): boolean {
  return a.toUpperCase() === b.toUpperCase();
}

/** The name a sheet gets when its name collides: the name cut to 27 characters plus ` (2)` (NC). */
function disambiguate(name: string): string {
  return `${name.slice(0, 27)} (2)`;
}

/** `b` removes `a`'s sheet (X). */
function removes(b: SheetOp, sheetId: string): boolean {
  return b.type === 'removeSheet' && b.sheetId === sheetId;
}

/** Where index `i` lands after the insert or delete `b`, or `null` when it is deleted (P). */
function indexOver(i: number, b: StructuralOp): number | null {
  return isInsert(b) ? insertIndex(i, b.at, b.count) : deleteIndex(i, b.at, b.count);
}

function changeOf(b: StructuralOp): FormulaChange {
  return { kind: b.type, at: b.at, count: b.count };
}

// ---------------------------------------------------------------------------------------------
// F: formulas in patches
// ---------------------------------------------------------------------------------------------

/** The formula change and target that `b` means for a formula on the sheet `hostId` (F). */
function formulaChangeOf(b: SheetOp, hostId: string): { change: FormulaChange; target: FormulaTarget } | null {
  if (isStructural(b)) {
    return { change: changeOf(b), target: { sheetName: b.sheetName, sameSheet: hostId === b.sheetId } };
  }
  if (b.type === 'removeSheet') {
    return { change: { kind: 'removeSheet' }, target: { sheetName: b.name, sameSheet: hostId === b.sheetId } };
  }
  if (b.type === 'renameSheet') {
    return {
      change: { kind: 'renameSheet', newName: b.name },
      target: { sheetName: b.prevName, sameSheet: hostId === b.sheetId },
    };
  }
  return null;
}

/** P and F for `setCells` over an insert or a delete, and F alone for `removeSheet` or `renameSheet`. */
function setCellsOver(a: SetCells, b: SheetOp): SheetOp[] {
  const fc = formulaChangeOf(b, a.sheetId);
  if (fc === null) return [a];
  const structural = isStructural(b) && b.sheetId === a.sheetId ? b : null;
  const out: CellPatch[] = [];
  let changed = false;
  for (const p of a.cells) {
    let q = p;
    if (structural !== null) {
      const i = axisOf(structural) === 'row' ? p.r : p.c;
      const j = isInsert(structural) ? insertIndex(i, structural.at, structural.count) : deleteIndex(i, structural.at, structural.count);
      if (j === null) {
        changed = true; // P: the cell is deleted
        continue;
      }
      if (j !== i) {
        q = axisOf(structural) === 'row' ? { ...q, r: j } : { ...q, c: j };
        changed = true;
      }
    }
    if (typeof q.f === 'string') {
      const f = shiftFormulaReferences(q.f, fc.change, fc.target);
      if (f !== q.f) {
        q = { ...q, f };
        changed = true;
      }
    }
    out.push(q);
  }
  if (!changed) return [a];
  return out.length === 0 ? [] : [{ ...a, cells: out }];
}

// ---------------------------------------------------------------------------------------------
// SC: setCells against setCells, per field (L-4)
// ---------------------------------------------------------------------------------------------

/** What one op sets in one cell. `v` and `f` together are one field, and `s` is the other (L-4). */
interface Touch {
  vf: Set<'v' | 'f'>;
  s: boolean;
}

const cellKey = (p: CellPatch): string => `${String(p.r)},${String(p.c)}`;

function touchesOf(patches: readonly CellPatch[]): Map<string, Touch> {
  const m = new Map<string, Touch>();
  for (const p of patches) {
    const key = cellKey(p);
    let t = m.get(key);
    if (t === undefined) {
      t = { vf: new Set(), s: false };
      m.set(key, t);
    }
    if (p.v !== undefined) t.vf.add('v');
    if (p.f !== undefined) t.vf.add('f');
    if (p.s !== undefined) t.s = true;
  }
  return m;
}

/**
 * SC = LW per (r, c, field), where the fields of a cell are "value and formula" (`v` and `f`
 * together) and "style" (`s`) (§0 L-4). The later op wins a field it shares with the earlier one.
 *
 * - **`a` later:** `a` keeps all it sets. When `a` and `b` both write the value field of a
 *   cell and `b` set a key that `a` did not (`a` sets `v`, `b` sets `f`), `a` also clears that
 *   key, so that the later write replaces the field as a whole.
 * - **`a` earlier:** the shared fields are removed from `a`. Where `b` writes the value field
 *   of a cell, a key of `a` that `b` did not set becomes a clear, so both orders end with the
 *   value field exactly as the later op leaves it. A patch left with no fields is removed.
 *
 * When both ops name the same keys, this is exactly "later → `[a]`, earlier → remove the shared
 * fields". The extra clears are what keep TP1 when a patch names only one of `v` and `f`.
 */
function setCellsOverSetCells(a: SetCells, b: SetCells, side: Side): SheetOp[] {
  const tb = touchesOf(b.cells);
  const ta = side === 'later' ? touchesOf(a.cells) : null;
  const filled = new Set<string>();
  const out: CellPatch[] = [];
  let changed = false;
  for (const p of a.cells) {
    const key = cellKey(p);
    const t = tb.get(key);
    if (t === undefined || (t.vf.size === 0 && !t.s)) {
      out.push(p);
      continue;
    }
    const q: CellPatch = { r: p.r, c: p.c };
    if (side === 'later') {
      if (p.v !== undefined) q.v = p.v;
      if (p.f !== undefined) q.f = p.f;
      if (p.s !== undefined) q.s = p.s;
      if ((p.v !== undefined || p.f !== undefined) && !filled.has(key)) {
        filled.add(key);
        const mine = ta?.get(key)?.vf ?? new Set<'v' | 'f'>();
        if (t.vf.has('v') && !mine.has('v')) q.v = null;
        if (t.vf.has('f') && !mine.has('f')) q.f = null;
      }
    } else {
      if (p.v !== undefined) {
        if (t.vf.size === 0) q.v = p.v;
        else if (!t.vf.has('v')) q.v = null;
      }
      if (p.f !== undefined) {
        if (t.vf.size === 0) q.f = p.f;
        else if (!t.vf.has('f')) q.f = null;
      }
      if (p.s !== undefined && !t.s) q.s = p.s;
    }
    if (q.v !== p.v || q.f !== p.f || q.s !== p.s) changed = true;
    if (q.v === undefined && q.f === undefined && q.s === undefined) continue; // nothing left
    out.push(q);
  }
  if (!changed) return [a];
  return out.length === 0 ? [] : [{ ...a, cells: out }];
}

// ---------------------------------------------------------------------------------------------
// II, ID, DI, DD, N and FR: structural ops
// ---------------------------------------------------------------------------------------------

function structuralOver(a: StructuralOp, b: SheetOp, side: Side): SheetOp[] {
  if (isStructural(b)) {
    if (b.sheetId !== a.sheetId || axisOf(a) !== axisOf(b)) return [a]; // =
    const ai = isInsert(a);
    const bi = isInsert(b);
    if (ai && bi) {
      // II
      return a.at > b.at || (a.at === b.at && side === 'later') ? [{ ...a, at: a.at + b.count }] : [a];
    }
    if (ai) {
      // ID
      if (a.at <= b.at) return [a];
      if (a.at >= b.at + b.count) return [{ ...a, at: a.at - b.count }];
      return [{ ...a, at: b.at }];
    }
    if (bi) {
      // DI: delete `a` (s, n) over insert `b` (p, m)
      const s = a.at;
      const n = a.count;
      const p = b.at;
      const m = b.count;
      if (p <= s) return [{ ...a, at: s + m }];
      if (p >= s + n) return [a];
      // The insert is inside the deleted span: split, so the inserted rows stay.
      return [
        { ...a, at: s, count: p - s },
        { ...a, at: s + m, count: n - (p - s) },
      ];
    }
    // DD
    const s1 = a.at;
    const n1 = a.count;
    const s2 = b.at;
    const n2 = b.count;
    const e2 = s2 + n2;
    const overlap = Math.max(0, Math.min(s1 + n1, e2) - Math.max(s1, s2));
    const count = n1 - overlap;
    if (count === 0) return [];
    const start = s1 < s2 ? s1 : s1 >= e2 ? s1 - n2 : s2;
    return start === s1 && count === n1 ? [a] : [{ ...a, at: start, count }];
  }
  if (b.type === 'removeSheet') return b.sheetId === a.sheetId ? [] : [a]; // X
  if (b.type === 'renameSheet') return b.sheetId === a.sheetId ? [{ ...a, sheetName: b.name }] : [a]; // N
  return [a];
}

/** FR: a frozen-pane size over an insert or a delete on its own axis. */
function frozenOver(a: Op<'setFrozen'>, b: StructuralOp): SheetOp[] {
  const rows = axisOf(b) === 'row';
  const len = rows ? a.rows : a.cols;
  const next = isInsert(b) ? (b.at < len ? len + b.count : len) : len - overlapWithPrefix(b.at, b.count, len);
  if (next === len) return [a];
  return [rows ? { ...a, rows: next } : { ...a, cols: next }];
}

// ---------------------------------------------------------------------------------------------
// NC: names
// ---------------------------------------------------------------------------------------------

/**
 * NC: two different sheets end up with the same name. The later op's sheet gets
 * `disambiguate(name)`. When `a` is later it renames itself. When `a` is earlier, the later
 * op `b` has already applied, so `a` first renames `b`'s sheet and then applies.
 */
function nameCollision(a: Op<'addSheet'> | Op<'renameSheet'>, b: Op<'addSheet'> | Op<'renameSheet'>, side: Side): SheetOp[] {
  if (side === 'later') {
    return a.type === 'addSheet'
      ? [{ ...a, sheet: { ...a.sheet, name: disambiguate(a.sheet.name) } }]
      : [{ ...a, name: disambiguate(a.name) }];
  }
  const other = b.type === 'addSheet' ? { id: b.sheet.id, name: b.sheet.name } : { id: b.sheetId, name: b.name };
  return [{ type: 'renameSheet', sheetId: other.id, name: disambiguate(other.name), prevName: other.name }, a];
}

function addSheetOver(a: Op<'addSheet'>, b: SheetOp, side: Side): SheetOp[] {
  if (b.type === 'addSheet' && b.sheet.id !== a.sheet.id && sameName(a.sheet.name, b.sheet.name)) {
    return nameCollision(a, b, side);
  }
  if (b.type === 'renameSheet' && b.sheetId !== a.sheet.id && sameName(a.sheet.name, b.name)) {
    return nameCollision(a, b, side);
  }
  return [a];
}

function renameSheetOver(a: Op<'renameSheet'>, b: SheetOp, side: Side): SheetOp[] {
  if (removes(b, a.sheetId)) return []; // X
  if (b.type === 'renameSheet') {
    if (b.sheetId === a.sheetId) return side === 'later' ? [{ ...a, prevName: b.name }] : []; // LW
    return sameName(a.name, b.name) ? nameCollision(a, b, side) : [a];
  }
  if (b.type === 'addSheet' && sameName(a.name, b.sheet.name)) return nameCollision(a, b, side);
  return [a];
}

// ---------------------------------------------------------------------------------------------
// Ranges
// ---------------------------------------------------------------------------------------------

function rectOver(r: RangeRect, b: StructuralOp): RangeRect | null {
  return shiftRect(r, axisOf(b), isInsert(b) ? 'insert' : 'delete', b.at, b.count);
}

function mergeOver(a: Op<'mergeCells'>, b: SheetOp, side: Side): SheetOp[] {
  if (removes(b, a.sheetId)) return [];
  if (isStructural(b) && b.sheetId === a.sheetId) {
    const r = rectOver(a.range, b); // P (range)
    if (r === null) return [];
    return rectsEqual(r, a.range) ? [a] : [{ ...a, range: r }];
  }
  if (b.type === 'mergeCells' && b.sheetId === a.sheetId && rectsIntersect(a.range, b.range)) {
    // MO
    return side === 'later' ? [{ type: 'unmergeCells', sheetId: a.sheetId, ranges: [b.range] }, a] : [];
  }
  return [a];
}

function unmergeOver(a: Op<'unmergeCells'>, b: SheetOp): SheetOp[] {
  if (removes(b, a.sheetId)) return [];
  if (isStructural(b) && b.sheetId === a.sheetId) {
    const ranges: RangeRect[] = [];
    let changed = false;
    for (const r of a.ranges) {
      const m = rectOver(r, b); // P (each range)
      if (m === null) {
        changed = true;
        continue;
      }
      if (!rectsEqual(m, r)) changed = true;
      ranges.push(m);
    }
    if (!changed) return [a];
    return ranges.length === 0 ? [] : [{ ...a, ranges }];
  }
  if (b.type === 'mergeCells' && b.sheetId === a.sheetId) {
    // UM
    const ranges = a.ranges.filter((r) => !rectsIntersect(r, b.range));
    if (ranges.length === a.ranges.length) return [a];
    return ranges.length === 0 ? [] : [{ ...a, ranges }];
  }
  return [a];
}

// ---------------------------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------------------------

/**
 * Rebases `a` over `b`, so that the result applies after `b` (§9.5). `side` says where `a` is in
 * FIFO order relative to `b`. The result has no op (`a` has no effect after `b`), one op or two
 * (DI, MO and NC). Neither input is changed.
 */
export function transformSheetOp(a: SheetOp, b: SheetOp, side: Side): SheetOp[] {
  switch (a.type) {
    case 'setCells':
      if (b.type === 'setCells') return b.sheetId === a.sheetId ? setCellsOverSetCells(a, b, side) : [a]; // SC
      if (removes(b, a.sheetId)) return []; // X
      return setCellsOver(a, b); // P and F
    case 'insertRows':
    case 'deleteRows':
    case 'insertCols':
    case 'deleteCols':
      return structuralOver(a, b, side);
    case 'addSheet':
      return addSheetOver(a, b, side);
    case 'removeSheet':
      if (b.type === 'removeSheet') return b.sheetId === a.sheetId ? [] : [a];
      if (b.type === 'renameSheet' && b.sheetId === a.sheetId) return [{ ...a, name: b.name }]; // N
      return [a];
    case 'renameSheet':
      return renameSheetOver(a, b, side);
    case 'moveSheet':
      if (removes(b, a.sheetId)) return [];
      if (b.type === 'moveSheet' && b.sheetId === a.sheetId) return side === 'later' ? [a] : []; // LW
      return [a];
    case 'mergeCells':
      return mergeOver(a, b, side);
    case 'unmergeCells':
      return unmergeOver(a, b);
    case 'setColWidth': {
      if (removes(b, a.sheetId)) return [];
      if (isStructural(b) && b.sheetId === a.sheetId && axisOf(b) === 'col') {
        const j = indexOver(a.col, b); // P (col)
        return j === null ? [] : j === a.col ? [a] : [{ ...a, col: j }];
      }
      if (b.type === 'setColWidth' && b.sheetId === a.sheetId && b.col === a.col) return side === 'later' ? [a] : []; // LW
      return [a];
    }
    case 'setRowHeight': {
      if (removes(b, a.sheetId)) return [];
      if (isStructural(b) && b.sheetId === a.sheetId && axisOf(b) === 'row') {
        const j = indexOver(a.row, b); // P (row)
        return j === null ? [] : j === a.row ? [a] : [{ ...a, row: j }];
      }
      if (b.type === 'setRowHeight' && b.sheetId === a.sheetId && b.row === a.row) return side === 'later' ? [a] : []; // LW
      return [a];
    }
    case 'setFrozen':
      if (removes(b, a.sheetId)) return [];
      if (isStructural(b) && b.sheetId === a.sheetId) return frozenOver(a, b); // FR
      if (b.type === 'setFrozen' && b.sheetId === a.sheetId) return side === 'later' ? [a] : []; // LW
      return [a];
    case 'defineStyle':
      if (b.type === 'defineStyle' && b.styleId === a.styleId) return side === 'later' ? [a] : []; // LW
      return [a];
  }
}

/**
 * Transforms two lists of ops that start from the same state (§9.5). `A` is later than `B`.
 * Returns `[A', B']`: `A'` applies after `B`, and `B'` applies after `A`.
 *
 * This ends because a single transform gives at most 2 ops (DI, MO and NC), and each step
 * shortens one of the lists.
 */
export function xformSheetOps(A: SheetOp[], B: SheetOp[]): [SheetOp[], SheetOp[]] {
  if (A.length === 0 || B.length === 0) return [A, B];
  if (A.length === 1 && B.length === 1) {
    const a = A[0] as SheetOp;
    const b = B[0] as SheetOp;
    return [transformSheetOp(a, b, 'later'), transformSheetOp(b, a, 'earlier')];
  }
  if (A.length > 1) {
    const [a1, B1] = xformSheetOps([A[0] as SheetOp], B);
    const [rest, B2] = xformSheetOps(A.slice(1), B1);
    return [[...a1, ...rest], B2];
  }
  const [A1, b1] = xformSheetOps(A, [B[0] as SheetOp]);
  const [A2, restB] = xformSheetOps(A1, B.slice(1));
  return [A2, [...b1, ...restB]];
}
