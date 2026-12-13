// The sheet editor's UI in a real browser (project owner, LLD §0.5 S-60, S-62): it boots, the
// menus show what `ui.toolbar.sheet.items` and the blocked-feature list say, a value, a number and
// a formula typed in the cell editor reach the model and the other browser, Ctrl+Z changes
// nothing, and the cell editor closes when a remote delete removes its row.
import {
  cellValue,
  clearCommands,
  clickCell,
  commandsSince,
  deleteRow,
  expect,
  insertRowAbove,
  menuLabels,
  openRowMenu,
  openSheet,
  pointOf,
  rawCell,
  settled,
  shownCell,
  spySubmits,
  test,
  typeInCell,
  watchErrors,
  workbookOf,
} from '../../harness/sheet-fixtures.mjs';

const newPage = async (browser) => (await browser.newContext()).newPage();

const BOOK = workbookOf([
  { name: 'Sheet1', cells: { A1: { v: 1 }, B1: { v: 2 }, C1: { v: 3, f: 'A1+B1' }, A5: { v: 'row5' } } },
  { name: 'Sheet2' },
]);

// --- the ribbon ---------------------------------------------------------------------------------------

/** The Univer menu ids of each `ui.toolbar.sheet.items` entry (LLD §0.5 S-60; `frontend/src/sheet/toolbarMenus.ts`). */
const ITEM_IDS = {
  paste: 'sheet.menu.paste',
  formatPainter: 'ui.operation.activate-format-painter',
  clearFormat: 'ui.command.clear-formatting',
  fontFamily: 'sheet.command.set-range-font-family',
  fontSize: 'sheet.command.set-range-fontsize',
  fontSizeIncrease: 'sheet.command.set-range-font-increase',
  fontSizeDecrease: 'sheet.command.set-range-font-decrease',
  bold: 'sheet.command.set-range-bold',
  italic: 'sheet.command.set-range-italic',
  underline: 'sheet.command.set-range-underline',
  strike: 'sheet.command.set-range-stroke',
  textColor: 'sheet.command.set-range-text-color',
  fillColor: 'sheet.command.set-background-color',
  border: 'sheet.command.set-border-basic',
  alignHorizontal: 'sheet.command.set-horizontal-text-align',
  alignVertical: 'sheet.command.set-vertical-text-align',
  wrap: 'sheet.command.set-text-wrap',
  merge: 'sheet.command.add-worksheet-merge',
  freeze: 'sheet.toolbar.sheet-frozen',
  zoom: 'sheet.menu.zoom-ratio',
};

/** The menu ids of the features the V2 model cannot represent (LLD §12.6 item 1, L-17, S-60). */
const BLOCKED_IDS = [
  'sheet.command.hide-row-confirm',
  'sheet.command.set-selected-rows-visible',
  'sheet.command.hide-col-confirm',
  'sheet.command.set-selected-cols-visible',
  'sheet.command.set-tab-color',
  'sheet.command.toggle-gridlines',
  'sheet.command.set-worksheet-hidden',
  'ui-sheet.command.show-menu-list',
  'sheet.command.set-shrink-to-fit',
  'sheet.command.set-text-rotation',
  'univer.command.undo',
  'univer.command.redo',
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
  'sheet.command.copy-sheet',
  'sheet.contextMenu.permission',
  'sheet.command.add-range-protection-from-toolbar',
  'sheet.command.add-range-protection-from-sheet-bar',
  'sheet.command.delete-worksheet-protection-from-sheet-bar',
  'sheet.command.change-sheet-protection-from-sheet-bar',
  'sheet.command.view-sheet-permission-from-sheet-bar',
];

/** The Univer menu ids of every ribbon tab (Start, Formulas and View are opened in turn; Start is left open). */
async function ribbonIds(page) {
  const ids = new Set();
  for (const tab of ['Formulas', 'View', 'Start']) {
    await page.getByText(tab, { exact: true }).first().click();
    const found = await page.evaluate(() => [...document.querySelectorAll('[data-u-command]')].map((e) => e.getAttribute('data-u-command')));
    for (const id of found) ids.add(id);
  }
  return ids;
}

// --- boot ---------------------------------------------------------------------------------------------

