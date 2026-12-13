/**
 * `SheetEditorView` and `createSheetBinding` (LLD Part 3 §3, §8, §12): the view on a headless
 * Univer, and the binding with a real `SheetSyncClient` and a fake session. The full plugin set
 * needs a canvas, so `createUniver` (univerSetup.ts) is replaced by a headless handle.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { IUniverInstanceService, type Workbook as UniverWorkbook } from '@univerjs/core';
import { newClientId, newEpoch } from '@open-docex/shared/ids';
import type { RemoteMsg, SubmitMsg } from '@open-docex/shared/protocol';
import { SheetOtType } from '@open-docex/shared/sheet';
import type { SheetOp, Workbook } from '@open-docex/shared/sheet';
import type { LoadInfo } from '../../../src/load/ChunkLoader.js';
import type { MountContext } from '../../../src/mount.js';
import { withDefaults, type MountOptions } from '../../../src/options.js';
import type { DocumentId } from '@open-docex/shared/ids';
import type { BindingContext } from '../../../src/session/ports.js';
import { SheetEditorView, createSheetBinding } from '../../../src/sheet/SheetEditorView.js';
import { CLIENT_ID, fixtureModel, headlessHandle, plain } from './helpers.js';

const tick = async (): Promise<void> => {
  await new Promise((r) => setTimeout(r, 0));
};
const OTHER = newClientId();
const rawCell = (handle: ReturnType<typeof headlessHandle>, unit: string, sheet: string, r: number, c: number): unknown =>
  plain(handle.univer.__getInjector().get(IUniverInstanceService).getUnit<UniverWorkbook>(unit)?.getSheetBySheetId(sheet)?.getCellRaw(r, c));

const disposers: Array<() => void> = [];
afterEach(() => {
  for (const d of disposers.splice(0)) d();
  document.body.replaceChildren();
});

describe('SheetEditorView', () => {
  function view(model: Workbook = fixtureModel()): { view: SheetEditorView; handle: ReturnType<typeof headlessHandle>; ops: SheetOp[][]; model: Workbook } {
    const handle = headlessHandle();
    const ops: SheetOp[][] = [];
    const host = document.createElement('div');
    const v = new SheetEditorView(host, { clientId: CLIENT_ID, shadow: () => model, onLocalOps: (o) => ops.push([...o]), createUniver: handle.create, hiddenMenuIds: ['x.menu'] });
    disposers.push(() => v.destroy());
    return { view: v, handle, ops, model };
  }

  it('has no bridge before the first load', () => {
    const { view: v } = view();
    expect(() => v.bridge).toThrow('no document is loaded');
    expect(v.unitId).toBeNull();
  });

  it('the first load boots Univer in the host with the hidden menus, creates the unit from the model and attaches the bridge', () => {
    const { view: v, handle, model } = view();
    v.load(model);
    expect(handle.options).toHaveLength(1);
    expect(handle.options[0]?.hiddenMenuIds).toEqual(['x.menu']);
    expect(handle.options[0]?.host).toBeInstanceOf(HTMLElement);
    expect(v.unitId).toBe('odx-wb-1');
    expect(handle.units).toEqual(['odx-wb-1']);
    expect(v.bridge.unitId).toBe('odx-wb-1');
    expect(rawCell(handle, 'odx-wb-1', 'sh1', 0, 2)).toMatchObject({ v: 3, f: '=A1+B1' });
  });

  it('a later load disposes the old unit and creates a new one (§3), and the same Univer and bridge go on', () => {
    const { view: v, handle, model } = view();
    v.load(model);
    const bridge = v.bridge;
    const changed = fixtureModel();
    const sh = changed.sheets[0];
    if (sh === undefined) throw new Error('fixture');
    sh.cells['0'] = { '0': { v: 'reloaded' } };
    v.load(changed);
    expect(handle.options).toHaveLength(1);
    expect(handle.units).toEqual(['odx-wb-2']);
    expect(v.unitId).toBe('odx-wb-2');
    expect(v.bridge).toBe(bridge);
    expect(bridge.unitId).toBe('odx-wb-2');
    expect(rawCell(handle, 'odx-wb-2', 'sh1', 0, 0)).toMatchObject({ v: 'reloaded' });
  });

  it('an edit in the new unit is captured, and the old unit’s events are gone', async () => {
    const { view: v, handle, ops, model } = view();
    v.load(model);
    v.load(model);
    handle.api.syncExecuteCommand('sheet.mutation.set-range-values', { unitId: 'odx-wb-2', subUnitId: 'sh1', cellValue: { 9: { 9: { v: 'x', t: 1 } } } });
    await Promise.resolve();
    expect(ops).toEqual([[{ type: 'setCells', sheetId: 'sh1', cells: [{ r: 9, c: 9, v: 'x', f: null }] }]]);
  });

  it('setReadOnly before the first load locks the unit created later; after it, it toggles', () => {
    const { view: v, handle, model } = view();
    v.setReadOnly(true);
    v.load(model);
    const edit = (): boolean => handle.api.syncExecuteCommand('sheet.mutation.set-range-values', { unitId: 'odx-wb-1', subUnitId: 'sh1', cellValue: { 9: { 9: { v: 'x', t: 1 } } } });
    expect(edit()).toBe(false);
    v.setReadOnly(false);
    expect(edit()).toBe(true);
    v.setReadOnly(true);
    expect(edit()).toBe(false);
  });

  it('destroy disposes Univer and the bridge, is idempotent, and a load after it does nothing', () => {
    const { view: v, handle, model } = view();
    v.load(model);
    v.destroy();
    v.destroy();
    expect(handle.disposed()).toBe(true);
    expect(() => v.bridge).toThrow();
    v.load(model);
    expect(handle.options).toHaveLength(1);
  });

  it('destroy before any load is fine', () => {
    const { view: v } = view();
    expect(() => v.destroy()).not.toThrow();
  });
});

describe('createSheetBinding', () => {
  function setup(opts: Partial<MountOptions> = {}): {
    binding: ReturnType<typeof createSheetBinding>;
    handle: ReturnType<typeof headlessHandle>;
    sent: SubmitMsg[];
    syncs: Array<{ pendingCount: number; confirmedRev: number }>;
    b: BindingContext;
    container: HTMLElement;
    epoch: ReturnType<typeof newEpoch>;
  } {
    const handle = headlessHandle();
    const container = document.createElement('div');
    document.body.append(container);
    const sent: SubmitMsg[] = [];
    const syncs: Array<{ pendingCount: number; confirmedRev: number }> = [];
    const b: BindingContext = {
      clientId: newClientId(),
      send: (m) => {
        sent.push(m as SubmitMsg);
        return true;
      },
      connected: () => true,
      notify: vi.fn(),
      reportError: vi.fn(),
      activity: vi.fn(),
      emitSync: (e) => syncs.push(e),
      reload: vi.fn(),
    };
    const ctx = { container, options: withDefaults({ url: 'ws://x', documentId: 'd' as DocumentId, kind: 'sheet', ...opts }) } as unknown as MountContext;
    const binding = createSheetBinding(ctx, b, { createUniver: handle.create });
    disposers.push(() => binding.destroy());
    return { binding, handle, sent, syncs, b, container, epoch: newEpoch() };
  }
  const info = (epoch: ReturnType<typeof newEpoch>, readOnly = false): LoadInfo => ({ epoch, rev: 0, kind: 'sheet', access: readOnly ? 'view' : 'edit', readOnly, unsupported: [] });

  it('hides the ribbon items that toolbar.sheet.items leaves out, and none by default (§2.1, S-59)', () => {
    const all = setup();
    expect(all.handle.options).toEqual([]);
    all.binding.show(fixtureModel(), info(all.epoch));
    expect(all.handle.options[0]?.hiddenMenuIds).toEqual([]);
    const some = setup({ ui: { toolbar: { sheet: { items: ['bold', 'italic'] } } } });
    some.binding.show(fixtureModel(), info(some.epoch));
    const hidden = some.handle.options[0]?.hiddenMenuIds ?? [];
    expect(hidden).toContain('sheet.command.set-range-underline');
    expect(hidden).toContain('sheet.menu.paste');
    expect(hidden).not.toContain('sheet.command.set-range-bold');
    expect(hidden).not.toContain('sheet.command.set-range-italic');
  });

  it('assembles the row chunks of the load with SheetOtType (§5, §9.8)', () => {
    const { binding } = setup();
    const model = fixtureModel();
    const chunks = SheetOtType.chunk(model, { sheetRows: 2, maxBytes: 1 << 20 } as never);
    expect(chunks.length).toBeGreaterThan(2);
    const wb = binding.assembler.assemble(chunks);
    expect(plain(wb.sheets[0]?.cells['4'])).toEqual(plain(model.sheets[0]?.cells['4']));
  });

  it('show creates the unit from the snapshot; the sync client starts from it as its shadow (S-56 `workbook()`)', () => {
    const { binding, handle, epoch } = setup();
    const snapshot = fixtureModel();
    binding.show(snapshot, info(epoch));
    expect(handle.units).toEqual(['odx-wb-1']);
    binding.sync.start({ epoch, rev: 0, readOnly: false });
    expect(binding.sync.resumeInfo()).toEqual({ epoch, rev: 0 });
  });

  it('a local edit goes to the server as a submit with the captured ops, and the ack confirms it', async () => {
    const { binding, handle, sent, syncs, epoch } = setup();
    binding.show(fixtureModel(), info(epoch));
    binding.sync.start({ epoch, rev: 0, readOnly: false });
    handle.api.syncExecuteCommand('sheet.mutation.set-range-values', { unitId: 'odx-wb-1', subUnitId: 'sh1', cellValue: { 3: { 0: { v: 'typed', t: 1 } } } });
    await tick();
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ type: 'submit', epoch, baseRev: 0, ops: [{ type: 'setCells', sheetId: 'sh1', cells: [{ r: 3, c: 0, v: 'typed', f: null }] }] });
    expect(syncs.at(-1)).toEqual({ pendingCount: 1, confirmedRev: 0 });
    binding.sync.onAck({ type: 'ack', clientSeq: sent[0]?.clientSeq ?? 0, rev: 1 });
    expect(syncs.at(-1)).toEqual({ pendingCount: 0, confirmedRev: 1 });
  });

  it('a remote batch is shown in Univer, and not sent back', async () => {
    const { binding, handle, sent, epoch } = setup();
    binding.show(fixtureModel(), info(epoch));
    binding.sync.start({ epoch, rev: 0, readOnly: false });
    const ops: SheetOp[] = [{ type: 'setCells', sheetId: 'sh1', cells: [{ r: 3, c: 0, v: 'remote' }] }, { type: 'insertRows', sheetId: 'sh1', sheetName: 'Sheet1', at: 0, count: 1 }];
    const msg: RemoteMsg = { type: 'remote', fromRev: 0, ops, clientId: OTHER };
    binding.sync.onRemote(msg);
    await tick();
    expect(rawCell(handle, 'odx-wb-1', 'sh1', 4, 0)).toMatchObject({ v: 'remote' });
    expect(sent).toEqual([]);
    expect(binding.sync.resumeInfo()).toEqual({ epoch, rev: 2 });
  });

  it('a view session is locked: a local edit is cancelled and nothing is sent', async () => {
    const { binding, handle, sent, epoch } = setup();
    binding.show(fixtureModel(), info(epoch, true));
    binding.sync.start({ epoch, rev: 0, readOnly: true });
    expect(handle.api.syncExecuteCommand('sheet.mutation.set-range-values', { unitId: 'odx-wb-1', subUnitId: 'sh1', cellValue: { 3: { 0: { v: 'x', t: 1 } } } })).toBe(false);
    await tick();
    expect(sent).toEqual([]);
    binding.sync.setReadOnly(false, 'view');
    expect(handle.api.syncExecuteCommand('sheet.mutation.set-range-values', { unitId: 'odx-wb-1', subUnitId: 'sh1', cellValue: { 3: { 0: { v: 'x', t: 1 } } } })).toBe(true);
  });

  it('a reload shows the new snapshot in a new unit and starts the same client again', () => {
    const { binding, handle, epoch } = setup();
    binding.show(fixtureModel(), info(epoch));
    binding.sync.start({ epoch, rev: 0, readOnly: false });
    const next = fixtureModel();
    binding.show(next, { ...info(epoch), rev: 5 });
    expect(handle.units).toEqual(['odx-wb-2']);
    binding.sync.start({ epoch, rev: 5, readOnly: false });
    expect(binding.sync.resumeInfo()).toEqual({ epoch, rev: 5 });
  });

  it('attach moves the holder into the element the shell gives, and null removes it; destroy disposes Univer', () => {
    const { binding, handle, epoch } = setup();
    binding.show(fixtureModel(), info(epoch));
    const host = document.createElement('div');
    document.body.append(host);
    binding.attach?.(host);
    expect(host.querySelector('.odx-sheet-surface')).not.toBeNull();
    binding.attach?.(null);
    expect(host.querySelector('.odx-sheet-surface')).toBeNull();
    binding.attach?.(host);
    binding.destroy();
    expect(handle.disposed()).toBe(true);
    expect(host.querySelector('.odx-sheet-surface')).toBeNull();
  });

  it('keeps the unconfirmed ops across a reload as orphans, and replays them on the new unit when nothing was committed meanwhile (§6.2 N == R)', async () => {
    const { binding, handle, sent, epoch } = setup();
    binding.show(fixtureModel(), info(epoch));
    binding.sync.start({ epoch, rev: 0, readOnly: false });
    handle.api.syncExecuteCommand('sheet.mutation.set-range-values', { unitId: 'odx-wb-1', subUnitId: 'sh1', cellValue: { 3: { 0: { v: 'typed', t: 1 } } } });
    await tick();
    const orphans = binding.sync.exportOrphans();
    expect(orphans).not.toBeNull();
    binding.show(fixtureModel(), info(epoch));
    binding.sync.start({ epoch, rev: 0, readOnly: false });
    binding.sync.restoreOrphans(orphans, { epoch, rev: 0 });
    await tick();
    expect(rawCell(handle, 'odx-wb-2', 'sh1', 3, 0)).toMatchObject({ v: 'typed' });
    expect(sent.length).toBeGreaterThanOrEqual(2);
  });
});
