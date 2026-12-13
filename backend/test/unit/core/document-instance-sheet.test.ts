// DocumentInstance with the sheet kind (LLD Part 2 §8.4, §15; §0.5 S-55, S-58): loading a workbook,
// applying batches in the FIFO loop, the superseded values in the audit event, the journal field that
// stores them, and replaying a sheet document's local state.
import { rm } from 'node:fs/promises';
import { asDocumentId, type DocumentId } from '@open-docex/shared/ids';
import { SheetOtType, type SheetOp } from '@open-docex/shared/sheet';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { waitFor } from '../../wait-for.js';
import { toEvent } from '../../../src/audit/audit-emitter.js';
import { withoutSuperseded } from '../../../src/core/document-instance.js';
import { Journal, type JournalEntry } from '../../../src/persistence/journal.js';
import { docKeyOf, journalDir } from '../../../src/persistence/layout.js';
import { cid, ins, makeHarness, spyJournal, textOf } from './harness.js';
import { cellAt, oneSheet, S1, S2, set, sheetOf, workbookOf, makeSheetHarness, type SheetHarness } from './sheet-harness.js';

let harnesses: Array<{ dispose(): Promise<void> }> = [];
async function harness(...a: Parameters<typeof makeSheetHarness>): Promise<SheetHarness> {
  const h = await makeSheetHarness(...a);
  harnesses.push(h);
  return h;
}
afterEach(async () => {
  vi.restoreAllMocks();
  for (const h of harnesses) await h.dispose();
  harnesses = [];
});

/** Every journal entry of a document, read after its instance was closed. */
async function journalOf(h: SheetHarness, id: DocumentId): Promise<JournalEntry[]> {
  await h.closeAll();
  const j = await Journal.open(journalDir(h.dataDir, docKeyOf(id)), { fsync: 'always' });
  const out: JournalEntry[] = [];
  for await (const e of j.read()) out.push(e);
  await j.close();
  return out;
}

const insertRows = (at: number, count = 1, sheetId = S1, sheetName = 'Data'): SheetOp => ({ type: 'insertRows', sheetId, sheetName, at, count });

