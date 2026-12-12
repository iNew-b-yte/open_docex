// documents.create for the sheet kind (LLD Part 2 §2.6, HLD §10.6, §0.5 S-55): the sheet policy's
// empty snapshot goes through the codec and into storage. The blank workbook's content is test
// data here (see `TEST_BLANK`): no document defines it, so the Core has no built-in one.
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { SheetOtType, type Workbook } from '@open-docex/shared/sheet';
import { afterEach, describe, expect, it } from 'vitest';
import { InProcessEngineChannel } from '../../../src/channel/in-process-engine-channel.js';
import { createCoreWiring, type CoreWiringOptions } from '../../../src/core/core-entry.js';
import { CoreRuntime } from '../../../src/core/core-runtime.js';
import { engineError } from '../../../src/errors/engine-error.js';
import { LocalFsStorage } from '../../../src/storage/local-fs-storage.js';
import { isLocalRef } from '../../../src/storage/storage-router.js';
import { FakeStorage } from '../../../test-kit/storage/fake-storage.js';
import { FakeSheetCodec, TEST_BLANK } from './sheet-harness.js';
import { TextFileCodec } from './wiring-fakes.js';

const dirs: string[] = [];
afterEach(async () => {
  for (const d of dirs.splice(0)) await rm(d, { recursive: true, force: true });
});

async function setup(o: { storage?: FakeStorage; blankSheet?: CoreWiringOptions['blankSheet']; noBlank?: boolean } = {}) {
  const dataDir = await mkdtemp(path.join(tmpdir(), 'odx-entry-sheet-'));
  dirs.push(dataDir);
  const codec = new FakeSheetCodec();
  const blank = o.noBlank === true ? undefined : (o.blankSheet ?? TEST_BLANK);
  const wiring = createCoreWiring({
    codec: () => codec,
    importModule: () => Promise.resolve({ default: { dataDir, ...(o.storage !== undefined ? { storage: o.storage } : {}) } }),
    ...(blank !== undefined ? { blankSheet: blank } : {}),
  });
  const [main, coreSide] = InProcessEngineChannel.pair();
  const runtime = new CoreRuntime(wiring.wrap(coreSide), { services: wiring.services });
  const boot = (): Promise<unknown> => runtime.boot({ workerConfigModule: path.resolve('worker-config.mjs'), logLevel: 'error' });
  return { dataDir, codec, main, runtime, boot };
}

type Created = { ref: string };

