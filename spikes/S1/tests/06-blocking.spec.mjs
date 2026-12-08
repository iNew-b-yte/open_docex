// LLD P3 §12.6 blocking: menu ids for hiddenMenus() (L-17), event.cancel in BeforeCommandExecute, a
// beforeCommandExecuted listener throwing CanceledError, undo and redo (PO-18), the cell editor's own mutations, and rich
// text in a cell.
import { expect, test } from '@playwright/test';
import { clickCell, openUniver, probeResults, record } from './helpers.mjs';

const result = probeResults('06-blocking', { univer: '1.5.2' });
const U = { unitId: 'wb-s1', subUnitId: 'sh1' };
const select = (page, a1) =>
  page.evaluate((a1) => window.S1.state.api.getActiveWorkbook().getActiveSheet().getRange(a1).activate(), a1);
const exec = (page, id, params) => page.evaluate(([id, params]) => window.S1.state.api.executeCommand(id, params), [id, params]);
const cellRaw = (page, r, c, sheet = 'sh1') =>
  page.evaluate(([r, c, sheet]) => JSON.parse(JSON.stringify(window.S1.state.api.getActiveWorkbook().getWorkbook().getSheetBySheetId(sheet).getCellRaw(r, c))), [r, c, sheet]);
const blockingLog = (page) => page.evaluate(() => window.S1.blockingLog());
const setBlocking = (page, o) => page.evaluate((o) => window.S1.setBlocking(o), o);
const eventIds = (events, phase = 'before') => events.filter((e) => e.phase === phase && e.type !== 'OPERATION' && !e.id.startsWith('doc.')).map((e) => ({ id: e.id, type: e.type, options: e.options }));

/** Candidate ids for hiddenMenus(): every one is looked up in the real menu schema below. */
const CANDIDATES = {
  'hide-rows-cols': ['sheet.command.hide-row-confirm', 'sheet.command.hide-col-confirm', 'sheet.command.set-selected-rows-visible', 'sheet.command.set-selected-cols-visible'],
  'tab-colour': ['sheet.command.set-tab-color'],
  'gridlines': ['sheet.command.toggle-gridlines'],
  'hide-sheet': ['sheet.command.set-worksheet-hidden'],
  'copy-sheet (not in L-17; copy-worksheet-end is unmapped)': ['sheet.command.copy-sheet'],
  'row-col-size-by-menu (mapped, keep)': ['sheet.command.set-row-height', 'sheet.command.set-worksheet-col-width'],
  'undo-redo': ['univer.command.undo', 'univer.command.redo'],
  'protection (not in V2)': [
    'sheet.contextMenu.permission',
    'sheet.command.add-range-protection-from-toolbar',
    'sheet.command.add-range-protection-from-sheet-bar',
    'sheet.command.delete-worksheet-protection-from-sheet-bar',
    'sheet.command.change-sheet-protection-from-sheet-bar',
    'sheet.command.view-sheet-permission-from-sheet-bar',
  ],
  'docs menus visible in a cell (rich text)': [
    'doc.command.set-inline-format-bold',
    'doc.command.set-inline-format-italic',
    'doc.command.set-inline-format-underline',
    'doc.command.set-inline-format-strikethrough',
    'doc.command.set-inline-format-subscript',
    'doc.command.set-inline-format-superscript',
    'doc.command.set-inline-format-fontsize',
    'doc.command.set-inline-format-font-family',
    'doc.command.set-inline-format-text-color',
    'doc.command.set-inline-format-text-background-color',
    'doc.command.set-paragraph-named-style',
    'doc.command.order-list',
    'doc.command.bullet-list',
    'doc.command.check-list',
    'doc.command.align-action',
  ],
};

function flattenMenus(menus) {
  const found = new Map();
  const walk = (nodes, where) => {
    for (const n of nodes ?? []) {
      if (n.itemId) {
        const list = found.get(n.itemId) ?? [];
        list.push(where);
        found.set(n.itemId, list);
      }
      walk(n.children, where);
    }
  };
  for (const [pos, nodes] of Object.entries(menus)) if (Array.isArray(nodes)) walk(nodes, pos);
  return found;
}