describe('DocumentInstance: loading a sheet document', () => {
  it('imports an xlsx through the codec at rev 0, as a sheet, and streams the workbook', async () => {
    const h = await harness();
    const wb = oneSheet({ 0: { 0: { v: 'a' }, 1: { v: 2, f: 'A1' } }, 3: { 2: { v: true } } });
    const id = h.sheetFile('book.xlsx', wb);
    const { sid, rev } = await h.openSheet(id, 'cA');
    expect(rev).toBe(0);
    const inst = h.registry.get(id);
    expect(inst?.state).toBe('ACTIVE');
    expect(inst?.kind).toBe('sheet');
    expect(inst?.format).toBe('xlsx');
    expect(inst?.model).toEqual(wb);
    expect(h.sheetCodec.imports).toBe(1);
    const start = h.sink.of(sid, 'load-start')[0];
    expect(start).toMatchObject({ kind: 'sheet', rev: 0, access: 'edit', readOnly: false });
    expect(start?.totalChunks).toBe(h.sink.of(sid, 'load-chunk').length);
    expect(h.loadedWorkbook(sid)).toEqual(wb);
    expect(h.sink.messages(sid).at(-1)).toMatchObject({ type: 'load-done', rev: 0 });
    expect(h.meta.get(docKeyOf(id))).toMatchObject({ kind: 'sheet', format: 'xlsx', rev: 0, lastFlushedRev: 0 });
    expect(h.sink.events.some((e) => e.kind === 'document' && e.ev.state === 'loaded' && e.ev.source === 'storage')).toBe(true);
  });

  it('opens an ods the same way', async () => {
    const h = await harness();
    const id = h.sheetFile('book.ods', oneSheet({ 0: { 0: { v: 1 } } }));
    const { sid } = await h.openSheet(id, 'cA', 'edit', 'ods');
    expect(h.registry.get(id)?.format).toBe('ods');
    expect(h.sink.of(sid, 'load-start')[0]?.kind).toBe('sheet');
  });

  it('streams the rows in chunks of the configured sheetRows, and the chunks assemble to the workbook', async () => {
    const h = await harness({ config: { load: { chunk: { sheetRows: 2 } } } });
    const cells: Record<number, Record<number, { v: number }>> = {};
    for (let r = 0; r < 7; r++) cells[r] = { 0: { v: r } };
    const wb = oneSheet(cells);
    const id = h.sheetFile('big.xlsx', wb);
    const { sid } = await h.openSheet(id, 'cA');
    const rowChunks = h.sink.of(sid, 'load-chunk').filter((c) => (c.data as { part: string }).part === 'rows');
    expect(rowChunks.map((c) => (c.data as { rows: unknown[] }).rows.length)).toEqual([2, 2, 2, 1]);
    expect(h.loadedWorkbook(sid)).toEqual(wb);
  });

  it('writes the first snapshot as a sheet snapshot that deserializes back', async () => {
    const h = await harness();
    const wb = oneSheet({ 1: { 1: { v: 'x' } } });
    const id = h.sheetFile('book.xlsx', wb);
    await h.openSheet(id, 'cA');
    const snap = await h.deps.snapshots.read(docKeyOf(id));
    expect(snap).toMatchObject({ kind: 'sheet', rev: 0 });
    expect(SheetOtType.deserializeSnapshot(snap?.model)).toEqual(wb);
  });

  it('a file that is not a valid workbook fails with CONVERSION_FAILED', async () => {
    const h = await harness();
    h.storage.setFile('bad.xlsx', new TextEncoder().encode(JSON.stringify({ sheets: [], styles: {} })));
    const sid = h.join(asDocumentId('bad.xlsx'), 'edit', 'xlsx');
    await waitFor(() => expect(h.sink.of(sid, 'error')[0]?.code).toBe('CONVERSION_FAILED'));
  });

  it('a text codec result for an xlsx file fails with CONVERSION_FAILED (kinds must match)', async () => {
    const h = await makeHarness(); // the text FakeCodec
    harnesses.push(h);
    h.file('t.xlsx', 'plain text');
    const sid = h.join(asDocumentId('t.xlsx'), 'edit', 'xlsx');
    await waitFor(() => expect(h.sink.of(sid, 'error')[0]?.code).toBe('CONVERSION_FAILED'));
  });
});

