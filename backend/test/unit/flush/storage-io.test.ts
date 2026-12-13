// serializeModel and exportSnapshot (LLD Part 2 §12, §0.5 S-55): the model a flush or a recovery
// hands to the codec, for text and for sheets.
import path from 'node:path';
import { OpenDocexError } from '@open-docex/shared/errors';
import { asDocumentId } from '@open-docex/shared/ids';
import type { DocKind, FileFormat } from '@open-docex/shared/protocol';
import { SheetOtType } from '@open-docex/shared/sheet';
import { TextOtType } from '@open-docex/shared/text';
import { describe, expect, it } from 'vitest';
import type { FlushTarget } from '../../../src/core/seams.js';
import { exportSnapshot, serializeModel, type CodecExport } from '../../../src/flush/storage-io.js';
import { assetsDir, docKeyOf } from '../../../src/persistence/layout.js';
import { docJson } from '../core/harness.js';
import { oneSheet, S1 } from '../core/sheet-harness.js';

function codeOf(fn: () => unknown): string | undefined {
  try {
    fn();
  } catch (e) {
    return OpenDocexError.is(e) ? e.code : 'NOT_AN_ENGINE_ERROR';
  }
  return undefined;
}

describe('serializeModel', () => {
  it('serializes a sheet with SheetOtType.serializeSnapshot (S-55)', () => {
    const wb = oneSheet({ 0: { 0: { v: 'a', f: 'B1' } } });
    expect(serializeModel('sheet', wb)).toBe(SheetOtType.serializeSnapshot(wb));
    // JSON-safe: the codec gets `JSON.stringify(model)` and the mapper reads the same workbook back.
    expect(SheetOtType.deserializeSnapshot(JSON.parse(JSON.stringify(serializeModel('sheet', wb))))).toEqual(wb);
  });

  it('serializes text with TextOtType.serializeSnapshot, as before', () => {
    const doc = TextOtType.deserializeSnapshot(docJson('hello'));
    expect(serializeModel('text', doc)).toEqual(TextOtType.serializeSnapshot(doc));
    expect(TextOtType.deserializeSnapshot(serializeModel('text', doc)).textContent).toBe('hello');
  });

  it('rejects an unknown kind with DOCUMENT_UNSUPPORTED_CONTENT', () => {
    expect(codeOf(() => serializeModel('slides' as DocKind, {}))).toBe('DOCUMENT_UNSUPPORTED_CONTENT');
  });
});

describe('exportSnapshot', () => {
  const DOC_KEY = docKeyOf(asDocumentId('doc-1'));
  interface Seen {
    kind: DocKind;
    format: FileFormat;
    model: unknown;
    assetDir: string;
  }
  const make = (kind: DocKind, format: FileFormat): { target: FlushTarget; codec: CodecExport; seen: Seen[] } => {
    const seen: Seen[] = [];
    const target: FlushTarget = {
      documentId: asDocumentId('doc-1'),
      docKey: DOC_KEY,
      kind,
      ref: 'doc-1',
      format,
      epoch: 'e',
      currentSnapshot: () => ({ rev: 0, model: undefined }),
      compactAfterFlush: () => Promise.resolve(),
    };
    const codec: CodecExport = {
      export: (i) => {
        seen.push(i);
        return Promise.resolve(new Uint8Array([7]));
      },
    };
    return { target, codec, seen };
  };

  it('exports a sheet snapshot with the sheet kind, its format, the serialized workbook and the asset folder', async () => {
    const { target, codec, seen } = make('sheet', 'ods');
    const wb = oneSheet({ 2: { 3: { v: 4.5 } } });
    const bytes = await exportSnapshot(codec, '/data', target, wb);
    expect([...bytes]).toEqual([7]);
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ kind: 'sheet', format: 'ods', assetDir: assetsDir('/data', DOC_KEY) });
    expect(seen[0]?.model).toBe(SheetOtType.serializeSnapshot(wb));
    expect(path.basename(seen[0]?.assetDir ?? '')).toBe('assets');
    expect(wb.sheets[0]?.id).toBe(S1);
  });

  it('exports a text snapshot as before', async () => {
    const { target, codec, seen } = make('text', 'docx');
    const doc = TextOtType.deserializeSnapshot(docJson('abc'));
    await exportSnapshot(codec, '/data', target, doc);
    expect(seen[0]).toMatchObject({ kind: 'text', format: 'docx' });
    expect(seen[0]?.model).toEqual(TextOtType.serializeSnapshot(doc));
  });

  it('lets the codec’s error through', async () => {
    const { target } = make('sheet', 'xlsx');
    const failing: CodecExport = { export: () => Promise.reject(new OpenDocexError('CONVERSION_TIMEOUT')) };
    await expect(exportSnapshot(failing, '/data', target, oneSheet())).rejects.toMatchObject({ code: 'CONVERSION_TIMEOUT' });
  });
});
