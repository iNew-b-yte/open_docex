// Connection loss and engine restarts with a spreadsheet open (the sheet counterpart of
// `e2e/tests/resilience.spec.mjs`; LLD Part 3 §17 items 3 and 4, with the sheet sync client of
// §8 and the harness's worker mode). Not in the §12.6 list, but it checks that the harness serves
// a sheet document in both modes and that Univer survives a reload of its document.
import { cellValue, expect, openSheet, settled, test, typeInCell, workbookOf } from '../../harness/sheet-fixtures.mjs';

const newPage = async (browser) => (await browser.newContext()).newPage();

const BOOK = workbookOf([{ name: 'Sheet1', cells: { A1: { v: 'start' } } }]);

/** The row `row` (0-based) of the stored `Sheet1`. */
const storedRow = async (h, row) => (await h.storedWorkbook('book')).sheets[0].cells[String(row)];

test('sheet: reconnect after a dropped socket loses and duplicates nothing', async ({ browser, startServer }) => {
  const h = await startServer();
  await h.addSheetDoc('book', BOOK);
  const a = await newPage(browser);
  const b = await newPage(browser);
  await openSheet(a, h, { user: 'alice' });
  await openSheet(b, h, { user: 'bob' });

  await typeInCell(a, 'B2', 'one');
  h.dropSockets('alice');
  await typeInCell(a, 'B3', 'two');
  await typeInCell(a, 'B4', 'three');

  for (const page of [a, b]) {
    await expect.poll(() => cellValue(page, 'B2')).toEqual({ v: 'one' });
    await expect.poll(() => cellValue(page, 'B3')).toEqual({ v: 'two' });
    await expect.poll(() => cellValue(page, 'B4')).toEqual({ v: 'three' });
  }
  expect(h.connectionCount('alice')).toBeGreaterThan(1);
  await settled(a);
  await expect.poll(async () => (await storedRow(h, 3))?.['1'], { timeout: 30_000 }).toEqual({ v: 'three' });
  expect(await storedRow(h, 1)).toEqual({ 1: { v: 'one' } });
  expect(await storedRow(h, 2)).toEqual({ 1: { v: 'two' } });
});

test('sheet, worker mode: the Core restarts, clients reconnect, resume and keep an edit made meanwhile', async ({ browser, startServer }) => {
  const h = await startServer({ mode: 'worker' });
  await h.addSheetDoc('book', BOOK);
  const a = await newPage(browser);
  const b = await newPage(browser);
  await openSheet(a, h, { user: 'alice' });
  await openSheet(b, h, { user: 'bob' });

  await typeInCell(a, 'B2', 'before');
  await expect.poll(() => cellValue(b, 'B2')).toEqual({ v: 'before' });

  // A types while the Core is being killed and restarted; the edit is not lost.
  const restarted = h.restartCore();
  await typeInCell(a, 'B3', 'meanwhile');
  await restarted;
  for (const page of [a, b]) {
    await expect.poll(() => page.evaluate(() => window.odx.log.statuses.at(-1)), { timeout: 60_000 }).toMatchObject({ connection: 'open', load: 'ready' });
  }

  // Afterwards both browsers work, and the document has everything, once.
  await typeInCell(a, 'B4', 'after');
  for (const page of [a, b]) {
    await expect.poll(() => cellValue(page, 'B2'), { timeout: 30_000 }).toEqual({ v: 'before' });
    await expect.poll(() => cellValue(page, 'B3'), { timeout: 30_000 }).toEqual({ v: 'meanwhile' });
    await expect.poll(() => cellValue(page, 'B4'), { timeout: 30_000 }).toEqual({ v: 'after' });
  }
  await expect.poll(async () => (await storedRow(h, 3))?.['1'], { timeout: 30_000 }).toEqual({ v: 'after' });
  expect(await storedRow(h, 1)).toEqual({ 1: { v: 'before' } });
  expect(await storedRow(h, 2)).toEqual({ 1: { v: 'meanwhile' } });
});