describe('DocumentInstance: applying a sheet batch', () => {
  it('orders journal → ack → broadcast → audit → queue ack, with ack and remote in one send, as for text', async () => {
    const h = await harness();
    const j = spyJournal(h.order);
    const id = h.sheetFile('b.xlsx', oneSheet({ 0: { 0: { v: 'start' } } }));
    const a = await h.openSheet(id, 'cA');
    const b = await h.openSheet(id, 'cB');
    h.order.length = 0;
    const op = set(S1, { r: 0, c: 0, v: 'edit' });
    h.submit(a.sid, 'cA', 1, a.epoch, 0, [op]);
    await waitFor(() => expect(h.order).toContain('queue.ack'));
    expect(h.order).toEqual(['journal', 'send:ack', 'send:remote', 'audit', 'queue.ack']);
    expect(j.spy).toHaveBeenCalledTimes(1);
    const send = h.sink.events.filter((e) => e.kind === 'send').at(-1);
    expect(send?.kind === 'send' && send.frames.map((f) => f.sessionIds)).toEqual([[a.sid], [b.sid]]);
    expect(h.sink.of(a.sid, 'ack')).toEqual([{ type: 'ack', clientSeq: 1, rev: 1 }]);
    expect(h.sink.of(b.sid, 'remote')).toEqual([{ type: 'remote', fromRev: 0, ops: [op], clientId: cid('cA') }]);
    expect(cellAt(h.registry.get(id)?.model as never, S1, 0, 0)).toEqual({ v: 'edit' });
    expect(h.registry.get(id)?.rev).toBe(1);
    expect(h.flush.dirty).toBe(1);
    expect(h.audits).toHaveLength(1);
    expect(h.audits[0]).toMatchObject({ documentId: id, kind: 'sheet', rev: 1, fromRev: 0, clientId: cid('cA'), clientSeq: 1, sessionId: a.sid, replayed: false, ops: [op] });
  });

  it('counts rev by applied ops, and applies a batch of several ops in order', async () => {
    const h = await harness();
    const id = h.sheetFile('b.xlsx', oneSheet());
    const a = await h.openSheet(id, 'cA');
    h.submit(a.sid, 'cA', 1, a.epoch, 0, [set(S1, { r: 0, c: 0, v: 1 }), insertRows(0), set(S1, { r: 0, c: 0, v: 2 })]);
    await waitFor(() => expect(h.sink.of(a.sid, 'ack')).toHaveLength(1));
    expect(h.sink.of(a.sid, 'ack')[0]).toEqual({ type: 'ack', clientSeq: 1, rev: 3 });
    const inst = h.registry.get(id);
    expect(inst?.rev).toBe(3);
    // The first value moved down with the inserted row; the second op wrote the new row 0.
    expect(cellAt(inst?.model as never, S1, 1, 0)).toEqual({ v: 1 });
    expect(cellAt(inst?.model as never, S1, 0, 0)).toEqual({ v: 2 });
  });

  it('rebases a later batch over a concurrent structural op and acks it with committed', async () => {
    const h = await harness();
    const id = h.sheetFile('b.xlsx', oneSheet({ 2: { 0: { v: 'row 2' } } }));
    const a = await h.openSheet(id, 'cA');
    const b = await h.openSheet(id, 'cB');
    h.submit(a.sid, 'cA', 1, a.epoch, 0, [insertRows(0)]);
    h.submit(b.sid, 'cB', 1, b.epoch, 0, [set(S1, { r: 2, c: 0, v: 'edited' })]); // based on rev 0, before the insert
    await waitFor(() => expect(h.sink.of(b.sid, 'ack')).toHaveLength(1));
    expect(h.sink.of(b.sid, 'ack')[0]).toEqual({ type: 'ack', clientSeq: 1, rev: 2, committed: [set(S1, { r: 3, c: 0, v: 'edited' })] });
    expect(h.sink.of(a.sid, 'remote')[0]?.ops).toEqual([set(S1, { r: 3, c: 0, v: 'edited' })]);
    const model = h.registry.get(id)?.model as never;
    expect(cellAt(model, S1, 3, 0)).toEqual({ v: 'edited' });
    expect(cellAt(model, S1, 2, 0)).toBeUndefined();
  });

  it('an op that apply drops is left out of the journal entry and the ack says committed', async () => {
    const h = await harness();
    const id = h.sheetFile('b.xlsx', oneSheet());
    const a = await h.openSheet(id, 'cA');
    const good = set(S1, { r: 1, c: 1, v: 'ok' });
    h.submit(a.sid, 'cA', 1, a.epoch, 0, [set('no-such-sheet', { r: 0, c: 0, v: 1 }), good]);
    await waitFor(() => expect(h.sink.of(a.sid, 'ack')).toHaveLength(1));
    expect(h.sink.of(a.sid, 'ack')[0]).toEqual({ type: 'ack', clientSeq: 1, rev: 1, committed: [good] });
    expect(h.audits[0]?.ops).toEqual([good]);
  });

  it('an all-dropped batch is journaled with no ops, acked with committed: [], and neither broadcast nor audited', async () => {
    const h = await harness();
    const id = h.sheetFile('b.xlsx', oneSheet());
    const a = await h.openSheet(id, 'cA');
    const b = await h.openSheet(id, 'cB');
    h.submit(a.sid, 'cA', 1, a.epoch, 0, [set('no-such-sheet', { r: 0, c: 0, v: 1 })]);
    await waitFor(() => expect(h.sink.of(a.sid, 'ack')).toHaveLength(1));
    expect(h.sink.of(a.sid, 'ack')[0]).toEqual({ type: 'ack', clientSeq: 1, rev: 0, committed: [] });
    expect(h.sink.of(b.sid, 'remote')).toEqual([]);
    expect(h.audits).toEqual([]);
    const entries = await journalOf(h, id);
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ f: 0, r: 0, o: [], x: true, s: [] });
  });

  it('rejects a malformed op batch with PROTOCOL_OP_REJECTED, writes nothing and stays ACTIVE', async () => {
    const h = await harness();
    const j = spyJournal(h.order);
    const id = h.sheetFile('b.xlsx', oneSheet());
    const a = await h.openSheet(id, 'cA');
    h.submit(a.sid, 'cA', 1, a.epoch, 0, [{ type: 'setCells', sheetId: S1, cells: [{ r: -1, c: 0, v: 1 }] }]);
    await waitFor(() => expect(h.sink.of(a.sid, 'error')).toHaveLength(1));
    expect(h.sink.of(a.sid, 'error')[0]).toMatchObject({ code: 'PROTOCOL_OP_REJECTED', clientSeq: 1 });
    expect(j.spy).not.toHaveBeenCalled();
    expect(h.audits).toEqual([]);
    expect(h.registry.get(id)?.state).toBe('ACTIVE');
    expect(h.registry.get(id)?.rev).toBe(0);
  });

  it('acks a resent (clientId, clientSeq) once and does not apply or audit it again', async () => {
    const h = await harness();
    const id = h.sheetFile('b.xlsx', oneSheet());
    const a = await h.openSheet(id, 'cA');
    const op = set(S1, { r: 0, c: 0, v: 1 });
    h.submit(a.sid, 'cA', 1, a.epoch, 0, [op]);
    await waitFor(() => expect(h.sink.of(a.sid, 'ack')).toHaveLength(1));
    h.submit(a.sid, 'cA', 1, a.epoch, 0, [op]);
    await waitFor(() => expect(h.sink.of(a.sid, 'ack')).toHaveLength(2));
    expect(h.sink.of(a.sid, 'ack')[1]).toEqual(h.sink.of(a.sid, 'ack')[0]);
    expect(h.registry.get(id)?.rev).toBe(1);
    expect(h.audits).toHaveLength(1);
  });

  it('a view session cannot edit a sheet', async () => {
    const h = await harness();
    const id = h.sheetFile('b.xlsx', oneSheet());
    const v = await h.openSheet(id, 'cV', 'view');
    h.submit(v.sid, 'cV', 1, v.epoch, 0, [set(S1, { r: 0, c: 0, v: 1 })]);
    await waitFor(() => expect(h.sink.of(v.sid, 'error')[0]?.code).toBe('ACCESS_DENIED'));
    expect(h.audits).toEqual([]);
  });
});

