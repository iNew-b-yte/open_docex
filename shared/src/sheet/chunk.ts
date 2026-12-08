/**
 * Chunking and assembly of workbooks by row ranges (LLD Part 1 §9.8, HLD §12).
 *
 * Chunk 0 carries every sheet without its cells. The styles follow, split by size. Then come
 * the populated rows of each sheet in order, ascending, split by row count and by size. Empty
 * rows are skipped.
 */
import { OpenDocexError } from '../errors/index.js';
import type { Chunk, ChunkLimits } from '../ot/index.js';
import { utf8Length } from '../util/index.js';
import { isPlainObject, newDict } from './internal.js';
import type { Dict } from './internal.js';
import type { Cell, Sheet, Style, Workbook } from './model.js';
import { isInvalid, parseWorkbook } from './validate.js';

/** A sheet without its cells. The workbook chunk carries these. */
export type SheetMeta = Omit<Sheet, 'cells'>;

/** The data of one sheet chunk. A `rows` chunk holds the populated rows of one sheet. */
export type SheetChunkData =
  | { kind: 'sheet'; part: 'workbook'; sheets: SheetMeta[] }
  | { kind: 'sheet'; part: 'styles'; styles: Record<string, Style> }
  | { kind: 'sheet'; part: 'rows'; sheetId: string; rows: Array<[row: number, cells: Array<[col: number, cell: Cell]>]> };

type RowEntry = [row: number, cells: Array<[col: number, cell: Cell]>];

function metaOf(s: Sheet): SheetMeta {
  return {
    id: s.id,
    name: s.name,
    order: s.order,
    rowCount: s.rowCount,
    colCount: s.colCount,
    merges: s.merges,
    colWidths: s.colWidths,
    rowHeights: s.rowHeights,
    frozen: s.frozen,
  };
}

const ascending = (a: number, b: number): number => a - b;

/**
 * Splits a workbook into chunks. A `rows` chunk holds at most `limits.sheetRows` populated
 * rows and at most `limits.maxBytes` bytes of data (`utf8Length(JSON.stringify(data))`), except
 * a chunk holding one row that is larger by itself. A `styles` chunk follows the same byte limit,
 * except a chunk holding one style. The workbook chunk is one unit and is never split.
 */
export function chunkSheet(wb: Workbook, limits: ChunkLimits): Chunk<SheetChunkData>[] {
  const out: Chunk<SheetChunkData>[] = [];
  const emit = (data: SheetChunkData): void => {
    out.push({ seq: out.length, data });
  };
  emit({ kind: 'sheet', part: 'workbook', sheets: wb.sheets.map(metaOf) });

  // Styles, split by size. Each entry adds `"id":{…}` and a comma after the first.
  const styleEnvelope = utf8Length(JSON.stringify({ kind: 'sheet', part: 'styles', styles: {} }));
  let styles: Dict<Style> = newDict<Style>();
  let styleCount = 0;
  let styleBytes = styleEnvelope;
  for (const id of Object.keys(wb.styles)) {
    const style = wb.styles[id] as Style;
    const b = utf8Length(`${JSON.stringify(id)}:${JSON.stringify(style)}`);
    if (styleCount > 0 && styleBytes + b + 1 > limits.maxBytes) {
      emit({ kind: 'sheet', part: 'styles', styles });
      styles = newDict<Style>();
      styleCount = 0;
      styleBytes = styleEnvelope;
    }
    styleBytes += styleCount > 0 ? b + 1 : b;
    styles[id] = style;
    styleCount += 1;
  }
  if (styleCount > 0) emit({ kind: 'sheet', part: 'styles', styles });

  // Rows, by sheet.
  const maxRows = Math.max(1, limits.sheetRows);
  for (const sheet of wb.sheets) {
    const envelope = utf8Length(JSON.stringify({ kind: 'sheet', part: 'rows', sheetId: sheet.id, rows: [] }));
    let cur: RowEntry[] = [];
    let bytes = envelope;
    const flush = (): void => {
      emit({ kind: 'sheet', part: 'rows', sheetId: sheet.id, rows: cur });
      cur = [];
      bytes = envelope;
    };
    for (const row of Object.keys(sheet.cells).map(Number).sort(ascending)) {
      const cells = sheet.cells[String(row)] as Dict<Cell>;
      const entry: RowEntry = [row, Object.keys(cells).map(Number).sort(ascending).map((c) => [c, cells[String(c)] as Cell])];
      const b = utf8Length(JSON.stringify(entry));
      if (cur.length > 0 && (cur.length >= maxRows || bytes + b + 1 > limits.maxBytes)) flush();
      bytes += cur.length > 0 ? b + 1 : b;
      cur.push(entry);
    }
    if (cur.length > 0) flush();
  }
  return out;
}

