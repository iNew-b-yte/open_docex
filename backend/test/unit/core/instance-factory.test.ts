// DocumentInstanceFactory (LLD Part 2 §8.3; §0.5 S-55): the kind of each file format, the policy of
// each kind, and the instances it builds. V1 rejected sheet formats; V2 gives them the sheet policy.
import { OpenDocexError } from '@open-docex/shared/errors';
import { asDocumentId } from '@open-docex/shared/ids';
import type { DocKind, FileFormat } from '@open-docex/shared/protocol';
import { SheetOtType } from '@open-docex/shared/sheet';
import { TextOtType } from '@open-docex/shared/text';
import { afterEach, describe, expect, it } from 'vitest';
import { DocumentInstanceFactory } from '../../../src/core/instance-factory.js';
import { makeHarness, type Harness } from './harness.js';

let harnesses: Harness[] = [];
async function factory(...a: Parameters<typeof makeHarness>): Promise<{ f: DocumentInstanceFactory; h: Harness }> {
  const h = await makeHarness(...a);
  harnesses.push(h);
  return { f: new DocumentInstanceFactory(h.deps), h };
}
afterEach(async () => {
  for (const h of harnesses) await h.dispose();
  harnesses = [];
});

function codeOf(fn: () => unknown): string | undefined {
  try {
    fn();
  } catch (e) {
    return OpenDocexError.is(e) ? e.code : 'NOT_AN_ENGINE_ERROR';
  }
  return undefined;
}

describe('DocumentInstanceFactory.kindOf', () => {
  it.each<[FileFormat, DocKind]>([
    ['docx', 'text'],
    ['odt', 'text'],
    ['xlsx', 'sheet'],
    ['ods', 'sheet'],
  ])('%s is a %s document', async (format, kind) => {
    const { f } = await factory();
    expect(f.kindOf(format)).toBe(kind);
  });

  it('rejects any other value with DOCUMENT_UNSUPPORTED_CONTENT', async () => {
    const { f } = await factory();
    expect(codeOf(() => f.kindOf('pdf' as FileFormat))).toBe('DOCUMENT_UNSUPPORTED_CONTENT');
    expect(codeOf(() => f.kindOf('' as FileFormat))).toBe('DOCUMENT_UNSUPPORTED_CONTENT');
  });
});

describe('DocumentInstanceFactory.policyFor', () => {
  it('gives the text policy for text and the sheet policy for sheets, the same object each time', async () => {
    const { f } = await factory();
    const text = f.policyFor('text');
    const sheet = f.policyFor('sheet');
    expect(text.kind).toBe('text');
    expect(text.ot).toBe(TextOtType);
    expect(text).not.toHaveProperty('supersededOf');
    expect(sheet.kind).toBe('sheet');
    expect(sheet.ot).toBe(SheetOtType);
    expect(sheet).toHaveProperty('supersededOf');
    expect(f.policyFor('text')).toBe(text);
    expect(f.policyFor('sheet')).toBe(sheet);
  });

  it('gives both policies the configured chunk limits', async () => {
    const { f } = await factory({ config: { load: { chunk: { textBlocks: 7, sheetRows: 11, maxBytes: 65_536 } } } });
    const limits = { textBlocks: 7, sheetRows: 11, maxBytes: 65_536 };
    expect(f.policyFor('text').chunkLimits).toEqual(limits);
    expect(f.policyFor('sheet').chunkLimits).toEqual(limits);
  });

  it('uses the default sheetRows (500) and maxBytes (262 144) with no configuration', async () => {
    const { f } = await factory();
    expect(f.policyFor('sheet').chunkLimits).toMatchObject({ sheetRows: 500, maxBytes: 262_144 });
  });

  it('gives the sheet policy the built-in blank workbook, and no assets', async () => {
    const { f } = await factory();
    expect(f.policyFor('sheet').emptySnapshot()).toMatchObject({ sheets: [{ name: 'Sheet1', rowCount: 1000, colCount: 26 }] });
    expect(f.policyFor('sheet').assetRefs([])).toEqual([]);
  });

  it('rejects an unknown kind', async () => {
    const { f } = await factory();
    expect(codeOf(() => f.policyFor('slides' as DocKind))).toBe('DOCUMENT_UNSUPPORTED_CONTENT');
  });
});

describe('DocumentInstanceFactory.create', () => {
  it.each<[FileFormat, DocKind]>([
    ['docx', 'text'],
    ['odt', 'text'],
    ['xlsx', 'sheet'],
    ['ods', 'sheet'],
  ])('builds a LOADING %s instance of kind %s with that kind’s policy', async (format, kind) => {
    const { f } = await factory();
    const inst = f.create(asDocumentId(`d.${format}`), { ref: `d.${format}`, format });
    expect(inst.state).toBe('LOADING');
    expect(inst.kind).toBe(kind);
    expect(inst.format).toBe(format);
    expect(inst.policy).toBe(f.policyFor(kind));
  });

  it('keeps the instance hooks', async () => {
    const { f } = await factory();
    const closed: string[] = [];
    const inst = f.create(asDocumentId('d.xlsx'), { ref: 'd.xlsx', format: 'xlsx' }, { onClosed: (i) => closed.push(i.documentId) });
    await expect(inst.load()).rejects.toMatchObject({ code: 'DOCUMENT_NOT_FOUND' }); // nothing in storage
    expect(closed).toEqual(['d.xlsx']);
  });
});