test('the sheet editor boots, shows the workbook, and tears down and boots again', async ({ page, startServer }) => {
  const h = await startServer();
  await h.addSheetDoc('book', BOOK);
  const errors = watchErrors(page);
  await openSheet(page, h, { user: 'alice' });

  // Univer's UI is there: the sheet tabs, the grid, the status bar of the shell.
  await expect(page.getByText('Sheet1', { exact: true })).toBeVisible();
  await expect(page.getByText('Sheet2', { exact: true })).toBeVisible();
  await expect(page.locator('.odx-statusbar')).toContainText('Connected');
  expect(await page.evaluate(() => window.odx.sheet.sheetNames())).toEqual(['Sheet1', 'Sheet2']);
  // The workbook is what the server sent: values, and a formula with its cached value shown (no recalculation).
  expect(await cellValue(page, 'A1')).toEqual({ v: 1 });
  expect(await cellValue(page, 'C1')).toEqual({ v: 3, f: '=A1+B1' });
  expect((await shownCell(page, 'C1')).v).toBe(3);
  expect(await cellValue(page, 'A5')).toEqual({ v: 'row5' });
  // A click selects the cell the user aimed at.
  await clickCell(page, 'D7');
  expect(await page.evaluate(() => window.odx.log.errors)).toEqual([]);
  expect(errors).toEqual([]);

  // `destroy()` takes Univer away: its canvases, its popups and the socket.
  await page.evaluate(() => window.odx.handle.destroy());
  await expect.poll(() => page.evaluate(() => window.odx.openSockets)).toBe(0);
  await expect.poll(() => page.locator('canvas').count()).toBe(0);
  expect(await page.evaluate(() => document.querySelectorAll('[class*="univer-"]').length)).toBe(0);

  // And the same page can mount a sheet again.
  await page.evaluate(() => window.odx.start({ documentId: 'book', token: 'edit:alice', kind: 'sheet' }));
  await expect.poll(() => page.evaluate(() => window.odx.sheet.sheetNames().length)).toBe(2);
  await expect.poll(() => cellValue(page, 'C1')).toEqual({ v: 3, f: '=A1+B1' });
  expect(errors).toEqual([]);
});

// --- menus --------------------------------------------------------------------------------------------

test('every toolbar item is shown by default, and the blocked ones are not', async ({ page, startServer }) => {
  const h = await startServer();
  await h.addSheetDoc('book', BOOK);
  await openSheet(page, h, { user: 'alice' });
  const ids = await ribbonIds(page);
  for (const [item, id] of Object.entries(ITEM_IDS)) expect(ids.has(id), `${item} (${id}) is in the ribbon`).toBe(true);
  for (const id of BLOCKED_IDS) expect(ids.has(id), `${id} is not in the ribbon`).toBe(false);
});

test('an item left out of ui.toolbar.sheet.items is not shown; the others still are', async ({ page, startServer }) => {
  const h = await startServer();
  await h.addSheetDoc('book', BOOK);
  const keep = ['bold', 'italic', 'merge', 'freeze'];
  const submits = spySubmits(page);
  await openSheet(page, h, { user: 'alice', sheetItems: keep });
  const ids = await ribbonIds(page);
  for (const [item, id] of Object.entries(ITEM_IDS)) expect(ids.has(id), `${item} (${id})`).toBe(keep.includes(item));
  for (const id of BLOCKED_IDS) expect(ids.has(id), `${id} is not in the ribbon`).toBe(false);
  // What is left still works: bold through its button changes the cell's style, and the model has it.
  await clickCell(page, 'A1');
  await page.locator('[data-u-command="sheet.command.set-range-bold"]').first().click();
  await expect.poll(() => submits.length).toBe(1);
  expect(submits[0].ops.map((o) => o.type)).toEqual(['defineStyle', 'setCells']);
  expect(submits[0].ops[0].style).toEqual({ font: { bold: true } });
});

test('the context menus have no way to hide, protect or recolour', async ({ page, startServer }) => {
  const h = await startServer();
  await h.addSheetDoc('book', BOOK);
  await openSheet(page, h, { user: 'alice' });
  const forbidden = /hide|unhide|show|protect|permission|colou?r|gridline/i;

  // The row header menu and the column header menu: Univer's own have "Hide Selected Row" and so on.
  const rowMenu = await openRowMenu(page, 3);
  const rowLabels = await menuLabels(rowMenu);
  expect(rowLabels).toEqual(expect.arrayContaining(['Delete Selected Row', 'Fit for data']));
  expect(rowLabels.filter((l) => forbidden.test(l))).toEqual([]);
  await page.keyboard.press('Escape');
  await clickCell(page, 'F9');

  const colPoint = await pointOf(page, 'B1');
  const gridTop = (await pointOf(page, 'A1')).y - 22;
  await page.mouse.click(colPoint.x, gridTop, { button: 'right' });
  const colMenu = page.locator('section.univer-popup', { hasText: 'Delete Selected Column' });
  await expect(colMenu).toBeVisible();
  const colLabels = await menuLabels(colMenu);
  expect(colLabels).toEqual(expect.arrayContaining(['Delete Selected Column', 'Fit for data']));
  expect(colLabels.filter((l) => forbidden.test(l))).toEqual([]);
  await page.keyboard.press('Escape');
  await clickCell(page, 'F9');

  // The cell menu.
  const cell = await pointOf(page, 'B3');
  await page.mouse.click(cell.x, cell.y, { button: 'right' });
  const cellMenu = page.locator('section.univer-popup', { hasText: 'Copy Special' });
  await expect(cellMenu).toBeVisible();
  const cellLabels = await menuLabels(cellMenu);
  expect(cellLabels).toEqual(expect.arrayContaining(['Copy', 'Paste', 'Clear']));
  expect(cellLabels.filter((l) => forbidden.test(l))).toEqual([]);
  await page.keyboard.press('Escape');
  await clickCell(page, 'F9');

  // The sheet tab menu has no hide, unhide, copy, tab colour or protection item.
  await page.getByText('Sheet1', { exact: true }).click({ button: 'right' });
  const tabMenu = page.locator('section.univer-popup', { hasText: 'Rename' });
  await expect(tabMenu).toBeVisible();
  const tabLabels = await menuLabels(tabMenu);
  expect(tabLabels).toEqual(expect.arrayContaining(['Delete', 'Rename']));
  expect(tabLabels.filter((l) => /^hide|unhide|copy|colou?r|protect|permission/i.test(l))).toEqual([]);
});

