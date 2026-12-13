// What the sheet editor does not allow (LLD Part 3 §12.6 "Tests (V2)": "hide-row and undo are
// unavailable", "a view session cannot edit"; §0 L-17, PO-18). "Unavailable" is checked at every
// layer the user can reach: the menu items are not there, the commands do nothing when called,
// and nothing is sent to the server or shown to the other browser.
import {
  cellValue,
  clearCommands,
  clickCell,
  commandsSince,
  expect,
  openRowMenu,
  menuLabels,
  openSheet,
  rawCell,
  settled,
  spySubmits,
  test,
  typeInCell,
  workbookOf,
} from '../../harness/sheet-fixtures.mjs';

const newPage = async (browser) => (await browser.newContext()).newPage();

/** The Univer command ids of the ribbon items on the page (every tab that is rendered). */
const ribbonCommands = (page) =>
  page.evaluate(() => [...new Set([...document.querySelectorAll('[data-u-command]')].map((e) => e.getAttribute('data-u-command')))]);

const BOOK = workbookOf([{ name: 'Sheet1', cells: { A1: { v: 'one' }, A2: { v: 'two' }, B3: { v: 'three' } } }]);

test('hide row is unavailable: no menu item, and calling the command changes nothing', async ({ browser, startServer }) => {
  const h = await startServer();
  await h.addSheetDoc('book', BOOK);
  const a = await newPage(browser);
  const b = await newPage(browser);
  const submits = spySubmits(a);
  await openSheet(a, h, { user: 'alice' });
  await openSheet(b, h, { user: 'bob' });

  // The row header menu offers no way to hide or unhide a row. (Univer's own has "Hide Selected Row".)
  const menu = await openRowMenu(a, 2);
  const labels = await menuLabels(menu);
  expect(labels).toContain('Delete Selected Row');
  expect(labels.filter((l) => /hide|unhide|show/i.test(l))).toEqual([]);
  await a.keyboard.press('Escape');

  // The ribbon has no such item either.
  const ids = await ribbonCommands(a);
  expect(ids.filter((id) => /hide|visible/i.test(id))).toEqual([]);

  // Calling the commands, as a script or a shortcut would, does nothing: the rows and columns stay
  // visible, no submit frame is sent, and the other browser sees no change.
  await clearCommands(a);
  await a.evaluate(() => {
    const ws = window.odx.sheet.api().getActiveWorkbook().getActiveSheet();
    ws.hideRows(1, 2);
    ws.hideColumns(1, 1);
  });
  await a.waitForTimeout(500);
  // The calls reached Univer's command service, and the hide commands were refused there.
  const hiding = await commandsSince(a);
  expect(hiding.attempted.filter((id) => /hidden/.test(id)).length).toBeGreaterThan(0);
  expect(hiding.executed.filter((id) => /hidden|visible/.test(id))).toEqual([]);
  const visible = await a.evaluate(() => {
    const ws = window.odx.sheet.worksheet();
    return { rows: [0, 1, 2, 3].map((r) => ws.getRowVisible(r)), cols: [0, 1, 2].map((c) => ws.getColVisible(c)) };
  });
  expect(visible).toEqual({ rows: [true, true, true, true], cols: [true, true, true] });
  expect(submits).toEqual([]);
  const sees = await b.evaluate(() => {
    const ws = window.odx.sheet.worksheet();
    return { rows: [0, 1, 2, 3].map((r) => ws.getRowVisible(r)), cols: [0, 1, 2].map((c) => ws.getColVisible(c)) };
  });
  expect(sees).toEqual(visible);

  // The editor is still usable afterwards: an ordinary edit goes through.
  await typeInCell(a, 'C5', 'still works');
  await expect.poll(() => cellValue(b, 'C5')).toEqual({ v: 'still works' });
  expect(submits).toHaveLength(1);
});

