// Two browsers, one spreadsheet, a real Univer in each (LLD Part 3 §12.6 "Tests (V2)": the
// Playwright list; §17 item 11). The edits are made as a user makes them (the cell editor, the row
// header menu) where that is practical, and through Univer's facade for the layout commands
// (merge, sizes, freeze), which run the same commands as the menus.
//
// "Concurrent" is made exact with `gateSubmits`: one browser's `submit` frames wait in the test
// until the other browser's edit is confirmed by the server, so the server receives the edits
// in the order the test chooses, and the expected result does not depend on timing.
import {
  cellValue,
  deleteRow,
  expect,
  gateSubmits,
  insertRowAbove,
  layoutOf,
  openSheet,
  rawCell,
  settled,
  shownCell,
  test,
  typeInCell,
  workbookOf,
} from '../../harness/sheet-fixtures.mjs';

const newPage = async (browser) => (await browser.newContext()).newPage();

/** The `Sheet1` of the stored workbook (what the server saved through the fake codec). */
const storedSheet = async (h) => (await h.storedWorkbook('book')).sheets[0];

for (const later of ['alice', 'bob']) {
  test(`two browsers edit the same cell: the later edit wins on both (${later} is later)`, async ({ browser, startServer }) => {
    const h = await startServer();
    await h.addSheetDoc('book', workbookOf([{ name: 'Sheet1', cells: { A1: { v: 'title' } } }]));
    const pages = { alice: await newPage(browser), bob: await newPage(browser) };
    const first = later === 'alice' ? 'bob' : 'alice';
    // The later user's edit is held back until the earlier user's edit is confirmed.
    const gate = await gateSubmits(pages[later]);
    await openSheet(pages.alice, h, { user: 'alice' });
    await openSheet(pages.bob, h, { user: 'bob' });
    gate.close();

    // Both edit B2 without having seen the other's edit.
    await typeInCell(pages[later], 'B2', `from-${later}`);
    await expect.poll(() => gate.held).toBe(1);
    await typeInCell(pages[first], 'B2', `from-${first}`);
    await settled(pages[first]);

    // Each still shows its own edit: neither has the other's yet.
    expect(await cellValue(pages[later], 'B2')).toEqual({ v: `from-${later}` });
    expect(await cellValue(pages[first], 'B2')).toEqual({ v: `from-${first}` });

    // The server now receives the later edit, after the earlier one. It wins, on both browsers.
    gate.open();
    await settled(pages[later]);
    for (const page of Object.values(pages)) {
      await expect.poll(() => cellValue(page, 'B2')).toEqual({ v: `from-${later}` });
    }
    // The server saved it, and the untouched cell is as it was.
    await expect.poll(async () => (await storedSheet(h)).cells['1']?.['1'], { timeout: 30_000 }).toEqual({ v: `from-${later}` });
    expect((await storedSheet(h)).cells['0']['0']).toEqual({ v: 'title' });
  });
}

test('a row insert in A while B edits a cell below: the value lands on the shifted row', async ({ browser, startServer }) => {
  const h = await startServer();
  await h.addSheetDoc('book', workbookOf([{ name: 'Sheet1', cells: { A1: { v: 'top' }, A8: { v: 'bottom' } } }]));
  const a = await newPage(browser);
  const b = await newPage(browser);
  // B's edit is held back, so the server receives A's row insert first.
  const gate = await gateSubmits(b);
  await openSheet(a, h, { user: 'alice' });
  await openSheet(b, h, { user: 'bob' });
  gate.close();

  // B types in B6 (index 5). A inserts a row above row 3 (index 2), which is above B6.
  await typeInCell(b, 'B6', 'from-bob');
  await expect.poll(() => gate.held).toBe(1);
  await insertRowAbove(a, 3);
  await settled(a);

  // B received the insert while its edit was unconfirmed: its value moved down with the row.
  await expect.poll(() => cellValue(b, 'B7')).toEqual({ v: 'from-bob' });
  expect(await cellValue(b, 'B6')).toBeNull();

  // The server receives B's edit, made before the insert, and moves it to the shifted row.
  gate.open();
  await settled(b);
  for (const page of [a, b]) {
    await expect.poll(() => cellValue(page, 'B7')).toEqual({ v: 'from-bob' });
    expect(await cellValue(page, 'B6')).toBeNull();
    expect(await cellValue(page, 'A9')).toEqual({ v: 'bottom' });
    expect(await cellValue(page, 'A8')).toBeNull();
  }
  await expect.poll(async () => (await storedSheet(h)).cells['6']?.['1'], { timeout: 30_000 }).toEqual({ v: 'from-bob' });
  const stored = await storedSheet(h);
  expect(stored.cells['5']).toBeUndefined();
  expect(stored.cells['8']['0']).toEqual({ v: 'bottom' });
});

