// @vitest-environment jsdom
/**
 * The lazy sheet chunk in `mount` (LLD Part 3 §1, §3; §0.5 S-59): a text mount never imports
 * `sheet/*`, a sheet mount imports `./sheet/SheetEditorView.js` and connects only after it has
 * loaded, and a failed chunk is reported. Univer itself is replaced by a headless one, because
 * the real plugin set needs a canvas.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { IUniverInstanceService, type Workbook as UniverWorkbook } from '@univerjs/core';
import { newClientId, type DocumentId } from '@open-docex/shared/ids';
import type { ServerMessage, SubmitMsg } from '@open-docex/shared/protocol';
import { SheetOtType } from '@open-docex/shared/sheet';
import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDefaultSeams, createMount, type MountHandle, type SheetModule } from '../../src/mount.js';

/** The sheet chunk, loaded when a test asks for it (this file imports it statically nowhere, so the factory below counts real loads). */
const sheetChunk = (): Promise<typeof import('../../src/sheet/SheetEditorView.js')> => import('../../src/sheet/SheetEditorView.js');
import type { MountOptions } from '../../src/options.js';
import { socketFactory } from './fake-socket.js';
import { anyString, fixtureModel, headlessHandle } from './sheet/helpers.js';
import { installDomStubs } from './text-fixtures.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// A text mount must not run this factory: it is the module `mount` loads for sheets.
const imported = vi.hoisted(() => ({ count: 0 }));
vi.mock('../../src/sheet/SheetEditorView.js', async (importOriginal) => {
  imported.count++;
  return importOriginal();
});

const EPOCH = 'e'.repeat(22) as never;
const OTHER = newClientId();
const flush = (): Promise<void> => act(async () => {});

function setup(kind: MountOptions['kind'], loadSheet?: () => Promise<SheetModule>, extra: Partial<MountOptions> = {}) {
  installDomStubs();
  const f = socketFactory();
  const host = document.body.appendChild(document.createElement('div'));
  const handle: MountHandle = createMount(
    host,
    { url: 'wss://example.test/odx', documentId: 'doc-1' as DocumentId, kind, ...extra },
    createDefaultSeams({ createSocket: f.create, random: () => 0.5, onlineTarget: null, ...(loadSheet !== undefined ? { loadSheet } : {}) }),
  );
  return { f, host, handle };
}

function playSheetLoad(ws: { receive(m: ServerMessage): void }, rev = 0): void {
  const chunks = SheetOtType.chunk(fixtureModel(), { textBlocks: 100, sheetRows: 3, maxBytes: 1_000_000 });
  ws.receive({ type: 'load-start', epoch: EPOCH, rev, kind: 'sheet', access: 'edit', readOnly: false, totalChunks: chunks.length });
  for (const c of chunks) ws.receive({ type: 'load-chunk', seq: c.seq, data: c.data });
  ws.receive({ type: 'load-done', rev });
}

const submits = (ws: { messages: unknown[] }): SubmitMsg[] => ws.messages.filter((m) => (m as { type: string }).type === 'submit') as SubmitMsg[];

let live: MountHandle[] = [];
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
});
afterEach(async () => {
  for (const h of live) h.destroy();
  live = [];
  await flush();
  vi.useRealTimers();
  document.body.replaceChildren();
  vi.restoreAllMocks();
});