describe('DocumentInstance: superseded values in the audit event (§15)', () => {
  it('reports null for a cell that was empty, and the previous cell (value, formula, style) otherwise', async () => {
    const h = await harness();
    const id = h.sheetFile('b.xlsx', workbookOf([sheetOf(S1, 'Data', 'a', { 1: { 1: { v: 4, f: 'A1+1', s: 'st1' } } })], { st1: { numFmt: '0.00' } }));
    const a = await h.openSheet(id, 'cA');
    h.submit(a.sid, 'cA', 1, a.epoch, 0, [set(S1, { r: 0, c: 0, v: 'new' }, { r: 1, c: 1, v: 5 })]);
    await waitFor(() => expect(h.audits).toHaveLength(1));
    expect(h.audits[0]?.superseded).toEqual([
      { sheetId: S1, row: 0, col: 0, previous: null },
      { sheetId: S1, row: 1, col: 1, previous: { v: 4, f: 'A1+1', s: 'st1' } },
    ]);
  });

  it('within one batch, a later op reports the value the earlier op wrote', async () => {
    const h = await harness();
    const id = h.sheetFile('b.xlsx', oneSheet({ 0: { 0: { v: 'start' } } }));
    const a = await h.openSheet(id, 'cA');
    h.submit(a.sid, 'cA', 1, a.epoch, 0, [set(S1, { r: 0, c: 0, v: 'first' }), set(S1, { r: 0, c: 0, v: 'second' }), set(S1, { r: 0, c: 0, f: 'B1' })]);
    await waitFor(() => expect(h.audits).toHaveLength(1));
    expect(h.audits[0]?.superseded).toEqual([
      { sheetId: S1, row: 0, col: 0, previous: { v: 'start' } },
      { sheetId: S1, row: 0, col: 0, previous: { v: 'first' } },
      { sheetId: S1, row: 0, col: 0, previous: { v: 'second' } },
    ]);
    expect(cellAt(h.registry.get(id)?.model as never, S1, 0, 0)).toEqual({ v: 'second', f: 'B1' });
  });

  it('across batches, the next batch reports the earlier batch’s value', async () => {
    const h = await harness();
    const id = h.sheetFile('b.xlsx', oneSheet());
    const a = await h.openSheet(id, 'cA');
    h.submit(a.sid, 'cA', 1, a.epoch, 0, [set(S1, { r: 2, c: 2, v: 'one' })]);
    h.submit(a.sid, 'cA', 2, a.epoch, 1, [set(S1, { r: 2, c: 2, v: 'two' })]);
    await waitFor(() => expect(h.audits).toHaveLength(2));
    expect(h.audits.map((e) => e.superseded)).toEqual([
      [{ sheetId: S1, row: 2, col: 2, previous: null }],
      [{ sheetId: S1, row: 2, col: 2, previous: { v: 'one' } }],
    ]);
  });

  it('two clients on the same cell: the later one in FIFO order wins, and the earlier value is superseded (HLD §8.3)', async () => {
    const h = await harness();
    const id = h.sheetFile('b.xlsx', oneSheet({ 0: { 0: { v: 'base' } } }));
    const a = await h.openSheet(id, 'cA');
    const b = await h.openSheet(id, 'cB');
    h.submit(a.sid, 'cA', 1, a.epoch, 0, [set(S1, { r: 0, c: 0, v: 'from A' })]);
    h.submit(b.sid, 'cB', 1, b.epoch, 0, [set(S1, { r: 0, c: 0, v: 'from B' })]); // concurrent: also based on rev 0
    await waitFor(() => expect(h.audits).toHaveLength(2));
    expect(cellAt(h.registry.get(id)?.model as never, S1, 0, 0)).toEqual({ v: 'from B' });
    expect(h.audits.map((e) => [e.clientId, e.superseded])).toEqual([
      [cid('cA'), [{ sheetId: S1, row: 0, col: 0, previous: { v: 'base' } }]],
      [cid('cB'), [{ sheetId: S1, row: 0, col: 0, previous: { v: 'from A' } }]],
    ]);
    // B's batch was rebased over A's: it is acked with committed, and A gets it as a remote.
    expect(h.sink.of(b.sid, 'ack')[0]?.committed).toEqual([set(S1, { r: 0, c: 0, v: 'from B' })]);
    expect(h.sink.of(a.sid, 'remote')[0]?.ops).toEqual([set(S1, { r: 0, c: 0, v: 'from B' })]);
  });

  it('a style change and a value change of one cell both survive (L-4), and the style op reports the value cell', async () => {
    const h = await harness();
    const id = h.sheetFile('b.xlsx', workbookOf([sheetOf(S1, 'Data', 'a', { 0: { 0: { v: 'base' } } })], { st1: { font: { bold: true } } }));
    const a = await h.openSheet(id, 'cA');
    const b = await h.openSheet(id, 'cB');
    h.submit(a.sid, 'cA', 1, a.epoch, 0, [set(S1, { r: 0, c: 0, v: 'typed' })]);
    h.submit(b.sid, 'cB', 1, b.epoch, 0, [set(S1, { r: 0, c: 0, s: 'st1' })]);
    await waitFor(() => expect(h.audits).toHaveLength(2));
    expect(cellAt(h.registry.get(id)?.model as never, S1, 0, 0)).toEqual({ v: 'typed', s: 'st1' });
    expect(h.audits[1]?.superseded).toEqual([{ sheetId: S1, row: 0, col: 0, previous: { v: 'typed' } }]);
  });

  it('reads the cell after the earlier ops of the batch moved it', async () => {
    const h = await harness();
    const id = h.sheetFile('b.xlsx', oneSheet({ 0: { 0: { v: 'was at row 0' } } }));
    const a = await h.openSheet(id, 'cA');
    h.submit(a.sid, 'cA', 1, a.epoch, 0, [insertRows(0, 2), set(S1, { r: 2, c: 0, v: 'now at row 2' })]);
    await waitFor(() => expect(h.audits).toHaveLength(1));
    expect(h.audits[0]?.superseded).toEqual([{ sheetId: S1, row: 2, col: 0, previous: { v: 'was at row 0' } }]);
  });

  it('does not report an op that was dropped, and still reports the ops after it', async () => {
    const h = await harness();
    const id = h.sheetFile('b.xlsx', oneSheet({ 0: { 0: { v: 'a' } } }));
    const a = await h.openSheet(id, 'cA');
    h.submit(a.sid, 'cA', 1, a.epoch, 0, [set('no-such-sheet', { r: 0, c: 0, v: 1 }), set(S1, { r: 99, c: 0, v: 1 }), set(S1, { r: 0, c: 0, v: 'b' })]);
    await waitFor(() => expect(h.audits).toHaveLength(1));
    expect(h.audits[0]?.superseded).toEqual([{ sheetId: S1, row: 0, col: 0, previous: { v: 'a' } }]);
    expect(h.audits[0]?.ops).toEqual([set(S1, { r: 0, c: 0, v: 'b' })]);
  });

  it('a batch of structural ops has superseded: [] (the key is present on every sheet event)', async () => {
    const h = await harness();
    const id = h.sheetFile('b.xlsx', oneSheet());
    const a = await h.openSheet(id, 'cA');
    h.submit(a.sid, 'cA', 1, a.epoch, 0, [insertRows(0), { type: 'addSheet', sheet: { id: S2, name: 'Two', order: 'b', rowCount: 5, colCount: 5 } }]);
    await waitFor(() => expect(h.audits).toHaveLength(1));
    expect(h.audits[0]).toHaveProperty('superseded', []);
  });

  it('names the sheet of each superseded cell when a batch writes to two sheets', async () => {
    const h = await harness();
    const id = h.sheetFile('b.xlsx', workbookOf([sheetOf(S1, 'One', 'a', { 0: { 0: { v: 'one' } } }), sheetOf(S2, 'Two', 'b', { 0: { 0: { v: 'two' } } })]));
    const a = await h.openSheet(id, 'cA');
    h.submit(a.sid, 'cA', 1, a.epoch, 0, [set(S2, { r: 0, c: 0, v: 'two!' }), set(S1, { r: 0, c: 0, v: 'one!' })]);
    await waitFor(() => expect(h.audits).toHaveLength(1));
    expect(h.audits[0]?.superseded).toEqual([
      { sheetId: S2, row: 0, col: 0, previous: { v: 'two' } },
      { sheetId: S1, row: 0, col: 0, previous: { v: 'one' } },
    ]);
  });

  it('text documents behave as before: no superseded key in the event and no s in the journal entry', async () => {
    const h = await makeHarness();
    harnesses.push(h);
    const id = h.file('t.docx', 'ab');
    const a = await h.open(id, 'cA');
    h.submit(a.sid, 'cA', 1, a.epoch, 0, [ins(2, 'X')]);
    await waitFor(() => expect(h.audits).toHaveLength(1));
    expect(h.audits[0]).not.toHaveProperty('superseded');
    expect(textOf(h.registry.get(id)?.model)).toBe('Xab');
    await h.closeAll();
    const j = await Journal.open(journalDir(h.dataDir, docKeyOf(id)), { fsync: 'always' });
    const entries: JournalEntry[] = [];
    for await (const e of j.read()) entries.push(e);
    await j.close();
    expect(entries).toHaveLength(1);
    expect(entries[0]).not.toHaveProperty('s');
  });
});