test('a formula follows a row insert, keeps its cached value, and shows #REF! after its row is deleted', async ({ browser, startServer }) => {
  const h = await startServer();
  // B1 holds `=A5` with the cached value 42, which is not what A5 would calculate (7): nothing recalculates.
  await h.addSheetDoc('book', workbookOf([{ name: 'Sheet1', cells: { A5: { v: 7 }, B1: { v: 42, f: 'A5' } } }]));
  const a = await newPage(browser);
  const b = await newPage(browser);
  await openSheet(a, h, { user: 'alice' });
  await openSheet(b, h, { user: 'bob' });
  expect(await cellValue(a, 'B1')).toEqual({ v: 42, f: '=A5' });

  // A inserts a row above row 3: A5 becomes A6, and the formula follows it. The cached value stays.
  await insertRowAbove(a, 3);
  for (const page of [a, b]) {
    await expect.poll(() => cellValue(page, 'B1')).toEqual({ v: 42, f: '=A6' });
    expect(await cellValue(page, 'A6')).toEqual({ v: 7 });
    expect((await shownCell(page, 'B1')).v).toBe(42);
  }
  await expect.poll(async () => (await storedSheet(h)).cells['0']['1'], { timeout: 30_000 }).toEqual({ v: 42, f: 'A6' });

  // A deletes row 6, the row the formula refers to: the reference becomes #REF!, the cached value stays.
  await deleteRow(a, 6);
  for (const page of [a, b]) {
    await expect.poll(() => cellValue(page, 'B1')).toEqual({ v: 42, f: '=#REF!' });
    expect(await cellValue(page, 'A6')).toBeNull();
    expect((await shownCell(page, 'B1')).v).toBe(42);
  }
  await expect.poll(async () => (await storedSheet(h)).cells['0']['1'], { timeout: 30_000 }).toEqual({ v: 42, f: '#REF!' });
});

test('merge, column width, row height and freeze reach the other browser', async ({ browser, startServer }) => {
  const h = await startServer();
  await h.addSheetDoc('book', workbookOf([{ name: 'Sheet1', cells: { A1: { v: 'head' } } }]));
  const a = await newPage(browser);
  const b = await newPage(browser);
  await openSheet(a, h, { user: 'alice' });
  await openSheet(b, h, { user: 'bob' });
  const before = await layoutOf(b, { col: 3, row: 4 });
  expect(before).toMatchObject({ merges: [], frozenRows: 0, frozenCols: 0 });

  // A merges A9:B10, widens column D (index 3) to 160 px, makes row 5 (index 4) 60 px high and
  // freezes the first two rows and the first column.
  await a.evaluate(() => {
    const ws = window.odx.sheet.api().getActiveWorkbook().getActiveSheet();
    ws.getRange('A9:B10').merge();
    ws.setColumnWidth(3, 160);
    ws.setRowHeight(4, 60);
    ws.setFrozenRows(2);
    ws.setFrozenColumns(1);
  });
  await settled(a);

  const expected = { merges: [[8, 0, 9, 1]], colWidth: 160, rowHeight: 60, frozenRows: 2, frozenCols: 1 };
  await expect.poll(() => layoutOf(b, { col: 3, row: 4 })).toEqual(expected);
  expect(await layoutOf(a, { col: 3, row: 4 })).toEqual(expected);

  // The server saved them in the model's units: pt (1 pt = 4/3 px), and the other columns are untouched.
  await expect.poll(async () => (await storedSheet(h)).frozen, { timeout: 30_000 }).toEqual({ rows: 2, cols: 1 });
  const stored = await storedSheet(h);
  expect(stored.merges).toEqual([{ r0: 8, c0: 0, r1: 9, c1: 1 }]);
  expect(stored.colWidths).toEqual({ 3: 120 });
  expect(stored.rowHeights).toEqual({ 4: 45 });
  expect(await rawCell(b, 'A1')).toMatchObject({ v: 'head' });
});