describe('mount: a text-only page never downloads Univer (§1)', () => {
  it('mount.ts has no static import of sheet/*, only the dynamic import of ./sheet/SheetEditorView.js', () => {
    const source = readFileSync(resolve(import.meta.dirname, '../../src/mount.ts'), 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/^\s*\/\/.*$/gm, '');
    expect(source.match(/^\s*import\b.*from\s+['"]\.\/sheet\//gm)).toBeNull();
    expect(source.match(/import\(['"]\.\/sheet\/[^'"]+['"]\)/g)).toEqual(["import('./sheet/SheetEditorView.js')"]);
  });
  it('a text mount does not import the sheet module at run time', async () => {
    expect(imported.count).toBe(0);
    const s = setup('text');
    live.push(s.handle);
    await flush();
    s.f.last().open();
    await flush();
    expect(imported.count).toBe(0);
  });
});

describe('mount: kind sheet loads the sheet chunk and connects after it', () => {
  it('imports ./sheet/SheetEditorView.js on start, by default', { timeout: 60_000 }, async () => {
    // The first load of Univer's UI packages takes real time, so this test runs on real timers.
    vi.useRealTimers();
    expect(imported.count).toBe(0);
    const s = setup('sheet');
    live.push(s.handle);
    await act(async () => {
      await vi.waitFor(() => expect(s.f.sockets).toHaveLength(1), { timeout: 50_000, interval: 25 });
    });
    expect(imported.count).toBe(1);
  });

  it('opens no socket until the chunk has loaded', async () => {
    let release: (m: SheetModule) => void = () => undefined;
    const s = setup('sheet', () => new Promise<SheetModule>((r) => (release = r)));
    live.push(s.handle);
    await flush();
    expect(s.f.sockets).toHaveLength(0);
    release(await sheetChunk());
    await flush();
    expect(s.f.sockets).toHaveLength(1);
  });

  it('destroy before the chunk has loaded never connects', async () => {
    let release: (m: SheetModule) => void = () => undefined;
    const s = setup('sheet', () => new Promise<SheetModule>((r) => (release = r)));
    await flush();
    s.handle.destroy();
    release(await sheetChunk());
    await flush();
    expect(s.f.sockets).toHaveLength(0);
  });

  it('a chunk that fails to load is reported to hooks.onError and the error event, and connects nothing', async () => {
    const onError = vi.fn();
    const s = setup('sheet', () => Promise.reject(new Error('chunk 404 https://cdn.example/secret?token=abc')), { hooks: { onError } });
    live.push(s.handle);
    const events: unknown[] = [];
    s.handle.on('error', (e) => events.push(e));
    await flush();
    expect(s.f.sockets).toHaveLength(0);
    expect(onError).toHaveBeenCalledTimes(1);
    expect(events).toEqual([{ code: 'CLIENT_CONNECT_FAILED', retryable: true, message: anyString(), terminal: true }]);
    expect(JSON.stringify(events)).not.toContain('secret');
  });

  it('a failed chunk shows the error screen, and Retry loads the chunk again and then connects (S-61)', async () => {
    let attempts = 0;
    const s = setup('sheet', async () => {
      attempts++;
      if (attempts === 1) throw new Error('chunk 404');
      const { createSheetBinding } = await sheetChunk();
      return { createSheetBinding: (ctx, b) => createSheetBinding(ctx, b, { createUniver: headlessHandle().create }) };
    });
    live.push(s.handle);
    await flush();
    expect(attempts).toBe(1);
    expect(s.f.sockets).toHaveLength(0);
    const retry = Array.from(s.host.querySelectorAll('button')).find((b) => b.textContent === 'Retry');
    expect(retry).toBeDefined();
    act(() => retry?.click());
    await act(async () => {
      await vi.waitFor(() => expect(s.f.sockets).toHaveLength(1));
    });
    expect(attempts).toBe(2);
    expect(Array.from(s.host.querySelectorAll('button')).some((b) => b.textContent === 'Retry')).toBe(false);
  });
});

describe('mount: a sheet document end to end (headless Univer)', () => {
  function sheetMount() {
    const handle = headlessHandle();
    const s = setup('sheet', async () => {
      const { createSheetBinding } = await sheetChunk();
      return { createSheetBinding: (ctx, b) => createSheetBinding(ctx, b, { createUniver: handle.create }) };
    });
    live.push(s.handle);
    return { ...s, univer: handle };
  }

  it('loads row chunks, shows the sheet in the editor host, submits a local edit and applies a remote one', async () => {
    const s = sheetMount();
    const ready: unknown[] = [];
    s.handle.on('ready', (e) => ready.push(e));
    await flush();
    const ws = s.f.last();
    ws.open();
    playSheetLoad(ws);
    await flush();
    expect(ready).toEqual([{ kind: 'sheet', access: 'edit', readOnly: false, unsupported: [] }]);
    expect(s.host.querySelector('.odx-root .odx-editor-host .odx-sheet-surface')).not.toBeNull();
    expect(s.univer.units).toEqual(['odx-wb-1']);

    s.univer.api.syncExecuteCommand('sheet.mutation.set-range-values', { unitId: 'odx-wb-1', subUnitId: 'sh1', cellValue: { 3: { 0: { v: 'typed', t: 1 } } } });
    await vi.advanceTimersByTimeAsync(0);
    await flush();
    expect(submits(ws)).toHaveLength(1);
    expect(submits(ws)[0]?.ops).toEqual([{ type: 'setCells', sheetId: 'sh1', cells: [{ r: 3, c: 0, v: 'typed', f: null }] }]);

    ws.receive({ type: 'ack', clientSeq: submits(ws)[0]?.clientSeq ?? 0, rev: 1 });
    ws.receive({ type: 'remote', fromRev: 1, ops: [{ type: 'setCells', sheetId: 'sh1', cells: [{ r: 4, c: 3, v: 'from other' }] }], clientId: OTHER });
    await flush();
    const sheet = s.univer.univer.__getInjector().get(IUniverInstanceService).getUnit<UniverWorkbook>('odx-wb-1');
    expect(sheet?.getSheetBySheetId('sh1')?.getCellRaw(4, 3)).toMatchObject({ v: 'from other' });
  });

  it('a view session shows the sheet locked and sends nothing', async () => {
    const s = sheetMount();
    await flush();
    const ws = s.f.last();
    ws.open();
    const chunks = SheetOtType.chunk(fixtureModel(), { textBlocks: 100, sheetRows: 100, maxBytes: 1_000_000 });
    ws.receive({ type: 'load-start', epoch: EPOCH, rev: 0, kind: 'sheet', access: 'view', readOnly: true, totalChunks: chunks.length });
    for (const c of chunks) ws.receive({ type: 'load-chunk', seq: c.seq, data: c.data });
    ws.receive({ type: 'load-done', rev: 0 });
    await flush();
    expect(s.univer.api.syncExecuteCommand('sheet.mutation.set-range-values', { unitId: 'odx-wb-1', subUnitId: 'sh1', cellValue: { 3: { 0: { v: 'x', t: 1 } } } })).toBe(false);
    await vi.advanceTimersByTimeAsync(0);
    expect(submits(ws)).toEqual([]);
  });

  it('destroy disposes Univer, closes the socket and removes the DOM', async () => {
    const s = sheetMount();
    await flush();
    const ws = s.f.last();
    ws.open();
    playSheetLoad(ws);
    await flush();
    s.handle.destroy();
    await flush();
    expect(s.univer.disposed()).toBe(true);
    expect(s.host.querySelector('.odx-root')).toBeNull();
    expect(ws.closedWith).toEqual({ code: 1000 });
  });

  it('a text document on a sheet mount is a CONFIG_INVALID (the kind check of §3 is unchanged)', async () => {
    const s = sheetMount();
    const errors: Array<{ code: string }> = [];
    s.handle.on('error', (e) => errors.push(e));
    await flush();
    const ws = s.f.last();
    ws.open();
    ws.receive({ type: 'load-start', epoch: EPOCH, rev: 0, kind: 'text', access: 'edit', readOnly: false });
    await flush();
    expect(errors.map((e) => e.code)).toEqual(['CONFIG_INVALID']);
  });
});