test('undo and redo are unavailable: no ribbon item, and Ctrl+Z, Ctrl+Y and the commands change nothing', async ({ browser, startServer }) => {
  const h = await startServer();
  await h.addSheetDoc('book', BOOK);
  const a = await newPage(browser);
  const b = await newPage(browser);
  const submits = spySubmits(a);
  await openSheet(a, h, { user: 'alice' });
  await openSheet(b, h, { user: 'bob' });

  // No undo or redo item in the ribbon of any tab (Start is shown; View and Formulas are opened).
  for (const tab of ['Start', 'Formulas', 'View']) {
    await a.getByText(tab, { exact: true }).first().click();
    const ids = await ribbonCommands(a);
    expect(ids.filter((id) => /undo|redo/i.test(id))).toEqual([]);
  }
  await a.getByText('Start', { exact: true }).first().click();

  // An edit, then the undo keys: the edit stays, nothing is sent, the other browser keeps it.
  await typeInCell(a, 'C5', 'typed');
  await settled(a);
  await expect.poll(() => cellValue(b, 'C5')).toEqual({ v: 'typed' });
  const sent = submits.length;
  await clickCell(a, 'C5');
  await clearCommands(a);
  await a.keyboard.press('Control+z');
  await a.keyboard.press('Control+z');
  await a.keyboard.press('Control+y');
  await a.keyboard.press('Control+Shift+z');
  // Calling undo and redo through the API is cancelled as well.
  const results = await a.evaluate(async () => {
    const api = window.odx.sheet.api();
    return [await api.undo().catch(() => 'cancelled'), await api.redo().catch(() => 'cancelled')];
  });
  expect(results.every((r) => r === false || r === 'cancelled')).toBe(true);
  await a.waitForTimeout(500);
  // The keys reached Univer's command service, and it refused them: undo and redo were asked for
  // and never ran.
  const undoing = await commandsSince(a);
  expect(undoing.attempted).toEqual(expect.arrayContaining(['univer.command.undo', 'univer.command.redo']));
  expect(undoing.executed.filter((id) => /undo|redo/.test(id))).toEqual([]);
  expect(await cellValue(a, 'C5')).toEqual({ v: 'typed' });
  expect(await cellValue(b, 'C5')).toEqual({ v: 'typed' });
  expect(submits).toHaveLength(sent);
  expect(await rawCell(a, 'A1')).toMatchObject({ v: 'one' });
});

test('a view session cannot edit, sends nothing, and still sees the other browser', async ({ browser, startServer }) => {
  const h = await startServer();
  await h.addSheetDoc('book', BOOK);
  const a = await newPage(browser);
  const v = await newPage(browser);
  const viewerSubmits = spySubmits(v);
  await openSheet(a, h, { user: 'alice' });
  await openSheet(v, h, { user: 'victor', access: 'view' });
  await expect(v.locator('.odx-badge')).toHaveText('View only');

  // Typing, deleting a value and layout commands do nothing in the view session.
  await clearCommands(v);
  await typeInCell(v, 'C5', 'nope');
  await clickCell(v, 'A1');
  await v.keyboard.press('Delete');
  await v.evaluate(() => {
    const ws = window.odx.sheet.api().getActiveWorkbook().getActiveSheet();
    ws.getRange('D4').setValue('script');
    ws.insertRows(1, 1);
    ws.setColumnWidth(2, 200);
    ws.getRange('A1:B1').merge();
  });
  await v.waitForTimeout(500);
  // The facade calls reached Univer's command service, and no mutation of the sheet ran.
  const tried = await commandsSince(v);
  expect(tried.attempted.filter((id) => id.startsWith('sheet.command.')).length).toBeGreaterThan(0);
  expect(tried.executed.filter((id) => id.startsWith('sheet.mutation.'))).toEqual([]);
  expect(await cellValue(v, 'C5')).toBeNull();
  expect(await cellValue(v, 'D4')).toBeNull();
  expect(await cellValue(v, 'A1')).toEqual({ v: 'one' });
  expect(await cellValue(v, 'A2')).toEqual({ v: 'two' });
  expect(await v.evaluate(() => window.odx.sheet.worksheet().getMergeData().length)).toBe(0);
  expect(await v.evaluate(() => window.odx.sheet.worksheet().getRowCount())).toBe(50);
  expect(viewerSubmits).toEqual([]);

  // The other browser's edits still appear, and the viewer still sends nothing.
  await typeInCell(a, 'C5', 'from-alice');
  await expect.poll(() => cellValue(v, 'C5')).toEqual({ v: 'from-alice' });
  expect(viewerSubmits).toEqual([]);
  // The server has only Alice's edit.
  await expect.poll(async () => (await h.storedWorkbook('book')).sheets[0].cells['4']?.['2'], { timeout: 30_000 }).toEqual({ v: 'from-alice' });
  const stored = (await h.storedWorkbook('book')).sheets[0];
  expect(stored.cells['0']['0']).toEqual({ v: 'one' });
  expect(stored.merges).toEqual([]);
  expect(stored.colWidths).toEqual({});
});