test('hiddenMenus(): the candidate ids exist in the menu schema, and { hidden: true } removes them from the UI', async ({ page }) => {
  await openUniver(page, { variant: 'lld' });
  const menus = await page.evaluate(() => window.S1.listMenus());
  const found = flattenMenus(menus);
  const existence = {};
  for (const [group, ids] of Object.entries(CANDIDATES)) {
    existence[group] = Object.fromEntries(ids.map((id) => [id, found.get(id) ?? null]));
  }
  result.checks.menuIdsInSchema = existence;
  await page.evaluate(() => window.S1.teardown());

  const hidden = {};
  for (const ids of Object.values(CANDIDATES)) for (const id of ids) hidden[id] = { hidden: true };
  // Keep the size menu items that the bridge maps.
  delete hidden['sheet.command.set-row-height'];
  delete hidden['sheet.command.set-worksheet-col-width'];

  /** Texts of the menu items that a right click opens, and of the View tab. */
  const scan = async (hiddenMenu) => {
    await openUniver(page, { variant: 'lld', menu: hiddenMenu });
    const items = async () =>
      page.evaluate(() => [...document.querySelectorAll('[role="menuitem"], [role="menu"] *')].map((e) => e.textContent?.trim()).filter(Boolean));
    const unique = (list) => [...new Set(list)].filter((t) => t.length < 40);
    const out = {};
    // sheet tab context menu
    await page.mouse.click(122, 882, { button: 'right' });
    await page.waitForTimeout(500);
    out.tabMenu = unique(await items());
    await page.keyboard.press('Escape');
    // row header context menu
    await page.mouse.click(23, 136, { button: 'right' });
    await page.waitForTimeout(500);
    out.rowHeaderMenu = unique(await items());
    await page.keyboard.press('Escape');
    // column header context menu
    await page.mouse.click(86, 114, { button: 'right' });
    await page.waitForTimeout(500);
    out.colHeaderMenu = unique(await items());
    await page.keyboard.press('Escape');
    // View ribbon tab
    await page.mouse.click(677, 18);
    await page.waitForTimeout(500);
    out.viewTabButtons = await page.evaluate(() => [...document.querySelectorAll('[data-u-comp="ribbon-toolbar"] button, [data-u-comp="ribbon-toolbar"] [aria-label]')].map((e) => e.getAttribute('aria-label') ?? e.textContent?.trim()).filter(Boolean));
    out.startTabUndoRedoPresent = null;
    await page.mouse.click(627, 18);
    await page.waitForTimeout(400);
    out.startTabButtons = await page.evaluate(() => [...document.querySelectorAll('[data-u-comp="ribbon-toolbar"] button, [data-u-comp="ribbon-toolbar"] [aria-label]')].map((e) => e.getAttribute('aria-label') ?? e.textContent?.trim()).filter(Boolean));
    await page.evaluate(() => window.S1.teardown());
    return out;
  };
  const without = await scan({});
  const withHidden = await scan(hidden);
  result.checks.menuDomWithoutHiding = without;
  result.checks.menuDomWithHiding = withHidden;
  const removed = {
    tabMenu: without.tabMenu.filter((t) => !withHidden.tabMenu.includes(t)),
    rowHeaderMenu: without.rowHeaderMenu.filter((t) => !withHidden.rowHeaderMenu.includes(t)),
    colHeaderMenu: without.colHeaderMenu.filter((t) => !withHidden.colHeaderMenu.includes(t)),
    viewTabButtons: without.viewTabButtons.filter((t) => !withHidden.viewTabButtons.includes(t)),
    startTabButtons: without.startTabButtons.filter((t) => !withHidden.startTabButtons.includes(t)),
  };
  result.checks.menuItemsRemovedByHiding = removed;
  expect(Object.values(removed).flat().length).toBeGreaterThan(0);
});

