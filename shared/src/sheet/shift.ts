/**
 * Formula reference shifting (LLD Part 1 §9.7, §0 PO-28, PO-29, R-18).
 *
 * `shiftFormulaReferences` rewrites the A1 references of a formula when rows or columns are
 * inserted or deleted, or when a sheet is renamed or removed. It is a pure function of the
 * formula text. `apply` and the transform both use it, so the two always agree.
 *
 * A formula the shifter cannot adjust (a structured or external reference, or a 3-D
 * reference) is opaque: it is returned unchanged, and `isShiftableFormula` reports `false`.
 * The server flags such formulas as unsupported content (PO-28).
 */
import { colToLetters, quoteSheetName, scanFormula } from './a1.js';
import type { CellPart, RefToken } from './a1.js';
import { MAX_COLS, MAX_ROWS } from './limits.js';
import { deleteInterval, insertInterval } from './range.js';
import type { Axis } from './range.js';

/** What happened to the workbook, from the formula's point of view. */
export type FormulaChange =
  | { kind: 'insertRows' | 'deleteRows' | 'insertCols' | 'deleteCols'; at: number; count: number }
  | { kind: 'removeSheet' }
  | { kind: 'renameSheet'; newName: string };

/**
 * The sheet the change happened to. `sheetName` is its name before the change. `sameSheet` is
 * true when the formula's own cell is on that sheet, which is what an unqualified reference
 * refers to.
 */
export interface FormulaTarget {
  sheetName: string;
  sameSheet: boolean;
}

/**
 * False for a formula the shifter cannot adjust: it holds a `[` outside a string (a
 * structured or external reference) or a 3-D prefix `Name:Name!`. Defined names are not in
 * the model and are never shifted.
 */
export function isShiftableFormula(formula: string): boolean {
  return !scanFormula(formula).opaque;
}

/** One end of a reference on the shifted axis. */
interface End {
  value: number;
  abs: boolean;
}

const cellText = (p: CellPart): string => `${p.colAbs ? '$' : ''}${colToLetters(p.col)}${p.rowAbs ? '$' : ''}${String(p.row + 1)}`;

/** Rewrites the cell or range of `tok` for an insert or a delete on `axis`, or returns `null` when it is unchanged. */
function shiftBody(
  f: string,
  tok: RefToken,
  axis: Axis,
  insert: boolean,
  at: number,
  count: number,
): string | null {
  const body = tok.body;
  if (body.kind === 'error') return null;
  // Whole-column references ignore row changes, and whole-row references ignore column changes.
  if (body.kind === 'cols' && axis === 'row') return null;
  if (body.kind === 'rows' && axis === 'col') return null;

  const ends: End[] =
    body.kind === 'cell'
      ? [body.a, ...(body.b === null ? [] : [body.b])].map((p) =>
          axis === 'row' ? { value: p.row, abs: p.rowAbs } : { value: p.col, abs: p.colAbs },
        )
      : body.kind === 'cols'
        ? [body.a, body.b].map((p) => ({ value: p.col, abs: p.abs }))
        : [body.a, body.b].map((p) => ({ value: p.row, abs: p.abs }));
  const first = ends[0] as End;
  const second = ends.length > 1 ? (ends[1] as End) : first;
  // `lo` and `hi` are the ends with the smaller and the larger value.
  const [loEnd, hiEnd]: [End, End] = first.value <= second.value ? [first, second] : [second, first];

  const max = axis === 'row' ? MAX_ROWS : MAX_COLS;
  let lo: number;
  let hi: number;
  const deletedText = f.slice(tok.start, tok.bodyStart) + '#REF!';
  if (insert) {
    [lo, hi] = insertInterval(loEnd.value, hiEnd.value, at, count);
    if (lo > max - 1) return deletedText;
    if (hi > max - 1) hi = max - 1;
  } else {
    const m = deleteInterval(loEnd.value, hiEnd.value, at, count);
    if (m === null) return deletedText;
    [lo, hi] = m;
  }
  if (lo === loEnd.value && hi === hiEnd.value) return null; // unchanged: keep the source text

  // A range that changed is written in normal order, lower end first. The `$` flags stay with
  // the end they were on.
  const out1: End = { value: lo, abs: loEnd.abs };
  const out2: End = { value: hi, abs: hiEnd.abs };
  const prefix = f.slice(tok.start, tok.bodyStart);
  const flag = (e: End): string => (e.abs ? '$' : '');
  if (body.kind === 'cols') {
    return `${prefix}${flag(out1)}${colToLetters(out1.value)}:${flag(out2)}${colToLetters(out2.value)}`;
  }
  if (body.kind === 'rows') {
    return `${prefix}${flag(out1)}${String(out1.value + 1)}:${flag(out2)}${String(out2.value + 1)}`;
  }
  // `cell` or `cell:cell`. The other axis keeps the values it had at each position.
  const withAxis = (p: CellPart, e: End): CellPart =>
    axis === 'row' ? { ...p, row: e.value, rowAbs: e.abs } : { ...p, col: e.value, colAbs: e.abs };
  if (body.b === null) return prefix + cellText(withAxis(body.a, out1));
  return `${prefix}${cellText(withAxis(body.a, out1))}:${cellText(withAxis(body.b, out2))}`;
}

/** The replacement text for one reference token, or `null` to keep it. */
function rewriteRef(f: string, tok: RefToken, change: FormulaChange, target: FormulaTarget): string | null {
  const named = tok.sheet !== null && tok.sheet.toUpperCase() === target.sheetName.toUpperCase();
  switch (change.kind) {
    case 'removeSheet':
      // Qualified references to the removed sheet become `#REF!`, prefix included.
      return named ? '#REF!' : null;
    case 'renameSheet':
      return named ? `${quoteSheetName(change.newName)}!${f.slice(tok.bodyStart, tok.end)}` : null;
    default: {
      const refersToTarget = tok.sheet === null ? target.sameSheet : named;
      if (!refersToTarget) return null;
      return shiftBody(
        f,
        tok,
        change.kind === 'insertRows' || change.kind === 'deleteRows' ? 'row' : 'col',
        change.kind === 'insertRows' || change.kind === 'insertCols',
        change.at,
        change.count,
      );
    }
  }
}

/**
 * Rewrites the references of `formula` for `change` to the sheet `target` (§9.7).
 *
 * - **Insert:** an index at or after `at` moves by `count`. A range that holds `at` grows. A
 *   reference that moves past the last row or column becomes `#REF!`, and a range end past it
 *   is cut to the last.
 * - **Delete:** a reference whose rows or columns are all deleted becomes `#REF!`, keeping its
 *   sheet prefix (`Sheet2!#REF!`). A range loses the deleted part.
 * - **removeSheet:** qualified references to the sheet become `#REF!`, and the prefix goes too.
 * - **renameSheet:** qualified references to the sheet get the new name, quoted when needed.
 *
 * `$` flags and the source text of unchanged references are kept. `$` does not stop a shift,
 * as in Excel. Column letters of a rewritten reference are upper case. An opaque formula is
 * returned unchanged.
 */
export function shiftFormulaReferences(formula: string, change: FormulaChange, target: FormulaTarget): string {
  const { refs, opaque } = scanFormula(formula);
  if (opaque || refs.length === 0) return formula;
  let out = '';
  let pos = 0;
  for (const tok of refs) {
    const replacement = rewriteRef(formula, tok, change, target);
    if (replacement === null) continue;
    out += formula.slice(pos, tok.start) + replacement;
    pos = tok.end;
  }
  return pos === 0 ? formula : out + formula.slice(pos);
}