function invalid(detail: string): never {
  throw new OpenDocexError('PROTOCOL_INVALID_MESSAGE', `Invalid sheet chunks: ${detail}`);
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function safeIndex(v: unknown, what: string): number {
  if (typeof v !== 'number' || !Number.isSafeInteger(v) || v < 0) invalid(what);
  return v;
}

/**
 * Rebuilds a workbook from its chunks, which come from the network and are untrusted. Checks
 * that `seq` is contiguous from 0, that part 0 is the workbook, that every `sheetId` is known,
 * that rows ascend within a sheet with no duplicates, and then the whole workbook with
 * `validateWorkbook`'s checks. Throws `PROTOCOL_INVALID_MESSAGE` on any failure.
 */
export function assembleSheet(chunks: readonly Chunk<SheetChunkData>[]): Workbook {
  if (!Array.isArray(chunks) || chunks.length === 0) invalid('no chunks');
  const raw: unknown[] = chunks;
  raw.forEach((c, i) => {
    if (!isRecord(c) || c.seq !== i || !isRecord(c.data) || c.data.kind !== 'sheet') invalid(`chunk ${String(i)}`);
  });
  const dataOf = (i: number): Record<string, unknown> => (raw[i] as { data: Record<string, unknown> }).data;

  const head = dataOf(0);
  if (head.part !== 'workbook' || !Array.isArray(head.sheets)) invalid('missing workbook part');
  const cellsOf = new Map<string, Dict<Dict<Cell>>>();
  const lastRow = new Map<string, number>();
  const sheets: unknown[] = [];
  for (const m of head.sheets as unknown[]) {
    if (!isPlainObject(m) || typeof m.id !== 'string' || cellsOf.has(m.id)) invalid('workbook sheets');
    const cells = newDict<Dict<Cell>>();
    cellsOf.set(m.id, cells);
    lastRow.set(m.id, -1);
    sheets.push({
      id: m.id,
      name: m.name,
      order: m.order,
      rowCount: m.rowCount,
      colCount: m.colCount,
      cells,
      merges: m.merges,
      colWidths: m.colWidths,
      rowHeights: m.rowHeights,
      frozen: m.frozen,
    });
  }

  const styles = newDict<unknown>();
  for (let i = 1; i < raw.length; i++) {
    const d = dataOf(i);
    if (d.part === 'styles') {
      if (!isPlainObject(d.styles)) invalid(`chunk ${String(i)} styles`);
      for (const k of Object.keys(d.styles)) {
        if (k in styles) invalid('duplicate style id');
        styles[k] = d.styles[k];
      }
    } else if (d.part === 'rows') {
      const sheetId = d.sheetId;
      const cells = typeof sheetId === 'string' ? cellsOf.get(sheetId) : undefined;
      if (typeof sheetId !== 'string' || cells === undefined) invalid(`chunk ${String(i)} sheetId`);
      if (!Array.isArray(d.rows)) invalid(`chunk ${String(i)} rows`);
      for (const entry of d.rows as unknown[]) {
        if (!Array.isArray(entry) || entry.length !== 2 || !Array.isArray(entry[1])) invalid(`chunk ${String(i)} row`);
        const row = safeIndex(entry[0], `chunk ${String(i)} row index`);
        if (row <= (lastRow.get(sheetId) as number)) invalid('rows are not ascending');
        lastRow.set(sheetId, row);
        const rowCells = newDict<Cell>();
        let lastCol = -1;
        for (const pair of entry[1] as unknown[]) {
          if (!Array.isArray(pair) || pair.length !== 2) invalid(`chunk ${String(i)} cell`);
          const col = safeIndex(pair[0], `chunk ${String(i)} column index`);
          if (col <= lastCol) invalid('columns are not ascending');
          lastCol = col;
          rowCells[String(col)] = pair[1] as Cell;
        }
        cells[String(row)] = rowCells;
      }
    } else {
      invalid(`chunk ${String(i)} part`);
    }
  }

  try {
    return parseWorkbook({ sheets, styles });
  } catch (e) {
    if (isInvalid(e)) invalid(e.message);
    throw e;
  }
}
