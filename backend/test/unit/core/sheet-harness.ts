/**
 * Helpers for the sheet-kind unit tests (V2-03): small workbooks, `setCells` ops, a fake codec whose
 * file bytes are the workbook as JSON, and a harness that is `makeHarness` with that codec. The text
 * harness (`harness.ts`) is untouched.
 */
import { asDocumentId, type DocumentId } from '@open-docex/shared/ids';
import type { Chunk } from '@open-docex/shared/ot';
import type { FileFormat } from '@open-docex/shared/protocol';
import { SheetOtType, type Cell, type CellPatch, type Sheet, type SheetOp, type Workbook } from '@open-docex/shared/sheet';
import { waitFor } from '../../wait-for.js';
import type { WiredCodec } from '../../../src/core/core-entry.js';
import type { BlankSheet } from '../../../src/core/kind-policy.js';
import type { CodecImportResult } from '../../../src/core/seams.js';
import { makeHarness, type HarnessOptions } from './harness.js';

/** Sheet ids used by the tests (the model allows `[A-Za-z0-9_-]{1,64}`). */
export const S1 = 'sheet-one';
export const S2 = 'sheet-two';

/**
 * A blank spreadsheet for tests that need one. These values are test data: no document defines the
 * blank workbook of the product, so nothing in `src` has this definition.
 */
export const TEST_BLANK: BlankSheet = { name: 'Tab', rowCount: 7, colCount: 5 };

/** A sheet with the given populated cells (`cells[row][col]`), `rows` by `cols` in size. */
export function sheetOf(id: string, name: string, order: string, cells: Record<number, Record<number, Cell>> = {}, rows = 20, cols = 10): unknown {
  return {
    id,
    name,
    order,
    rowCount: rows,
    colCount: cols,
    cells: Object.fromEntries(Object.entries(cells).map(([r, row]) => [r, Object.fromEntries(Object.entries(row).map(([c, cell]) => [c, cell]))])),
    merges: [],
    colWidths: {},
    rowHeights: {},
    frozen: { rows: 0, cols: 0 },
  };
}

/** A validated workbook (null-prototype dictionaries, as `deserializeSnapshot` builds them). */
export function workbookOf(sheets: unknown[], styles: Record<string, unknown> = {}): Workbook {
  return SheetOtType.deserializeSnapshot({ sheets, styles });
}

/** One sheet `S1` named `Data` with the given cells. */
export function oneSheet(cells: Record<number, Record<number, Cell>> = {}): Workbook {
  return workbookOf([sheetOf(S1, 'Data', 'a', cells)]);
}

/** A `setCells` op. */
export function set(sheetId: string, ...cells: CellPatch[]): Extract<SheetOp, { type: 'setCells' }> {
  return { type: 'setCells', sheetId, cells };
}

/** The cell at `r`, `c` of sheet `sheetId`, or `undefined`. */
export function cellAt(wb: Workbook, sheetId: string, r: number, c: number): Cell | undefined {
  const s: Sheet | undefined = wb.sheets.find((x) => x.id === sheetId);
  return s?.cells[String(r)]?.[String(c)];
}

/** The workbook a load carried (the `load-chunk` data of the session). */
export function assembleLoad(chunks: Array<{ seq: number; data: unknown }>): Workbook {
  return SheetOtType.assemble(chunks as Chunk<never>[]);
}

/**
 * A fake codec for sheets: the file bytes are the workbook as JSON. `import` reads them, `export`
 * writes the model it is given. Every export is recorded.
 */
export class FakeSheetCodec implements WiredCodec {
  imports = 0;
  exports: Array<{ kind: string; format: FileFormat; model: unknown }> = [];
  closed = false;
  exportError: Error | null = null;

  import(i: { bytes: Uint8Array; format: FileFormat; assetDir: string }): Promise<CodecImportResult> {
    this.imports++;
    return Promise.resolve({ kind: 'sheet', snapshot: JSON.parse(new TextDecoder().decode(i.bytes)) as unknown, findings: [], assetIds: [] });
  }

  export(i: { kind: string; format: FileFormat; model: unknown }): Promise<Uint8Array> {
    if (this.exportError !== null) return Promise.reject(this.exportError);
    this.exports.push({ kind: i.kind, format: i.format, model: i.model });
    return Promise.resolve(new TextEncoder().encode(JSON.stringify(i.model)));
  }

  probe(): Promise<void> {
    return Promise.resolve();
  }

  close(): Promise<void> {
    this.closed = true;
    return Promise.resolve();
  }
}

/** `makeHarness` with the sheet codec in place of the text one, and sheet helpers. */
export async function makeSheetHarness(o: HarnessOptions = {}) {
  const h = await makeHarness(o);
  const codec = new FakeSheetCodec();
  h.deps.codec = codec; // the factory holds this very object
  return Object.assign(h, {
    sheetCodec: codec,
    /** Puts a workbook in storage as `name` (any extension) and returns its document ID. */
    sheetFile(name: string, wb: Workbook, version?: string): DocumentId {
      h.storage.setFile(name, new TextEncoder().encode(JSON.stringify(SheetOtType.serializeSnapshot(wb))), version);
      return asDocumentId(name);
    },
    /** Joins as an `xlsx` document, says hello and waits until the load is done. */
    async openSheet(documentId: DocumentId, clientId: string, access: 'edit' | 'view' = 'edit', format: FileFormat = 'xlsx') {
      const sid = h.join(documentId, access, format);
      h.hello(sid, clientId);
      await waitFor(() => {
        if (h.sink.of(sid, 'load-done').length === 0) throw new Error('not loaded');
      });
      const start = h.sink.of(sid, 'load-start')[0];
      if (start === undefined) throw new Error('no load-start');
      return { sid, epoch: start.epoch, rev: start.rev };
    },
    /** The workbook a session received in its (last) load. */
    loadedWorkbook(sid: string): Workbook {
      const all = h.sink.messages(sid);
      const startAt = all.map((m) => m.type).lastIndexOf('load-start');
      const chunks = all.slice(startAt).flatMap((m) => (m.type === 'load-chunk' ? [{ seq: m.seq, data: m.data }] : []));
      return assembleLoad(chunks);
    },
  });
}

export type SheetHarness = Awaited<ReturnType<typeof makeSheetHarness>>;