test('event.cancel = true in BeforeCommandExecute cancels a command (facade layer only)', async ({ page }) => {
  await openUniver(page, { variant: 'lld' });
  const out = {};
  // Control: set-tab-color runs when nothing blocks it.
  out.controlResult = await exec(page, 'sheet.command.set-tab-color', { value: '#ff0000' });
  out.controlTabColor = await page.evaluate(() => window.S1.sheetState('sh1').tabColor);
  await exec(page, 'sheet.command.set-tab-color', { value: '' });
  await setBlocking(page, { cancelCommands: true, backstop: 'off', undoRedo: false });
  const blocked = await record(page, async () => {
    out.blockedResult = await exec(page, 'sheet.command.set-tab-color', { value: '#00ff00' });
  });
  out.blockedTabColor = await page.evaluate(() => window.S1.sheetState('sh1').tabColor);
  out.blockedEvents = blocked.events.map((e) => ({ phase: e.phase, id: e.id, type: e.type }));
  out.log = await blockingLog(page);
  // A command that is not blocked still runs.
  out.allowedResult = await exec(page, 'sheet.command.set-range-values', { ...U, range: { startRow: 8, endRow: 8, startColumn: 0, endColumn: 0 }, value: { v: 'ok' } });
  result.checks.eventCancelFacade = out;
  expect(out.controlResult).toBe(true);
  expect(out.blockedResult).toBe(false);
  expect(out.blockedEvents.some((e) => e.phase === 'after')).toBe(false);
  expect(out.allowedResult).toBe(true);
});

test('a beforeCommandExecuted listener throwing CanceledError cancels a mutation; partly applied commands', async ({ page }) => {
  await openUniver(page, { variant: 'lld' });
  const out = {};
  // 1. A single mutation, called directly.
  await setBlocking(page, { cancelCommands: false, backstop: 'scoped', undoRedo: false });
  out.directMutationResult = await page.evaluate(() => window.S1.state.api.syncExecuteCommand('sheet.mutation.set-tab-color', { unitId: 'wb-s1', subUnitId: 'sh1', color: '#123456' }));
  out.directMutationTabColor = await page.evaluate(() => window.S1.sheetState('sh1').tabColor);
  out.directMutationLog = await blockingLog(page);
  // 2. The same blocked mutation reached through its command (no facade-layer cancel).
  out.commandResult = await exec(page, 'sheet.command.set-tab-color', { value: '#654321' });
  out.commandTabColor = await page.evaluate(() => window.S1.sheetState('sh1').tabColor);
  // 3. A command whose first mutation is allowed and whose later one is not: copy-sheet.
  const sheetsBefore = await page.evaluate(() => window.S1.state.api.getActiveWorkbook().getSheets().map((s) => s.getSheetName()));
  const copy = await record(page, async () => {
    out.copySheetResult = await exec(page, 'sheet.command.copy-sheet', { unitId: 'wb-s1', subUnitId: 'sh1' }).catch((e) => `threw: ${String(e).slice(0, 200)}`);
  });
  const sheetsAfter = await page.evaluate(() => window.S1.state.api.getActiveWorkbook().getSheets().map((s) => s.getSheetName()));
  out.copySheet = { sheetsBefore, sheetsAfter, events: eventIds(copy.events, 'before'), executed: eventIds(copy.events, 'after').map((e) => e.id), log: await blockingLog(page) };
  // 4. A whole-column format: set-range-values is allowed, and what else does it emit?
  await page.evaluate(() => window.S1.setBlocking(null));
  await select(page, 'B1:B30');
  const colFormatOpen = await record(page, () => exec(page, 'sheet.command.set-range-bold'));
  out.wholeColumnBoldUnblocked = { events: eventIds(colFormatOpen.events, 'after') };
  await setBlocking(page, { cancelCommands: true, backstop: 'scoped', undoRedo: false });
  await select(page, 'C1:C30');
  const colFormatBlocked = await record(page, () => exec(page, 'sheet.command.set-range-bold'));
  out.wholeColumnBoldBlocked = { events: eventIds(colFormatBlocked.events, 'after'), log: await blockingLog(page) };
  result.checks.mutationCancel = out;
  expect(out.directMutationResult).toBe(false);
  expect(out.directMutationTabColor ?? null).toBeNull();
});

