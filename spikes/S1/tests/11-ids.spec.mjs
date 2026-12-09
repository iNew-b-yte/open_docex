// Every mutation id of LLD P3 §12.3 and §12.4: does it exist in Univer 1.5.2 (as a MUTATION), and are the params the
// LLD names there the params Univer sends? Params are read from the recorded fixtures (03-fixtures, 03b) and from
// 04-apply (the LLD shapes were applied there). Also the freeze and row-count behaviours behind the VERIFY marks.
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { FIXTURES, openUniver, probeResults } from './helpers.mjs';

const result = probeResults('11-ids', { univer: '1.5.2' });

/** id -> params the LLD names (§12.3 "Params used" and §12.4 "Univer mutation and params"). */
const LLD = {
  'sheet.mutation.set-range-values': ['subUnitId', 'cellValue'],
  'sheet.mutation.insert-row': ['range'],
  'sheet.mutation.remove-rows': ['range'],
  'sheet.mutation.insert-col': ['range'],
  'sheet.mutation.remove-col': ['range'],
  'sheet.mutation.add-worksheet-merge': ['ranges'],
  'sheet.mutation.remove-worksheet-merge': ['ranges'],
  'sheet.mutation.set-worksheet-col-width': ['ranges', 'colWidth'],
  'sheet.mutation.set-worksheet-row-height': ['ranges', 'rowHeight'],
  'sheet.mutation.set-frozen': ['startRow', 'startColumn', 'xSplit', 'ySplit'],
  'sheet.mutation.insert-sheet': ['index', 'sheet'],
  'sheet.mutation.remove-sheet': ['subUnitId'],
  'sheet.mutation.set-worksheet-name': ['subUnitId', 'name'],
  'sheet.mutation.set-worksheet-order': ['subUnitId', 'toOrder'],
  'sheet.mutation.move-range': ['from', 'to'],
  'sheet.mutation.set-worksheet-row-count': ['rowCount'],
  'sheet.mutation.set-worksheet-column-count': ['columnCount'],
  'sheet.mutation.set.numfmt': [],
  'sheet.mutation.remove.numfmt': [],
  'sheet.mutation.set-worksheet-row-auto-height': [],
  'sheet.mutation.set-worksheet-row-is-auto-height': [],
  // "anything else ... blocked" list
  'sheet.mutation.set-row-hidden': [],
  'sheet.mutation.set-col-hidden': [],
  'sheet.mutation.set-row-data': [],
  'sheet.mutation.set-col-data': [],
  'sheet.mutation.move-rows': [],
  'sheet.mutation.move-columns': [],
  'sheet.mutation.set-tab-color': [],
  'sheet.mutation.set-worksheet-hidden': [],
  'sheet.mutation.toggle-gridlines': [],
};

function fixtureEvents() {
  const out = [];
  for (const dir of ['lld', 'formula-ui', 'blocked-reference']) {
    const full = join(FIXTURES, dir);
    if (!existsSync(full)) continue;
    for (const f of readdirSync(full)) {
      const j = JSON.parse(readFileSync(join(full, f), 'utf8'));
      for (const e of j.events ?? []) if (e.phase === 'before' && e.type === 'MUTATION' && e.params && !e.params._truncated) out.push({ id: e.id, params: e.params, fixture: `${dir}/${f}` });
    }
  }
  return out;
}

test('every §12.3 / §12.4 mutation id is a registered MUTATION; the params the LLD names are the ones Univer records', async ({ page }) => {
  await openUniver(page, { variant: 'lld' });
  const commands = await page.evaluate(() => window.S1.listCommands());
  const events = fixtureEvents();
  const table = {};
  for (const [id, named] of Object.entries(LLD)) {
    const seen = events.filter((e) => e.id === id);
    const keys = new Set();
    for (const e of seen) for (const k of Object.keys(e.params)) keys.add(k);
    table[id] = {
      registered: Boolean(commands[id]),
      type: commands[id]?.type ?? null,
      lldNamedParams: named,
      recordedInFixtures: seen.length,
      observedParamKeys: [...keys].sort(),
      lldParamsMissing: named.filter((k) => seen.length > 0 && !keys.has(k)),
    };
  }
  result.checks.mutationIds = table;
  for (const [id, row] of Object.entries(table)) {
    expect(row.registered, id).toBe(true);
    expect(row.type, id).toBe('MUTATION');
    expect(row.lldParamsMissing, id).toEqual([]);
  }
});

test('lld: freeze when the viewport is scrolled, and the row count mutation with data below the new count', async ({ page }) => {
  const wb = {
    id: 'wb-s1',
    name: 'big',
    appVersion: '1.5.2',
    locale: 'enUS',
    styles: {},
    sheetOrder: ['sh1'],
    sheets: { sh1: { id: 'sh1', name: 'Sheet1', rowCount: 100, columnCount: 12, cellData: { 28: { 0: { v: 'row29', t: 1 } } } } },
  };
  await openUniver(page, { variant: 'lld', workbook: wb });
  const out = await page.evaluate(async () => {
    const api = window.S1.state.api;
    const sheet = () => window.S1.sheetState();
    const res = {};
    await api.executeCommand('sheet.command.scroll-view', { sheetViewStartRow: 10, offsetY: 0 });
    api.getActiveWorkbook().getActiveSheet().getRange(19, 2).activate();
    await new Promise((r) => setTimeout(r, 300));
    window.S1.startRecorder();
    await api.executeCommand('sheet.command.set-selection-frozen');
    await new Promise((r) => setTimeout(r, 300));
    res.scrolledFreezeMutation = window.S1.stopRecorder().filter((e) => e.phase === 'before' && e.id === 'sheet.mutation.set-frozen').map((e) => e.params);
    res.scrolledFreezeState = sheet().freeze;
    // Row count decrease below existing data, then increase again.
    await api.executeCommand('sheet.command.set-worksheet-row-count', { unitId: 'wb-s1', subUnitId: 'sh1', rowCount: 20 });
    res.afterDecrease = { rowCount: sheet().rowCount, row28: sheet().cellData?.[28] ?? null };
    await api.executeCommand('sheet.command.set-worksheet-row-count', { unitId: 'wb-s1', subUnitId: 'sh1', rowCount: 100 });
    res.afterIncrease = { rowCount: sheet().rowCount, row28: sheet().cellData?.[28] ?? null };
    return res;
  });
  result.checks.scrolledFreezeAndRowCount = out;
  expect(out.scrolledFreezeMutation.length).toBe(1);
  // startRow - ySplit is the scrolled-off part: not a top-left freeze.
  expect(out.scrolledFreezeMutation[0].startRow - out.scrolledFreezeMutation[0].ySplit).toBeGreaterThan(0);
});