// --- typing -------------------------------------------------------------------------------------------

test('a value, a number and a formula typed in the cell editor reach the model and the other browser', async ({ browser, startServer }) => {
  const h = await startServer();
  await h.addSheetDoc('book', BOOK);
  const a = await newPage(browser);
  const b = await newPage(browser);
  const errors = watchErrors(a);
  const submits = spySubmits(a);
  await openSheet(a, h, { user: 'alice' });
  await openSheet(b, h, { user: 'bob' });

  await typeInCell(a, 'B3', 'hello');
  await typeInCell(a, 'E3', '42');
  await typeInCell(a, 'D3', '=A1+B1');
  await settled(a);

  // One submit each, with the ops the model defines: the value and the clearing of the formula field, and so on.
  const cells = submits.map((s) => s.ops);
  expect(cells).toEqual([
    [{ type: 'setCells', sheetId: 'sh1', cells: [{ r: 2, c: 1, v: 'hello', f: null }] }],
    [{ type: 'setCells', sheetId: 'sh1', cells: [{ r: 2, c: 4, v: 42, f: null }] }],
    [{ type: 'setCells', sheetId: 'sh1', cells: [{ r: 2, c: 3, v: null, f: 'A1+B1' }] }],
  ]);

  for (const page of [a, b]) {
    await expect.poll(() => cellValue(page, 'D3')).toEqual({ f: '=A1+B1' });
    expect(await cellValue(page, 'B3')).toEqual({ v: 'hello' });
    // The number is a number, not the text "42".
    expect(await cellValue(page, 'E3')).toEqual({ v: 42 });
    // PO-30: a formula with no calculated value shows its formula text ("not calculated"), in grey italics.
    const shown = await shownCell(page, 'D3');
    expect(shown.v).toBe('=A1+B1');
    expect(shown.interceptorStyle).toMatchObject({ it: 1 });
  }

  // The server saved them in the model's form: the formula without `=`, and no value for it.
  await expect.poll(async () => (await h.storedWorkbook('book')).sheets[0].cells['2']?.['3'], { timeout: 30_000 }).toEqual({ f: 'A1+B1' });
  const row = (await h.storedWorkbook('book')).sheets[0].cells['2'];
  expect(row['1']).toEqual({ v: 'hello' });
  expect(row['4']).toEqual({ v: 42 });
  expect(errors).toEqual([]);
});

// --- Ctrl+Z -------------------------------------------------------------------------------------------

test('Ctrl+Z changes nothing: not in the open cell editor, and not after the edit is committed', async ({ browser, startServer }) => {
  const h = await startServer();
  await h.addSheetDoc('book', BOOK);
  const a = await newPage(browser);
  const b = await newPage(browser);
  const submits = spySubmits(a);
  await openSheet(a, h, { user: 'alice' });
  await openSheet(b, h, { user: 'bob' });

  // In the open cell editor: type, Ctrl+Z, and the text is still there when the edit is committed.
  await clickCell(a, 'B3');
  await a.keyboard.type('abc', { delay: 25 });
  await expect.poll(() => a.evaluate(() => window.odx.sheet.editorCell())).toMatchObject({ row: 2, col: 1 });
  await clearCommands(a);
  await a.keyboard.press('Control+z');
  await a.waitForTimeout(300);
  expect((await commandsSince(a)).executed.filter((id) => /undo|redo/.test(id))).toEqual([]);
  await a.keyboard.press('Enter');
  await expect.poll(() => cellValue(b, 'B3')).toEqual({ v: 'abc' });

  // After the commit: Ctrl+Z leaves the cell and the other browser alone, and nothing more is sent.
  await settled(a);
  const sent = submits.length;
  await clickCell(a, 'B3');
  await a.keyboard.press('Control+z');
  await a.keyboard.press('Control+y');
  await a.waitForTimeout(500);
  expect(await cellValue(a, 'B3')).toEqual({ v: 'abc' });
  expect(await cellValue(b, 'B3')).toEqual({ v: 'abc' });
  expect(submits).toHaveLength(sent);
});