test('LLD §12.6.3 backstop as written (every non-collab MUTATION outside the allowlist) cancels the cell editor itself', async ({ page }) => {
  const out = {};
  for (const mode of ['off', 'literal', 'scoped']) {
    await openUniver(page, { variant: 'formula-ui' });
    await setBlocking(page, { cancelCommands: true, backstop: mode, undoRedo: false });
    await clickCell(page, 12, 1);
    await page.keyboard.type('abc', { delay: 25 });
    await page.keyboard.press('Enter');
    await page.waitForTimeout(500);
    out[mode] = { cellAfterTyping: await cellRaw(page, 12, 1), cancelled: (await blockingLog(page)).reduce((acc, c) => ({ ...acc, [c.id]: (acc[c.id] ?? 0) + 1 }), {}) };
    await page.evaluate(() => window.S1.teardown());
  }
  result.checks.backstopVsCellEditor = out;
  expect(out.off.cellAfterTyping.v).toBe('abc');
  expect(out.scoped.cellAfterTyping.v).toBe('abc');
});

test('undo and redo: the facade BeforeCommandExecute never sees them; BeforeUndo/BeforeRedo or a service listener cancel them', async ({ page }) => {
  const out = {};
  const pressUndo = (key) => page.keyboard.press(key);
  const run = async (name, blockingOpts) => {
    await openUniver(page, { variant: 'formula-ui' });
    await page.evaluate(() => {
      window.__beforeSeen = [];
      const api = window.S1.state.api;
      api.addEvent(api.Event.BeforeCommandExecute, (e) => window.__beforeSeen.push(e.id));
    });
    // An undoable edit: bold on A1.
    await select(page, 'A1');
    await exec(page, 'sheet.command.set-range-bold');
    await page.waitForTimeout(200);
    const bold = async () => (await page.evaluate(() => window.S1.sheetState('sh1').cellData[0][0].s)) ?? null;
    const afterBold = await bold();
    if (blockingOpts !== null) await setBlocking(page, blockingOpts);
    const viaCommand = await exec(page, 'univer.command.undo');
    const afterCommandUndo = await bold();
    // toolbar button (Start tab, undo icon)
    await page.mouse.click(45, 55);
    await page.waitForTimeout(250);
    const afterButtonUndo = await bold();
    // keyboard on the canvas
    await clickCell(page, 0, 0);
    await pressUndo('Control+z');
    await page.waitForTimeout(250);
    const afterCtrlZ = await bold();
    const redoCmd = await exec(page, 'univer.command.redo');
    await pressUndo('Control+y');
    await page.waitForTimeout(250);
    out[name] = {
      afterBold,
      commandUndoReturned: viaCommand,
      afterCommandUndo,
      afterToolbarButtonUndo: afterButtonUndo,
      afterCtrlZ,
      redoCommandReturned: redoCmd,
      afterCtrlY: await bold(),
      facadeBeforeCommandExecuteSawUndoRedo: (await page.evaluate(() => window.__beforeSeen)).filter((id) => /undo|redo/.test(id)),
      log: (await blockingLog(page)).reduce((acc, c) => ({ ...acc, [c.layer]: (acc[c.layer] ?? 0) + 1 }), {}),
    };
    await page.evaluate(() => window.S1.teardown());
  };
  await run('unblocked', null);
  await run('facadeBeforeUndoRedoOnly', { cancelCommands: false, backstop: 'off', undoRedo: 'facade' });
  result.checks.undoRedo = out;
  expect(out.unblocked.afterBold).not.toBeNull();
});

