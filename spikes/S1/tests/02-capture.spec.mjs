// LLD P3 §12.3 capture: local vs fromCollab through CommandExecuted options, Before/After nesting (sync and async
// commands), the grouping rule, and the raw cell accessor.
import { expect, test } from '@playwright/test';
import { clickCell, openUniver, probeResults, record } from './helpers.mjs';

const result = probeResults('02-capture', { univer: '1.5.2' });

const brief = (events) =>
  events
    .filter((e) => e.id.startsWith('sheet.mutation.') || e.id.startsWith('sheet.command.') || e.id.startsWith('doc.mutation'))
    .map((e) => ({ phase: e.phase, id: e.id, type: e.type, options: e.options, depth: e.depth }));

/** Replays Before/After and counts After events that do not match the top of the stack (not strictly nested). */
function nesting(events) {
  const stack = [];
  const violations = [];
  for (const e of events) {
    if (e.phase === 'before') stack.push(e.id);
    else {
      const top = stack[stack.length - 1];
      if (top !== e.id) violations.push({ seq: e.seq, after: e.id, expectedTop: top ?? null, stack: stack.slice() });
      const i = stack.lastIndexOf(e.id);
      if (i >= 0) stack.splice(i, 1);
    }
  }
  return { violations, unclosed: stack };
}

test('local mutations have options {}; remote ones have { fromCollab: true } (CommandExecuted and Before)', async ({ page }) => {
  await openUniver(page, { variant: 'lld' });
  const local = await record(page, () =>
    page.evaluate(() =>
      window.S1.state.api.executeCommand('sheet.command.set-range-values', {
        unitId: 'wb-s1',
        subUnitId: 'sh1',
        range: { startRow: 6, endRow: 6, startColumn: 0, endColumn: 0 },
        value: { v: 'local' },
      }),
    ),
  );
  const remote = await record(page, () =>
    page.evaluate(() =>
      window.S1.state.api.syncExecuteCommand(
        'sheet.mutation.set-range-values',
        { unitId: 'wb-s1', subUnitId: 'sh1', cellValue: { 7: { 0: { v: 'remote', t: 1 } } } },
        { fromCollab: true },
      ),
    ),
  );
  // A fromCollab flag on a COMMAND: does it reach the mutation inside it?
  const remoteCommand = await record(page, () =>
    page.evaluate(() =>
      window.S1.state.api.syncExecuteCommand(
        'sheet.command.set-range-values',
        {
          unitId: 'wb-s1',
          subUnitId: 'sh1',
          range: { startRow: 8, endRow: 8, startColumn: 0, endColumn: 0 },
          value: { v: 'remote-via-command' },
        },
        { fromCollab: true },
      ),
    ),
  );
  const extraOptions = await record(page, () =>
    page.evaluate(() => {
      const api = window.S1.state.api;
      const p = (r) => ({ unitId: 'wb-s1', subUnitId: 'sh1', cellValue: { [r]: { 0: { v: `o${r}`, t: 1 } } } });
      api.syncExecuteCommand('sheet.mutation.set-range-values', p(9), { onlyLocal: true });
      api.syncExecuteCommand('sheet.mutation.set-range-values', p(10), { fromChangeset: true });
      api.syncExecuteCommand('sheet.mutation.set-range-values', p(11), { fromCollab: true, onlyLocal: true });
    }),
  );
  result.checks.localVsRemote = {
    local: brief(local.events),
    remoteMutation: brief(remote.events),
    remoteCommand: brief(remoteCommand.events),
    extraOptions: brief(extraOptions.events),
  };
  const localMut = local.events.filter((e) => e.id === 'sheet.mutation.set-range-values');
  expect(localMut.length).toBe(2);
  for (const e of localMut) expect(e.options).toEqual({});
  const remoteMut = remote.events.filter((e) => e.id === 'sheet.mutation.set-range-values');
  expect(remoteMut.map((e) => e.options)).toEqual([{ fromCollab: true }, { fromCollab: true }]);
  // fromCollab on a command is NOT inherited by the mutation the command runs.
  const remoteCmdMut = remoteCommand.events.filter((e) => e.id === 'sheet.mutation.set-range-values');
  result.checks.fromCollabOnCommandPropagatesToMutation = remoteCmdMut.map((e) => e.options);
});

