// The spreadsheet flows of the engine (V2-03; HLD §8.3, §10.1, §10.2, §10.3, §10.6, LLD Part 2 §8.4, §15,
// §0.5 S-55, S-58): a blank sheet, opening one, two clients on the same cell, the flush to storage, a
// restart from the journal and the audit event that carries `superseded`, also when it is re-emitted
// after a crash. The files are the fake codec's: the workbook model as JSON (`fixtures/suite-env.mjs`).
import { expect } from 'vitest';
import { waitFor } from '../../../wait-for.js';
import { isType } from '../../test-client.js';
import { appendOp } from '../doc-helpers.js';
import { id } from '../helpers.js';
import type { Scenario } from '../register.js';
import { cellAt, insertRows, loadedWorkbook, setCells, SHEET, workbookWith } from '../sheet-helpers.js';
import { BLANK_SHEET } from '../../fixtures/suite-env.mjs';

/** No flush before a crash: the quiet period is a minute. */
const NO_FLUSH = { flush: { quietMs: 60_000, maxIntervalMs: 300_000 } };

export const sheetScenarios: Scenario[] = [
  {
    name: '10.6 sheet: creates a blank spreadsheet in storage, and users open, edit and save it',
    run: async (rig) => {
      const ref = await rig.createBlankSheet('blank');
      expect(typeof ref).toBe('string');
      expect(ref).toMatch(/\.xlsx$/);
      // The codec got the sheet policy's empty snapshot: one empty sheet, as the suite's blank defines it.
      const stored = await rig.storedWorkbook('blank');
      expect(stored.sheets).toHaveLength(1);
      expect(stored.sheets[0]).toMatchObject({ name: BLANK_SHEET.name, rowCount: BLANK_SHEET.rowCount, colCount: BLANK_SHEET.colCount, merges: [] });
      expect(Object.keys(stored.sheets[0]?.cells ?? {})).toEqual([]);

      const { c, load } = await rig.join('blank', 'alice');
      expect(load.start).toMatchObject({ kind: 'sheet', rev: 0, readOnly: false, access: 'edit' });
      const sheetId = loadedWorkbook(load).sheets[0]?.id ?? '';
      const op = { type: 'setCells', sheetId, cells: [{ r: 0, c: 0, v: 'First words' }] };
      expect((await c.submit([op])).rev).toBe(1);
      await rig.stop();
      const saved = await rig.storedWorkbook('blank');
      expect(saved.sheets[0]?.cells['0']?.['0']).toEqual({ v: 'First words' });
    },
  },
  {
    name: '10.6 sheet: creates a blank spreadsheet in the local storage (target: local), as an ods',
    run: async (rig) => {
      const ref = await rig.createBlankSheet('blank', 'ods', 'local');
      const local = (ref as { $local: string }).$local;
      expect(Object.keys(ref)).toEqual(['$local']);
      expect(local).toMatch(/\.ods$/);
      const { load } = await rig.join('blank', 'alice');
      expect(load.start).toMatchObject({ kind: 'sheet', rev: 0 });
      expect(loadedWorkbook(load).sheets[0]).toMatchObject({ name: BLANK_SHEET.name });
    },
  },
  {
    name: '10.6 sheet: documents.create rejects a sheet kind with a text format, and a text kind with a sheet format',
    run: async (rig) => {
      await expect(rig.engine.documents.create({ kind: 'sheet', format: 'docx', name: 'x', target: 'storage' })).rejects.toMatchObject({ code: 'CONFIG_INVALID' });
      await expect(rig.engine.documents.create({ kind: 'text', format: 'ods', name: 'x', target: 'storage' })).rejects.toMatchObject({ code: 'CONFIG_INVALID' });
    },
  },
  {
    name: '10.1 sheet: opens a spreadsheet as a sheet: load-start, the workbook chunks and load-done, for edit and view sessions',
    run: async (rig) => {
      const wb = workbookWith({ 0: { 0: { v: 'Name' }, 1: { v: 'Qty' } }, 1: { 0: { v: 'Apple' }, 1: { v: 3 } }, 2: { 1: { f: 'B2*2', v: 6 } } });
      await rig.addSheetFile('book', wb);
      const { c, load } = await rig.join('book', 'alice');
      expect(load.start).toMatchObject({ type: 'load-start', kind: 'sheet', access: 'edit', readOnly: false, rev: 0 });
      expect(load.start.unsupported ?? []).toEqual([]);
      expect(load.doneRev).toBe(0);
      expect(load.start.totalChunks).toBe(load.chunkMessages.length);
      expect(load.chunkMessages.map((m) => m.seq)).toEqual(load.chunkMessages.map((_, i) => i));
      expect(loadedWorkbook(load)).toEqual(wb);
      const types = c.messages.map((m) => m.type);
      expect(types[0]).toBe('load-start');
      expect(types.at(-1)).toBe('load-done');

      const viewer = await rig.join('book', 'vera', { access: 'view' });
      expect(viewer.load.start).toMatchObject({ kind: 'sheet', access: 'view', epoch: load.start.epoch, rev: 0 });
      expect(await rig.engine.shareInfo(id('book'))).toEqual({ documentId: 'book', loaded: true, kind: 'sheet', sessions: { edit: 1, view: 1 } });
      await waitFor(() => {
        expect(rig.events.document.find((d) => d.state === 'loaded')).toMatchObject({ documentId: 'book', state: 'loaded', source: 'storage', rev: 0 });
      });
    },
  },
  {
    name: '10.1 sheet: opens an ods the same way, and streams a workbook that needs more chunks than the load window',
    rig: { config: { load: { chunk: { sheetRows: 2 } } } },
    run: async (rig) => {
      const cells: Record<number, Record<number, { v: number }>> = {};
      for (let r = 0; r < 13; r++) cells[r] = { 0: { v: r } };
      const wb = workbookWith(cells);
      await rig.addSheetFile('book', wb, 'ods');
      const { load } = await rig.join('book', 'alice');
      expect(load.chunkMessages.length).toBeGreaterThan(5); // the Core keeps at most 4 chunks unwritten at once
      expect(loadedWorkbook(load)).toEqual(wb);
    },
  },
  {
    name: '10.1 sheet: a spreadsheet that does not exist closes the session with a load error',
    run: async (rig) => {
      rig.refs.set('missing', 'missing.xlsx'); // authorized, but nothing is in storage
      rig.formats.set('missing', 'xlsx');
      const c = await rig.connect('missing', 'alice');
      c.sendHello();
      expect((await c.waitFor(isType('error'))).code).toBe('DOCUMENT_NOT_FOUND');
      expect(await c.whenClosed()).toMatchObject({ code: 4008 }); // LOAD_FAILED
    },
  },
  {
    name: '10.2 sheet: two clients edit different cells in turn: acks to the sender, remotes to the other, consecutive revs',
    run: async (rig) => {
      await rig.addSheetFile('book', workbookWith());
      const alice = await rig.join('book', 'alice');
      const bob = await rig.join('book', 'bob');

      const opA = setCells({ r: 0, c: 0, v: 'from Alice' });
      const ack1 = await alice.c.submit([opA]);
      expect(ack1).toMatchObject({ type: 'ack', rev: 1, clientSeq: 1 });
      expect(ack1.committed).toBeUndefined(); // not transformed
      expect(await bob.c.waitFor(isType('remote'))).toMatchObject({ clientId: alice.c.clientId, fromRev: 0, ops: [opA] });

      const opB = setCells({ r: 1, c: 1, v: 'from Bob' });
      expect(await bob.c.submit([opB])).toMatchObject({ rev: 2, clientSeq: 1 });
      expect(await alice.c.waitFor(isType('remote'), { from: alice.c.messages.indexOf(ack1) + 1 })).toMatchObject({ clientId: bob.c.clientId, fromRev: 1, ops: [opB] });

      const wb = await rig.workbookOf('book');
      expect(cellAt(wb, 0, 0)).toEqual({ v: 'from Alice' });
      expect(cellAt(wb, 1, 1)).toEqual({ v: 'from Bob' });
    },
  },
  {
    name: '10.2 sheet: two clients edit the same cell from the same rev: the later in FIFO order wins and the audit event reports the earlier value as superseded',
    run: async (rig) => {
      rig.listenToAudit();
      await rig.engine.recovery.list(); // `audit.enable` is ahead of this call in the channel
      await rig.addSheetFile('book', workbookWith({ 0: { 0: { v: 'base' } } }));
      const alice = await rig.join('book', 'alice');
      const bob = await rig.join('book', 'bob');

      // Both typed on rev 0. Alice reaches the server first (we wait for her ack), so Bob's batch is rebased over hers.
      const ackA = await alice.c.submit([setCells({ r: 0, c: 0, v: 'from Alice' })]);
      expect(ackA).toMatchObject({ rev: 1 });
      const fromB = bob.c.mark();
      const seqB = bob.c.sendSubmit([setCells({ r: 0, c: 0, v: 'from Bob' })], { baseRev: 0 });
      const ackB = await bob.c.ackFor(seqB, fromB);
      expect(ackB).toMatchObject({ rev: 2 });
      expect(ackB.committed).toEqual([setCells({ r: 0, c: 0, v: 'from Bob' })]); // transformed: the ack echoes the committed ops

      // The final value is Bob's, on the server and in a fresh session; Alice's screen gets Bob's batch as a remote.
      expect(cellAt(await rig.workbookOf('book'), 0, 0)).toEqual({ v: 'from Bob' });
      expect(await alice.c.waitFor(isType('remote'), { from: alice.c.messages.indexOf(ackA) + 1 })).toMatchObject({ clientId: bob.c.clientId, ops: [setCells({ r: 0, c: 0, v: 'from Bob' })] });

      // The audit trail has both batches in FIFO order, and each one reports the value it overwrote.
      await waitFor(() => expect(rig.audit).toHaveLength(2));
      expect(rig.audit.map((a) => [a.rev, a.fromRev, a.kind, a.userId, a.replayed])).toEqual([
        [1, 0, 'sheet', 'alice', false],
        [2, 1, 'sheet', 'bob', false],
      ]);
      expect(rig.audit[0]?.superseded).toEqual([{ sheetId: SHEET, row: 0, col: 0, previous: { v: 'base' } }]);
      expect(rig.audit[1]?.superseded).toEqual([{ sheetId: SHEET, row: 0, col: 0, previous: { v: 'from Alice' } }]);
      expect(rig.audit[1]?.ops).toEqual([setCells({ r: 0, c: 0, v: 'from Bob' })]);
    },
  },
  {
    name: '10.2 sheet: within one batch a later op reports the earlier op’s value, and a cell that was empty is previous: null',
    run: async (rig) => {
      rig.listenToAudit();
      await rig.engine.recovery.list();
      await rig.addSheetFile('book', workbookWith({ 2: { 2: { v: 'old' } } }));
      const { c } = await rig.join('book', 'alice');
      await c.submit([setCells({ r: 2, c: 2, v: 'one' }), setCells({ r: 2, c: 2, v: 'two' }), setCells({ r: 5, c: 5, v: 'new cell' })]);
      await waitFor(() => expect(rig.audit).toHaveLength(1));
      expect(rig.audit[0]?.superseded).toEqual([
        { sheetId: SHEET, row: 2, col: 2, previous: { v: 'old' } },
        { sheetId: SHEET, row: 2, col: 2, previous: { v: 'one' } },
        { sheetId: SHEET, row: 5, col: 5, previous: null },
      ]);
      expect(rig.audit[0]?.ops).toHaveLength(3);
    },
  },
  {
    name: '10.2 sheet: a batch based on an older rev is rebased over a concurrent row insert, and the audit event reads the moved cell',
    run: async (rig) => {
      rig.listenToAudit();
      await rig.engine.recovery.list();
      await rig.addSheetFile('book', workbookWith({ 2: { 0: { v: 'row 2' } } }));
      const alice = await rig.join('book', 'alice');
      const bob = await rig.join('book', 'bob');
      await alice.c.submit([insertRows(0)]); // rev 1: everything moves down a row
      const from = bob.c.mark();
      const seq = bob.c.sendSubmit([setCells({ r: 2, c: 0, v: 'edited' })], { baseRev: 0 }); // typed before the insert
      const ack = await bob.c.ackFor(seq, from);
      expect(ack.committed).toEqual([setCells({ r: 3, c: 0, v: 'edited' })]);
      const wb = await rig.workbookOf('book');
      expect(cellAt(wb, 3, 0)).toEqual({ v: 'edited' });
      expect(cellAt(wb, 2, 0)).toBeUndefined();
      await waitFor(() => expect(rig.audit).toHaveLength(2));
      expect(rig.audit[0]?.superseded).toEqual([]); // an insert overwrites nothing; the key is there on every sheet event
      expect(rig.audit[1]?.superseded).toEqual([{ sheetId: SHEET, row: 3, col: 0, previous: { v: 'row 2' } }]);
    },
  },
  {
    name: '10.3 sheet: flushes the workbook to storage after the quiet period, and the saved file re-opens in a fresh engine',
    run: async (rig) => {
      await rig.addSheetFile('book', workbookWith({ 0: { 0: { v: 'one' } } }));
      const { c } = await rig.join('book', 'alice');
      await c.submit([setCells({ r: 0, c: 0, v: 'one two' }, { r: 4, c: 3, v: 7, f: 'A1' })]);
      await rig.waitStoredWorkbook('book', (wb) => expect(cellAt(wb, 0, 0)).toEqual({ v: 'one two' }));
      const meta = await rig.waitMeta('book', (m) => m.lastFlushedRev === 1);
      expect(meta).toMatchObject({ storageState: 'NORMAL', rev: 1, kind: 'sheet', format: 'xlsx' });
      expect(cellAt(await rig.storedWorkbook('book'), 4, 3)).toEqual({ v: 7, f: 'A1' });
      expect(await rig.recoveryEntry('book')).toBeUndefined();

      // A new data folder has no local state, so the saved file is what gets imported.
      await rig.stop();
      await rig.start({ freshData: true });
      const again = await rig.join('book', 'alice');
      expect(cellAt(loadedWorkbook(again.load), 0, 0)).toEqual({ v: 'one two' });
      expect(again.load.start).toMatchObject({ kind: 'sheet', rev: 0 });
    },
  },
  {
    name: '10.3 sheet: a clean stop flushes edits that the quiet period had not reached yet',
    rig: { config: NO_FLUSH },
    run: async (rig) => {
      await rig.addSheetFile('book', workbookWith(), 'ods');
      const { c } = await rig.join('book', 'alice');
      await c.submit([setCells({ r: 1, c: 1, v: 'draft' })]);
      expect(cellAt(await rig.storedWorkbook('book'), 1, 1)).toBeUndefined(); // the quiet period is a minute
      await rig.stop();
      expect(cellAt(await rig.storedWorkbook('book'), 1, 1)).toEqual({ v: 'draft' });
    },
  },
  {
    name: '10.4 sheet: a failed write puts the spreadsheet in LOCAL, editing goes on, and retry() writes the workbook',
    run: async (rig) => {
      await rig.addSheetFile('book', workbookWith());
      const { c } = await rig.join('book', 'alice');
      rig.storageDown(['write']);
      await c.submit([setCells({ r: 0, c: 0, v: 'kept locally' })]);
      await rig.waitRecovery('book', 'LOCAL');
      expect((await c.submit([setCells({ r: 0, c: 1, v: 'still editing' })])).rev).toBe(2);
      const copy = await rig.engine.recovery.readLocalCopy(id('book'));
      expect(copy).toMatchObject({ format: 'xlsx', rev: 2 });
      expect(cellAt(JSON.parse(new TextDecoder().decode(copy.bytes)) as never, 0, 0)).toEqual({ v: 'kept locally' }); // the exported local model

      rig.storageUp();
      expect(await rig.engine.recovery.retry(id('book'))).toMatchObject({ state: 'NORMAL' });
      const saved = await rig.storedWorkbook('book');
      expect(cellAt(saved, 0, 0)).toEqual({ v: 'kept locally' });
      expect(cellAt(saved, 0, 1)).toEqual({ v: 'still editing' });
    },
  },
  {
    name: '10.5 sheet: a crash before the flush is recovered from the journal: the model, the rev and a resent batch are as they were',
    rig: { config: NO_FLUSH },
    run: async (rig) => {
      await rig.addSheetFile('book', workbookWith({ 0: { 0: { v: 'base' } } }));
      const first = await rig.join('book', 'alice');
      await first.c.submit([setCells({ r: 0, c: 0, v: 'one' })]); // clientSeq 1, rev 1
      await first.c.submit([insertRows(0), setCells({ r: 1, c: 0, v: 'two' })]); // clientSeq 2, rev 3
      await rig.crash();
      expect(cellAt(await rig.storedWorkbook('book'), 0, 0)).toEqual({ v: 'base' }); // nothing was flushed

      const c = await rig.connect('book', 'alice', { clientId: first.c.clientId });
      const from = c.mark();
      c.sendHello({ epoch: first.load.start.epoch, rev: 3 });
      const load = await c.loadedSince(from);
      expect(load.start).toMatchObject({ kind: 'sheet', rev: 3, ackedClientSeq: 2, readOnly: false });
      const wb = loadedWorkbook(load);
      expect(cellAt(wb, 1, 0)).toEqual({ v: 'two' }); // the journal, not storage
      expect(cellAt(wb, 0, 0)).toBeUndefined();

      // The client did not see the ack of seq 2: it sends it again, then a new batch.
      const sent = c.mark();
      c.sendSubmit([setCells({ r: 9, c: 9, v: 'dup' })], { clientSeq: 2, baseRev: 1 });
      c.sendSubmit([setCells({ r: 3, c: 3, v: 'after' })], { clientSeq: 3 });
      expect(await c.ackFor(2, sent)).toMatchObject({ rev: 3 }); // acknowledged, not applied
      expect(await c.ackFor(3, sent)).toMatchObject({ rev: 4 });
      const now = await rig.workbookOf('book');
      expect(cellAt(now, 9, 9)).toBeUndefined();
      expect(cellAt(now, 3, 3)).toEqual({ v: 'after' });
    },
  },
  {
    name: 'audit sheet: after a crash the unemitted batches are re-emitted with replayed: true and the same superseded values; the emitted ones are not',
    rig: { config: NO_FLUSH },
    run: async (rig) => {
      await rig.addSheetFile('book', workbookWith({ 0: { 0: { v: 'base' } } }));
      rig.listenToAudit();
      await rig.engine.recovery.list();
      const { c } = await rig.join('book', 'alice');
      await c.submit([setCells({ r: 0, c: 0, v: 'v1' })]); // rev 1
      await c.submit([setCells({ r: 0, c: 0, v: 'v2' })]); // rev 2
      await waitFor(() => expect(rig.audit.map((a) => a.rev)).toEqual([1, 2]));
      await rig.waitMeta('book', (m) => m.auditEmittedRev === 2);

      // Nobody listens now: revs 3 and 4 are applied but not emitted.
      await rig.stopListeningToAudit();
      await c.submit([setCells({ r: 0, c: 0, v: 'v3' }, { r: 1, c: 1, v: 'x' })]); // rev 3: overwrites v2, and an empty cell
      await c.submit([setCells({ r: 0, c: 0, v: 'v4' }), setCells({ r: 0, c: 0, v: 'v5' })]); // revs 4 and 5: v3, then v4, in one batch
      expect(rig.audit).toHaveLength(2);

      await rig.crash();

      rig.listenToAudit();
      await waitFor(() => expect(rig.audit).toHaveLength(4));
      const replayed = rig.audit.slice(2);
      expect(replayed.map((a) => [a.rev, a.fromRev, a.kind, a.replayed, a.sessionId, a.userId])).toEqual([
        [3, 2, 'sheet', true, null, 'alice'],
        [5, 3, 'sheet', true, null, 'alice'],
      ]);
      // The replayed events carry what the live ones would have: the values the journal stored.
      expect(replayed[0]?.superseded).toEqual([
        { sheetId: SHEET, row: 0, col: 0, previous: { v: 'v2' } },
        { sheetId: SHEET, row: 1, col: 1, previous: null },
      ]);
      expect(replayed[1]?.superseded).toEqual([
        { sheetId: SHEET, row: 0, col: 0, previous: { v: 'v3' } },
        { sheetId: SHEET, row: 0, col: 0, previous: { v: 'v4' } },
      ]);
      expect(replayed[0]).toMatchObject({ documentId: 'book', clientId: c.clientId, clientSeq: 3, ops: [setCells({ r: 0, c: 0, v: 'v3' }, { r: 1, c: 1, v: 'x' })] });
      await rig.waitMeta('book', (m) => m.auditEmittedRev === 5);

      // A second crash re-emits nothing: the next event is the live one for the next batch.
      const mark = rig.audit.length;
      await rig.crash();
      const again = await rig.join('book', 'alice');
      await again.c.submit([setCells({ r: 0, c: 0, v: 'v6' })]);
      await waitFor(() => expect(rig.audit.length).toBeGreaterThan(mark));
      expect(rig.audit.slice(mark).map((a) => [a.rev, a.replayed])).toEqual([[6, false]]);
      expect(rig.audit.at(-1)?.superseded).toEqual([{ sheetId: SHEET, row: 0, col: 0, previous: { v: 'v5' } }]);
    },
  },
  {
    name: 'audit sheet: a text document’s events carry no superseded key',
    run: async (rig) => {
      rig.listenToAudit();
      await rig.engine.recovery.list();
      await rig.addFile('doc', 'x');
      const { c } = await rig.join('doc', 'alice');
      await c.submit([appendOp('x', 'A')]);
      await waitFor(() => expect(rig.audit).toHaveLength(1));
      expect(rig.audit[0]).toMatchObject({ kind: 'text', replayed: false });
      expect(rig.audit[0]).not.toHaveProperty('superseded');
    },
  },
  {
    name: '10.2 sheet: a view session cannot edit, and a text and a sheet document run side by side',
    run: async (rig) => {
      await rig.addSheetFile('book', workbookWith());
      await rig.addFile('doc', 'text doc');
      const viewer = await rig.join('book', 'vera', { access: 'view' });
      const from = viewer.c.mark();
      const seq = viewer.c.sendSubmit([setCells({ r: 0, c: 0, v: 'nope' })]);
      expect(await viewer.c.errorFor(seq, from)).toMatchObject({ code: 'ACCESS_DENIED', clientSeq: seq });

      const sheet = await rig.join('book', 'alice');
      const text = await rig.join('doc', 'alice');
      expect(sheet.load.start.kind).toBe('sheet');
      expect(text.load.start.kind).toBe('text');
      await sheet.c.submit([setCells({ r: 0, c: 0, v: 'ok' })]);
      await text.c.submit([appendOp('text doc', '!')]);
      expect(cellAt(await rig.workbookOf('book'), 0, 0)).toEqual({ v: 'ok' });
      expect(await rig.textOf('doc')).toBe('text doc!');
    },
  },
];