test('undo/redo through the service layer only, and Ctrl+Z inside the open cell editor', async ({ page }) => {
  const out = {};
  await openUniver(page, { variant: 'formula-ui' });
  await select(page, 'A1');
  await exec(page, 'sheet.command.set-range-bold');
  await page.waitForTimeout(200);
  const bold = async () => (await page.evaluate(() => window.S1.sheetState('sh1').cellData[0][0].s)) ?? null;
  out.afterBold = await bold();
  await setBlocking(page, { cancelCommands: false, backstop: 'off', undoRedo: 'service' });
  out.undoCommandReturned = await exec(page, 'univer.command.undo');
  out.afterUndoCommand = await bold();
  await page.mouse.click(45, 55);
  await page.waitForTimeout(250);
  out.afterUndoButton = await bold();
  await clickCell(page, 0, 0);
  await page.keyboard.press('Control+z');
  await page.waitForTimeout(250);
  out.afterCtrlZ = await bold();
  out.log = await blockingLog(page);
  // Ctrl+Z while the cell editor is open.
  await clickCell(page, 12, 1);
  await page.keyboard.type('abc', { delay: 25 });
  await page.keyboard.press('Control+z');
  await page.waitForTimeout(250);
  out.editorTextAfterCtrlZ = await page.evaluate(() => {
    const S = window.S1;
    const ed = S.state.injector.get(S.IEditorService).getEditor('__INTERNAL_EDITOR__DOCS_NORMAL');
    return (ed.getDocumentData().body?.dataStream ?? '').replace(/\r\n$/, '');
  });
  result.checks.undoRedoServiceLayer = out;
  expect(out.afterUndoCommand).toEqual(out.afterBold);
  expect(out.afterCtrlZ).toEqual(out.afterBold);
});

test('rich text in a cell: bold inside the editor produces p; blocking the doc inline-format commands keeps the cell plain', async ({ page }) => {
  const out = {};
  const typeBold = async (blockDocCommands) => {
    await openUniver(page, { variant: 'formula-ui' });
    if (blockDocCommands) {
      await page.evaluate(() => {
        const api = window.S1.state.api;
        api.addEvent(api.Event.BeforeCommandExecute, (e) => {
          if (/^doc\.command\.(set-inline-format|order-list|bullet-list|check-list|align-action|set-paragraph-named-style)/.test(e.id)) e.cancel = true;
        });
      });
    }
    await clickCell(page, 12, 1);
    await page.keyboard.type('abc', { delay: 25 });
    await page.keyboard.press('Control+a');
    const keyRun = await record(page, () => page.keyboard.press('Control+b'));
    await page.keyboard.press('Enter');
    await page.waitForTimeout(500);
    const raw = await cellRaw(page, 12, 1);
    const res = { commandsOnCtrlB: keyRun.events.filter((e) => e.phase === 'before' && e.type !== 'OPERATION').map((e) => e.id), cellRaw: raw };
    await page.evaluate(() => window.S1.teardown());
    return res;
  };
  out.unblocked = await typeBold(false);
  out.docCommandsCancelled = await typeBold(true);
  result.checks.richTextInCell = out;
  expect(out.unblocked.cellRaw.v ?? out.unblocked.cellRaw.p).toBeTruthy();
});

test('read-only backstop: every non-collab mutation is cancelled while read-only, fromCollab still applies', async ({ page }) => {
  await openUniver(page, { variant: 'lld' });
  await setBlocking(page, { cancelCommands: true, backstop: 'scoped', readOnly: true, undoRedo: true });
  const out = {};
  out.localCommandResult = await exec(page, 'sheet.command.set-range-values', { ...U, range: { startRow: 8, endRow: 8, startColumn: 0, endColumn: 0 }, value: { v: 'local' } });
  out.afterLocal = await cellRaw(page, 8, 0);
  out.remoteResult = await page.evaluate(() =>
    window.S1.state.api.syncExecuteCommand('sheet.mutation.set-range-values', { unitId: 'wb-s1', subUnitId: 'sh1', cellValue: { 9: { 0: { v: 'remote', t: 1 } } } }, { fromCollab: true }),
  );
  out.afterRemote = await cellRaw(page, 9, 0);
  out.log = await blockingLog(page);
  result.checks.readOnlyBackstop = out;
  expect(out.afterLocal).toBeNull();
  expect(out.afterRemote.v).toBe('remote');
});