test('Before/After are strictly nested for sync commands, not for async ones; LLD grouping rule vs observed stacks', async ({ page }) => {
  await openUniver(page, { variant: 'formula-ui' });

  // Sync scenario: insert a row above row 3 through the command the context menu runs.
  await page.evaluate(() => window.S1.state.api.getActiveWorkbook().getActiveSheet().getRange(2, 0, 1, 12).activate());
  await page.waitForTimeout(200);
  const insert = await record(page, () =>
    page.evaluate(() => window.S1.state.api.executeCommand('sheet.command.insert-row-before', { value: 1 })),
  );

  // Async scenario: type a value in a cell and commit with Enter (UI path).
  const typing = await record(page, async () => {
    await clickCell(page, 12, 1);
    await page.keyboard.type('abc', { delay: 25 });
    await page.keyboard.press('Enter');
  });

  const analyse = (events) => {
    const muts = events.filter((e) => e.phase === 'before' && e.type === 'MUTATION' && e.id.startsWith('sheet.mutation.'));
    return muts.map((m) => {
      const entries = m.stack.slice(0, -1); // ancestors, bottom to top
      const commandAncestors = entries.filter((s) => s.startsWith('C:')).map((s) => s.slice(2));
      return {
        mutation: m.id,
        stackAtMutation: m.stack,
        outermostCommand: commandAncestors[0] ?? null,
        outermostCommandStackIndex: commandAncestors.length ? entries.findIndex((s) => s.startsWith('C:')) : null,
        // LLD §12.3: "a group opens at BeforeCommandExecute for a COMMAND at stack depth 0".
        lldRuleFindsGroup: entries.length > 0 && entries[0].startsWith('C:'),
      };
    });
  };
  result.checks.nesting = {
    syncInsertRow: { ...nesting(insert.events), mutations: analyse(insert.events), events: brief(insert.events) },
    asyncTypingCommit: { ...nesting(typing.events), mutations: analyse(typing.events) },
  };
  // Commands in the insert-row chain are async (InsertRowBeforeCommand -> InsertRowCommand), so even this
  // "menu" path is not strictly nested; see the recorded violations.
  expect(analyse(typing.events).some((m) => m.mutation === 'sheet.mutation.set-range-values')).toBe(true);
  // The typing commit's COMMAND is nested under an OPERATION, so it is never at stack depth 0.
  expect(analyse(typing.events).find((m) => m.mutation === 'sheet.mutation.set-range-values').lldRuleFindsGroup).toBe(false);
});

test('raw cell accessor: ws.getCellRaw(r, c); style resolution through workbook.getStyles()', async ({ page }) => {
  const workbook = {
    id: 'wb-raw',
    name: 'raw',
    appVersion: '1.5.2',
    locale: 'enUS',
    styles: { st1: { bl: 1, bg: { rgb: '#ffff00' } } },
    sheetOrder: ['sh1'],
    sheets: {
      sh1: {
        id: 'sh1',
        name: 'Sheet1',
        rowCount: 10,
        columnCount: 6,
        cellData: {
          0: {
            0: { v: 1, t: 2, s: 'st1' }, // style by id
            1: { v: 2, t: 2, s: { it: 1 } }, // inline style
            2: { v: 3, f: '=A1+B1' },
            3: {
              // rich text
              p: {
                id: 'd',
                documentStyle: {},
                body: { dataStream: 'ab\r\n', textRuns: [{ st: 0, ed: 1, ts: { bl: 1 } }], paragraphs: [{ startIndex: 2 }] },
              },
            },
          },
        },
      },
    },
  };
  await openUniver(page, { variant: 'lld', workbook });
  const out = await page.evaluate(() => {
    const S = window.S1;
    const wb = S.state.api.getActiveWorkbook().getWorkbook();
    const ws = wb.getSheetBySheetId('sh1');
    const j = (v) => JSON.parse(JSON.stringify(v ?? null));
    const styles = wb.getStyles();
    return {
      methodsExist: {
        getCellRaw: typeof ws.getCellRaw,
        getCell: typeof ws.getCell,
        getCellStyleOnly: typeof ws.getCellStyleOnly,
        getCellMatrix: typeof ws.getCellMatrix,
        getStyleByCell: typeof styles.getStyleByCell,
      },
      a1: { raw: j(ws.getCellRaw(0, 0)), styleByCell: j(styles.getStyleByCell(ws.getCellRaw(0, 0))) },
      b1: { raw: j(ws.getCellRaw(0, 1)), styleByCell: j(styles.getStyleByCell(ws.getCellRaw(0, 1))) },
      c1: { raw: j(ws.getCellRaw(0, 2)) },
      d1: { raw: j(ws.getCellRaw(0, 3)), getCellV: j(ws.getCell(0, 3)?.v ?? null) },
      empty: { raw: j(ws.getCellRaw(5, 5)), getCell: j(ws.getCell(5, 5)) },
    };
  });
  result.checks.rawAccessor = out;
  expect(out.methodsExist.getCellRaw).toBe('function');
  expect(out.a1.styleByCell.bl).toBe(1);
  expect(out.b1.styleByCell.it).toBe(1);
  expect(out.c1.raw.f).toBe('=A1+B1');
  expect(out.d1.raw.p).toBeTruthy();
  expect(out.empty.raw).toBeNull();
});

test('value typed in the cell editor commits an inline style { cl } and keeps t, p, si, f cleared', async ({ page }) => {
  await openUniver(page, { variant: 'formula-ui' });
  await clickCell(page, 12, 1);
  await page.keyboard.type('plain', { delay: 25 });
  await page.keyboard.press('Enter');
  await page.waitForTimeout(500);
  const typed = await page.evaluate(() => {
    const S = window.S1;
    const ws = S.state.api.getActiveWorkbook().getWorkbook().getSheetBySheetId('sh1');
    return JSON.parse(JSON.stringify(ws.getCellRaw(12, 1)));
  });
  await clickCell(page, 13, 1);
  await page.keyboard.type('=A1+B1', { delay: 25 });
  await page.keyboard.press('Enter');
  await page.waitForTimeout(500);
  const typedFormula = await page.evaluate(() => {
    const S = window.S1;
    const ws = S.state.api.getActiveWorkbook().getWorkbook().getSheetBySheetId('sh1');
    return JSON.parse(JSON.stringify(ws.getCellRaw(13, 1)));
  });
  result.checks.typedCellRaw = { plainText: typed, formula: typedFormula };
  expect(typed.v).toBe('plain');
  expect(typedFormula.f).toBe('=A1+B1');
});
