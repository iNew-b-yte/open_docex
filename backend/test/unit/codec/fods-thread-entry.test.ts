// The thread entry's mapper picks FodtMapper or FodsMapper by file format (LLD Part 2 §14.1; §0.5 S-55).
// The worker-thread run with real LibreOffice is in backend/test/codec/thread-entry.lo.test.ts.
import { describe, expect, it } from 'vitest';
import type { FileFormat } from '@open-docex/shared/protocol';
import type { CodecMapper } from '../../../src/codec/codec-thread.js';
import { FormatMapper } from '../../../src/codec/codec-thread-entry.js';

function fake(name: string, calls: string[]): CodecMapper {
  return {
    import: (i) => {
      calls.push(`${name}.import(${i.format})`);
      return Promise.resolve({ kind: 'text', snapshot: name, findings: [], assetIds: [] });
    },
    export: (i) => {
      calls.push(`${name}.export(${i.format})`);
      return Promise.resolve();
    },
  };
}

const formats: Array<[FileFormat, 'text' | 'sheet']> = [
  ['docx', 'text'],
  ['odt', 'text'],
  ['xlsx', 'sheet'],
  ['ods', 'sheet'],
];

describe('FormatMapper', () => {
  it.each(formats)('import of %s goes to the %s mapper', async (format, which) => {
    const calls: string[] = [];
    const m = new FormatMapper(fake('text', calls), fake('sheet', calls));
    const r = await m.import({ format, flatXmlPath: 'x', assetDir: 'x', limits: {} as never, lo: {} as never });
    expect(r.snapshot).toBe(which);
    expect(calls).toEqual([`${which}.import(${format})`]);
  });

  it.each(formats)('export of %s goes to the %s mapper', async (format, which) => {
    const calls: string[] = [];
    const m = new FormatMapper(fake('text', calls), fake('sheet', calls));
    await m.export({ kind: which, format, model: {}, flatXmlPath: 'x', assetDir: 'x', limits: {} as never, lo: {} as never });
    expect(calls).toEqual([`${which}.export(${format})`]);
  });

  it('uses the real mappers by default: a sheet format reaches FodsMapper and a text format FodtMapper', async () => {
    const m = new FormatMapper();
    // FodsMapper refuses a text kind, and FodtMapper refuses a sheet kind, so each answer names its mapper.
    await expect(m.export({ kind: 'text', format: 'xlsx', model: {}, flatXmlPath: 'x', assetDir: 'x', limits: {} as never, lo: {} as never })).rejects.toMatchObject({ message: 'The sheet mapper writes only sheets' });
    await expect(m.export({ kind: 'sheet', format: 'docx', model: {}, flatXmlPath: 'x', assetDir: 'x', limits: {} as never, lo: {} as never })).rejects.toMatchObject({ code: 'CONVERSION_FAILED', message: 'Sheet documents are not supported yet' });
    await expect(m.import({ format: 'docx', flatXmlPath: 'x', assetDir: 'x', limits: {} as never, lo: {} as never })).rejects.not.toMatchObject({ message: 'The sheet mapper reads only xlsx and ods' });
  });
});