describe('DocumentInstance: the journal entry of a sheet batch (S-58)', () => {
  it('stores the superseded values in s, exactly what the live audit event carried', async () => {
    const h = await harness();
    const id = h.sheetFile('b.xlsx', oneSheet({ 0: { 0: { v: 'start' } } }));
    const a = await h.openSheet(id, 'cA');
    h.submit(a.sid, 'cA', 1, a.epoch, 0, [set(S1, { r: 0, c: 0, v: 'x' }, { r: 5, c: 5, v: 'y' }), set(S1, { r: 0, c: 0, v: 'z' })]);
    h.submit(a.sid, 'cA', 2, a.epoch, 2, [insertRows(0)]); // the first batch applied 2 ops: rev 2
    await waitFor(() => expect(h.audits).toHaveLength(2));
    const entries = await journalOf(h, id);
    expect(entries.map((e) => [e.f, e.r])).toEqual([
      [0, 2],
      [2, 3],
    ]);
    expect(entries[0]?.s).toEqual(h.audits[0]?.superseded);
    expect(entries[1]?.s).toEqual([]);
    expect(entries[0]?.s).toEqual([
      { sheetId: S1, row: 0, col: 0, previous: { v: 'start' } },
      { sheetId: S1, row: 5, col: 5, previous: null },
      { sheetId: S1, row: 0, col: 0, previous: { v: 'x' } },
    ]);
  });

  it('a replayed audit event built from that entry carries the same superseded as the live one', async () => {
    const h = await harness();
    const id = h.sheetFile('b.xlsx', oneSheet({ 0: { 0: { v: 'start' } } }));
    const a = await h.openSheet(id, 'cA');
    const b = await h.openSheet(id, 'cB');
    h.submit(a.sid, 'cA', 1, a.epoch, 0, [set(S1, { r: 0, c: 0, v: 'A1' }), set(S1, { r: 0, c: 0, v: 'A2' })]);
    h.submit(b.sid, 'cB', 1, b.epoch, 0, [set(S1, { r: 0, c: 0, v: 'B1' })]);
    await waitFor(() => expect(h.audits).toHaveLength(2));
    const live = [...h.audits];
    const entries = await journalOf(h, id);
    const replayed = entries.map((e) => toEvent(id, 'sheet', e));
    expect(replayed.map((e) => e.superseded)).toEqual(live.map((e) => e.superseded));
    expect(replayed.map((e) => [e.rev, e.fromRev, e.ops, e.replayed])).toEqual(live.map((e) => [e.rev, e.fromRev, e.ops, true]));
  });

  it('keeps s out of the in-memory op history, which serves resumes and rebasing', async () => {
    const h = await harness();
    const id = h.sheetFile('b.xlsx', oneSheet({ 0: { 0: { v: 'start' } } }));
    const a = await h.openSheet(id, 'cA');
    h.submit(a.sid, 'cA', 1, a.epoch, 0, [set(S1, { r: 0, c: 0, v: 'x' })]);
    await waitFor(() => expect(h.audits).toHaveLength(1));
    const inst = h.registry.get(id);
    const entry = inst?.history.findByClient(cid('cA'), 1);
    expect(entry).toMatchObject({ f: 0, r: 1, q: 1 });
    expect(entry).not.toHaveProperty('s');
    expect(inst?.history.entriesAfter(0)).toHaveLength(1);
  });
});