// --- the cell editor and remote changes -----------------------------------------------------------------

test('the cell editor closes, without committing, when a remote delete removes its row', async ({ browser, startServer }) => {
  const h = await startServer();
  await h.addSheetDoc('book', BOOK);
  const a = await newPage(browser);
  const b = await newPage(browser);
  const submits = spySubmits(a);
  await openSheet(a, h, { user: 'alice' });
  await openSheet(b, h, { user: 'bob' });

  // A starts typing in B6 and has not committed.
  await clickCell(a, 'B6');
  await a.keyboard.type('draft', { delay: 25 });
  await expect.poll(() => a.evaluate(() => window.odx.sheet.editorCell())).toMatchObject({ row: 5, col: 1 });

  // B deletes row 6. A's editor closes by itself.
  await deleteRow(b, 6);
  await expect.poll(() => a.evaluate(() => window.odx.sheet.editorCell())).toBeNull();

  // A pressing Enter now commits nothing: the draft is not written into whatever cell took the place.
  await a.keyboard.press('Enter');
  await a.waitForTimeout(500);
  for (const at of ['B5', 'B6', 'B7']) {
    expect(await cellValue(a, at), `A's ${at}`).toBeNull();
    expect(await cellValue(b, at), `B's ${at}`).toBeNull();
  }
  expect(submits).toEqual([]);
  // The editor works for the next edit.
  await typeInCell(a, 'B2', 'after');
  await expect.poll(() => cellValue(b, 'B2')).toEqual({ v: 'after' });
});

test('the cell editor stays on its cell when a row is inserted above it, and a commit lands there', async ({ browser, startServer }) => {
  const h = await startServer();
  await h.addSheetDoc('book', BOOK);
  const a = await newPage(browser);
  const b = await newPage(browser);
  await openSheet(a, h, { user: 'alice' });
  await openSheet(b, h, { user: 'bob' });

  await clickCell(a, 'B9');
  await a.keyboard.type('moved', { delay: 25 });
  await expect.poll(() => a.evaluate(() => window.odx.sheet.editorCell())).toMatchObject({ row: 8, col: 1 });

  // B inserts a row above row 3: A's editor follows its cell down to row 10.
  await insertRowAbove(b, 3);
  await expect.poll(() => a.evaluate(() => window.odx.sheet.editorCell())).toMatchObject({ row: 9, col: 1 });

  await a.keyboard.press('Enter');
  for (const page of [a, b]) {
    await expect.poll(() => cellValue(page, 'B10')).toEqual({ v: 'moved' });
    expect(await cellValue(page, 'B9')).toBeNull();
  }
  await expect.poll(async () => (await h.storedWorkbook('book')).sheets[0].cells['9']?.['1'], { timeout: 30_000 }).toEqual({ v: 'moved' });
});

test('a remote edit of the cell being edited leaves the editor open, and the commit that follows wins', async ({ browser, startServer }) => {
  const h = await startServer();
  await h.addSheetDoc('book', BOOK);
  const a = await newPage(browser);
  const b = await newPage(browser);
  await openSheet(a, h, { user: 'alice' });
  await openSheet(b, h, { user: 'bob' });

  await clickCell(a, 'B2');
  await a.keyboard.type('mine', { delay: 25 });
  await expect.poll(() => a.evaluate(() => window.odx.sheet.editorCell())).toMatchObject({ row: 1, col: 1 });

  // B writes the same cell while A's editor is open. The editor stays open.
  await typeInCell(b, 'B2', 'theirs');
  await expect.poll(() => cellValue(a, 'B2')).toEqual({ v: 'theirs' });
  expect(await a.evaluate(() => window.odx.sheet.editorCell())).toMatchObject({ row: 1, col: 1 });

  // A commits afterwards: the later edit wins, on both.
  await a.keyboard.press('Enter');
  for (const page of [a, b]) await expect.poll(() => cellValue(page, 'B2')).toEqual({ v: 'mine' });
  await expect.poll(async () => (await h.storedWorkbook('book')).sheets[0].cells['1']?.['1'], { timeout: 30_000 }).toEqual({ v: 'mine' });
  expect(await rawCell(b, 'B2')).toMatchObject({ v: 'mine' });
});