describe('documents.create with kind sheet', () => {
  it('exports the sheet policy’s empty snapshot through the codec and creates the file in the built-in local storage', async () => {
    const t = await setup();
    await t.boot();
    const made = (await t.main.call('documents.create', { kind: 'sheet', format: 'xlsx', name: 'Budget', target: 'storage' })) as Created;
    expect(typeof made.ref).toBe('string');
    expect(made.ref).toMatch(/\.xlsx$/);
    expect(t.codec.exports).toHaveLength(1);
    const exported = t.codec.exports[0];
    expect(exported).toMatchObject({ kind: 'sheet', format: 'xlsx' });
    // The model is the serialized empty snapshot: one empty sheet, as the blank defines it.
    const wb: Workbook = SheetOtType.deserializeSnapshot(exported?.model);
    expect(wb.sheets).toHaveLength(1);
    expect(wb.sheets[0]).toMatchObject({ name: TEST_BLANK.name, rowCount: TEST_BLANK.rowCount, colCount: TEST_BLANK.colCount, merges: [] });
    expect(Object.keys(wb.sheets[0]?.cells ?? {})).toEqual([]);
    expect(Object.keys(wb.styles)).toEqual([]);
    // What the codec returned is what was stored.
    const local = new LocalFsStorage({ root: path.join(t.dataDir, 'local-storage') });
    const read = await local.read(made.ref, { signal: new AbortController().signal, maxBytes: 1_000_000 });
    expect(JSON.parse(new TextDecoder().decode(read?.bytes))).toEqual(JSON.parse(JSON.stringify(exported?.model)));
    await t.runtime.shutdown(1000);
  });

  it('creates an ods too, and every call builds its own sheet id', async () => {
    const t = await setup();
    await t.boot();
    const a = (await t.main.call('documents.create', { kind: 'sheet', format: 'ods', name: 'A', target: 'storage' })) as Created;
    const b = (await t.main.call('documents.create', { kind: 'sheet', format: 'ods', name: 'B', target: 'storage' })) as Created;
    expect(a.ref).toMatch(/\.ods$/);
    expect(t.codec.exports.map((e) => e.format)).toEqual(['ods', 'ods']);
    const ids = t.codec.exports.map((e) => SheetOtType.deserializeSnapshot(e.model).sheets[0]?.id);
    expect(ids[0]).not.toBe(ids[1]);
    expect(b.ref).not.toBe(a.ref);
    await t.runtime.shutdown(1000);
  });

  it('with an adopter storage: target "storage" uses it, target "local" gives a { $local } ref', async () => {
    const storage = new FakeStorage();
    const t = await setup({ storage });
    await t.boot();
    const a = (await t.main.call('documents.create', { kind: 'sheet', format: 'xlsx', name: 'A', target: 'storage' })) as { ref: unknown };
    expect(isLocalRef(a.ref)).toBe(false);
    expect(storage.calls.filter((c) => c.op === 'create')).toHaveLength(1);
    const b = (await t.main.call('documents.create', { kind: 'sheet', format: 'ods', name: 'B', target: 'local' })) as { ref: unknown };
    expect(isLocalRef(b.ref)).toBe(true);
    expect(storage.calls.filter((c) => c.op === 'create')).toHaveLength(1);
    await t.runtime.shutdown(1000);
  });

  it('fails with CONFIG_INVALID when no blank spreadsheet is defined, and exports and creates nothing', async () => {
    const storage = new FakeStorage();
    const t = await setup({ storage, noBlank: true });
    await t.boot();
    await expect(t.main.call('documents.create', { kind: 'sheet', format: 'xlsx', name: 'x', target: 'storage' })).rejects.toMatchObject({ code: 'CONFIG_INVALID' });
    expect(t.codec.exports).toEqual([]);
    expect(storage.calls).toEqual([]);
    // A text document is not affected by the missing sheet blank.
    await expect(t.main.call('documents.create', { kind: 'text', format: 'docx', name: 'x', target: 'storage' })).resolves.toBeDefined();
    await t.runtime.shutdown(1000);
  });

  it.each([
    ['an empty name', { name: '', rowCount: 10, colCount: 10 }],
    ['zero rows', { name: 'S', rowCount: 0, colCount: 10 }],
    ['too many columns', { name: 'S', rowCount: 10, colCount: 16_385 }],
  ])('fails with CONFIG_INVALID for a blank with %s, and creates nothing', async (_what, blankSheet) => {
    const storage = new FakeStorage();
    const t = await setup({ storage, blankSheet });
    await t.boot();
    await expect(t.main.call('documents.create', { kind: 'sheet', format: 'xlsx', name: 'x', target: 'storage' })).rejects.toMatchObject({ code: 'CONFIG_INVALID' });
    expect(t.codec.exports).toEqual([]);
    expect(storage.calls).toEqual([]);
    await t.runtime.shutdown(1000);
  });

  it('passes the codec error through, and creates nothing', async () => {
    const storage = new FakeStorage();
    const t = await setup({ storage });
    await t.boot();
    t.codec.exportError = engineError('CONVERSION_TIMEOUT');
    await expect(t.main.call('documents.create', { kind: 'sheet', format: 'xlsx', name: 'x', target: 'storage' })).rejects.toMatchObject({ code: 'CONVERSION_TIMEOUT' });
    expect(storage.calls).toEqual([]);
    await t.runtime.shutdown(1000);
  });

  it('reports a failing storage as STORAGE_WRITE_FAILED', async () => {
    const storage = new FakeStorage();
    const t = await setup({ storage });
    await t.boot();
    storage.failNext('create');
    await expect(t.main.call('documents.create', { kind: 'sheet', format: 'xlsx', name: 'x', target: 'storage' })).rejects.toMatchObject({ code: 'STORAGE_WRITE_FAILED' });
    await t.runtime.shutdown(1000);
  });

  it('a kind that does not match the format is still CONFIG_INVALID, before anything is built', async () => {
    const t = await setup();
    await t.boot();
    await expect(t.main.call('documents.create', { kind: 'sheet', format: 'docx', name: 'x', target: 'storage' })).rejects.toMatchObject({ code: 'CONFIG_INVALID' });
    await expect(t.main.call('documents.create', { kind: 'text', format: 'ods', name: 'x', target: 'storage' })).rejects.toMatchObject({ code: 'CONFIG_INVALID' });
    expect(t.codec.exports).toEqual([]);
    await t.runtime.shutdown(1000);
  });
});

describe('documents.create with kind text (unchanged)', () => {
  it('still exports the text policy’s empty snapshot with the blank page, even when a sheet blank is configured', async () => {
    const dataDir = await mkdtemp(path.join(tmpdir(), 'odx-entry-sheet-'));
    dirs.push(dataDir);
    const text = new TextFileCodec();
    const wiring = createCoreWiring({
      codec: () => text,
      importModule: () => Promise.resolve({ default: { dataDir } }),
      blankSheet: TEST_BLANK,
    });
    const [main, coreSide] = InProcessEngineChannel.pair();
    const runtime = new CoreRuntime(wiring.wrap(coreSide), { services: wiring.services });
    await runtime.boot({ workerConfigModule: path.resolve('worker-config.mjs'), logLevel: 'error' });
    await main.call('documents.create', { kind: 'text', format: 'docx', name: 'T', target: 'storage' });
    expect(text.exports).toEqual(['']);
    await runtime.shutdown(1000);
  });
});