describe('withoutSuperseded', () => {
  const base: JournalEntry = { f: 1, r: 2, c: cid('cA'), q: 3, u: 'u', t: 4, x: true, o: [{ type: 'x' }] };

  it('removes s and keeps every other field', () => {
    const out = withoutSuperseded({ ...base, s: [{ sheetId: S1, row: 0, col: 0, previous: null }] });
    expect(out).toEqual(base);
    expect(out).not.toHaveProperty('s');
    expect(out.o).toBe(base.o);
  });

  it('removes an empty s too', () => {
    expect(withoutSuperseded({ ...base, s: [] })).not.toHaveProperty('s');
  });

  it('returns an entry without s as it is', () => {
    expect(withoutSuperseded(base)).toBe(base);
  });
});

describe('DocumentInstance: replaying the local state of a sheet document', () => {
  it('rebuilds the model, rev, dedupe and history from the snapshot and the journal (entries carry s)', async () => {
    const h = await harness();
    const id = h.sheetFile('b.xlsx', oneSheet({ 0: { 0: { v: 'start' } } }));
    const a = await h.openSheet(id, 'cA');
    h.submit(a.sid, 'cA', 1, a.epoch, 0, [set(S1, { r: 0, c: 0, v: 'one' })]);
    h.submit(a.sid, 'cA', 2, a.epoch, 1, [insertRows(0), set(S1, { r: 1, c: 0, v: 'two' })]);
    await waitFor(() => expect(h.registry.get(id)?.rev).toBe(3));
    const before = h.registry.get(id)?.model;
    await h.closeAll();

    const b = await h.openSheet(id, 'cB'); // local state is newer than storage: replayLocal
    const inst = h.registry.get(id);
    expect(inst?.rev).toBe(3);
    expect(inst?.model).toEqual(before);
    expect(inst?.epoch).not.toBe(a.epoch);
    expect(h.sheetCodec.imports).toBe(1); // no second import
    expect(h.loadedWorkbook(b.sid)).toEqual(before);
    expect(inst?.dedupe.lookup(cid('cA'), 2)).toBe(true);
    const entries = inst?.history.entriesAfter(0) ?? [];
    expect(entries.map((e) => [e.f, e.r])).toEqual([
      [0, 1],
      [1, 3],
    ]);
    expect(entries.every((e) => !('s' in e))).toBe(true);
  });

  it('keeps accepting edits after a replay, and the new batch reports the replayed state', async () => {
    const h = await harness();
    const id = h.sheetFile('b.xlsx', oneSheet());
    const a = await h.openSheet(id, 'cA');
    h.submit(a.sid, 'cA', 1, a.epoch, 0, [set(S1, { r: 4, c: 4, v: 'before restart' })]);
    await waitFor(() => expect(h.audits).toHaveLength(1));
    await h.closeAll();

    const b = await h.openSheet(id, 'cB');
    h.submit(b.sid, 'cB', 1, b.epoch, 1, [set(S1, { r: 4, c: 4, v: 'after restart' })]);
    await waitFor(() => expect(h.audits).toHaveLength(2));
    expect(h.audits[1]?.superseded).toEqual([{ sheetId: S1, row: 4, col: 4, previous: { v: 'before restart' } }]);
    expect(h.audits[1]).toMatchObject({ rev: 2, fromRev: 1 });
  });

  it('replays a journal entry written before the s field existed (an entry without s)', async () => {
    const h = await harness();
    const id = h.sheetFile('b.xlsx', oneSheet());
    const a = await h.openSheet(id, 'cA');
    h.submit(a.sid, 'cA', 1, a.epoch, 0, [set(S1, { r: 0, c: 0, v: 1 })]);
    await waitFor(() => expect(h.registry.get(id)?.rev).toBe(1));
    await h.closeAll();
    // Rewrite the journal as an older Core would have written it: the same entry, without s.
    const dir = journalDir(h.dataDir, docKeyOf(id));
    const j = await Journal.open(dir, { fsync: 'always' });
    const entries: JournalEntry[] = [];
    for await (const e of j.read()) entries.push(e);
    await j.close();
    expect(entries[0]).toHaveProperty('s');
    await rm(dir, { recursive: true, force: true });
    const fresh = await Journal.open(dir, { fsync: 'always' });
    for (const e of entries) await fresh.append({ f: e.f, r: e.r, c: e.c, q: e.q, u: e.u, t: e.t, x: e.x, o: e.o });
    await fresh.close();

    const b = await h.openSheet(id, 'cB');
    expect(h.registry.get(id)?.rev).toBe(1);
    expect(cellAt(h.loadedWorkbook(b.sid), S1, 0, 0)).toEqual({ v: 1 });
  });
});
