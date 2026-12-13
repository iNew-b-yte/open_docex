// Helpers of the sheet specs (V2-06; LLD Part 3 §12.6 "Tests (V2)", §17 item 11). They build on
// `fixtures.mjs` (`test`, `startServer`) and add what a spreadsheet page needs: a workbook
// builder, `openSheet` (mounts `kind: 'sheet'` on the page that loads `sheet.css`), readers over
// Univer's facade (`window.odx.sheet`, see `page-entry.mjs`), mouse and keyboard helpers for the
// grid, and a gate that holds back one browser's `submit` frames, so that the order in which two
// concurrent edits reach the server is the test's choice and not a race.
import { expect } from './fixtures.mjs';

export { expect, test } from './fixtures.mjs';

// --- the workbook ---------------------------------------------------------------------------------

/** `'B3'` → `{ r: 2, c: 1 }`. */
export function cellAt(a1) {
  const m = /^([A-Z]+)(\d+)$/.exec(a1);
  if (m === null) throw new Error(`not an A1 cell: ${a1}`);
  let c = 0;
  for (const ch of m[1]) c = c * 26 + (ch.charCodeAt(0) - 64);
  return { r: Number(m[2]) - 1, c: c - 1 };
}

/**
 * A workbook model (LLD Part 1 §9.1), the JSON the fake codec reads. `sheets` is a list of
 * `{ name, rows?, cols?, cells?, merges?, frozen?, colWidths?, rowHeights? }`; `cells` maps an A1
 * address to `{ v?, f?, s? }`. Sheet ids are `sh1`, `sh2`, … and the order keys `a`, `b`, …
 * (valid fractional keys, §9.6). The default size is 50 rows by 12 columns.
 */
export function workbookOf(sheets, styles = {}) {
  return {
    sheets: sheets.map((s, i) => {
      const cells = {};
      for (const [a1, cell] of Object.entries(s.cells ?? {})) {
        const { r, c } = cellAt(a1);
        (cells[String(r)] ??= {})[String(c)] = cell;
      }
      return {
        id: `sh${String(i + 1)}`,
        name: s.name,
        order: String.fromCharCode(97 + i),
        rowCount: s.rows ?? 50,
        colCount: s.cols ?? 12,
        cells,
        merges: s.merges ?? [],
        colWidths: s.colWidths ?? {},
        rowHeights: s.rowHeights ?? {},
        frozen: s.frozen ?? { rows: 0, cols: 0 },
      };
    }),
    styles,
  };
}

// --- the page ---------------------------------------------------------------------------------------

/**
 * Opens the sheet page and mounts the spreadsheet editor on `documentId` for `user`. Resolves
 * when the document is shown: the load is `ready` and Univer has drawn its grid. `access` is
 * `'edit'` or `'view'`; `sheetItems` is `ui.toolbar.sheet.items`.
 */
export async function openSheet(page, harness, { documentId = 'book', user, access = 'edit', sheetItems, waitReady = true }) {
  await page.goto(harness.sheetUrl);
  await page.evaluate((args) => window.odx.start(args), { documentId, token: `${access}:${user}`, kind: 'sheet', sheetItems });
  if (waitReady) {
    await expect.poll(() => page.evaluate(() => window.odx.log.statuses.at(-1)?.load)).toBe('ready');
    await expect.poll(async () => (await gridBox(page))?.height ?? 0).toBeGreaterThan(100);
    await expect.poll(() => page.evaluate(() => window.odx.sheet.sheetNames().length)).toBeGreaterThan(0);
  }
}

/**
 * Collects what the page reports as errors: uncaught exceptions and `console.error` calls. Call
 * it before `openSheet`; the list grows.
 */
export function watchErrors(page) {
  const errors = [];
  page.on('pageerror', (e) => errors.push(`pageerror: ${String(e)}`));
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(`console.error: ${m.text().slice(0, 300)}`);
  });
  return errors;
}

/** Waits until the page's edits are all confirmed by the server (`pendingCount` 0). */
export async function settled(page) {
  await expect.poll(() => page.evaluate(() => window.odx.log.sync?.pendingCount ?? null)).toBe(0);
}

// --- reading Univer -----------------------------------------------------------------------------------

/** The cell as Univer stores it (`{ v, f, s, t }`), or null when empty. `a1` is `'B3'`. */
export async function rawCell(page, a1, sheetName) {
  const { r, c } = cellAt(a1);
  return page.evaluate(([row, col, name]) => window.odx.sheet.raw(row, col, name), [r, c, sheetName]);
}

/** The cell as Univer draws it (after the display interceptors). */
export async function shownCell(page, a1, sheetName) {
  const { r, c } = cellAt(a1);
  return page.evaluate(([row, col, name]) => window.odx.sheet.shown(row, col, name), [r, c, sheetName]);
}

/** What a convergence check compares: `v` and `f` of the stored cell, or `null` for an empty cell. */
export async function cellValue(page, a1, sheetName) {
  const raw = await rawCell(page, a1, sheetName);
  if (raw === null) return null;
  const out = {};
  if (raw.v !== undefined && raw.v !== null) out.v = raw.v;
  if (raw.f !== undefined && raw.f !== null) out.f = raw.f;
  return Object.keys(out).length === 0 ? null : out;
}

/**
 * The layout of the active sheet as Univer has it: its merges as `[r0, c0, r1, c1]`, the width
 * (px) of column index `col`, the height (px) of row index `row`, and the frozen rows and columns.
 */
export async function layoutOf(page, { col, row }) {
  return page.evaluate(
    ([c, r]) => {
      const ws = window.odx.sheet.worksheet();
      const freeze = ws.getFreeze();
      return {
        merges: ws.getMergeData().map((m) => [m.startRow, m.startColumn, m.endRow, m.endColumn]),
        colWidth: ws.getColumnWidth(c),
        rowHeight: ws.getRowHeight(r),
        frozenRows: freeze.ySplit,
        frozenCols: freeze.xSplit,
      };
    },
    [col, row],
  );
}

/**
 * The Univer commands a page was asked to run and the ones that ran, since `clearCommands`
 * (`{ attempted: string[], executed: string[] }`). A command that a blocking layer cancelled is in
 * `attempted` and not in `executed`: that tells "the key or call reached Univer and was refused"
 * from "nothing happened at all".
 */
export async function commandsSince(page) {
  return page.evaluate(() => window.odx.sheet.commands());
}

/** Empties the command log of the page. */
export async function clearCommands(page) {
  await page.evaluate(() => window.odx.sheet.clearCommands());
}

/** The A1 address of the active cell. */
export async function activeCell(page) {
  return page.evaluate(() => window.odx.sheet.api().getActiveWorkbook().getActiveSheet().getSelection()?.getActiveRange()?.getA1Notation() ?? null);
}

// --- the grid, by mouse and keyboard ------------------------------------------------------------------

// Univer's grid at 100% zoom with default sizes and no scroll: a row header 46 px wide, a column
// header 20 px high, columns 88 px wide and rows 24 px high (measured in Chromium and Firefox,
// Univer 1.5.2). `clickCell` checks that the click selected the cell it aimed at.
const ROW_HEADER_W = 46;
const COL_HEADER_H = 20;
const COL_W = 88;
const ROW_H = 24;

/** The grid's canvas box (the largest Univer canvas: the others are the formula bar's and the cell editor's). */
export async function gridBox(page) {
  return page.evaluate(() => {
    let best = null;
    for (const c of document.querySelectorAll('canvas[data-u-comp="render-canvas"]')) {
      const r = c.getBoundingClientRect();
      if (best === null || r.width * r.height > best.width * best.height) best = { x: r.x, y: r.y, width: r.width, height: r.height };
    }
    return best;
  });
}

/** The page coordinates of the centre of a cell. Only for cells in view (rows 1–19, columns A–L). */
export async function pointOf(page, a1) {
  const box = await gridBox(page);
  const { r, c } = cellAt(a1);
  return { x: box.x + ROW_HEADER_W + COL_W * c + COL_W / 2, y: box.y + COL_HEADER_H + ROW_H * r + ROW_H / 2 };
}

/** Clicks a cell and checks that it became the active one. */
export async function clickCell(page, a1) {
  const p = await pointOf(page, a1);
  await page.mouse.click(p.x, p.y);
  await expect.poll(() => activeCell(page)).toBe(a1);
}

/**
 * Types `text` into a cell as a user does: click it, type (the first key opens the cell editor),
 * and press Enter to commit. The typing is paced, because the editor opens on the first key.
 */
export async function typeInCell(page, a1, text) {
  await clickCell(page, a1);
  await page.keyboard.type(text, { delay: 25 });
  await page.keyboard.press('Enter');
}

/** The cell context menu or header menu that is open. */
const rowMenuOf = (page) => page.locator('section.univer-popup', { hasText: 'Delete Selected Row' });

/** Right-clicks the header of row number `row` (1-based) and returns the menu that opens. */
export async function openRowMenu(page, row) {
  const box = await gridBox(page);
  await page.mouse.click(box.x + ROW_HEADER_W / 2, box.y + COL_HEADER_H + ROW_H * (row - 1) + ROW_H / 2, { button: 'right' });
  const menu = rowMenuOf(page);
  await expect(menu).toBeVisible();
  return menu;
}

/** Inserts one row above row number `row` (1-based), through the row header menu. */
export async function insertRowAbove(page, row) {
  const menu = await openRowMenu(page, row);
  // The item is a button with a label, a number input and a unit; the click goes on the label side.
  await menu.locator('button', { hasText: 'rows above' }).click({ position: { x: 25, y: 14 } });
  await expect(menu).toBeHidden();
}

/** Deletes row number `row` (1-based), through the row header menu. */
export async function deleteRow(page, row) {
  const menu = await openRowMenu(page, row);
  await menu.getByText('Delete Selected Row').click();
  await expect(menu).toBeHidden();
}

/** The labels of the buttons in the open row header menu. */
export async function menuLabels(menu) {
  return menu.locator('button').evaluateAll((buttons) => buttons.map((b) => (b.textContent ?? '').trim()).filter(Boolean));
}

// --- frames -------------------------------------------------------------------------------------------

/**
 * Collects the `submit` frames a page sends (`page.on('websocket')`, the frame spy of §17 item 2).
 * Call it before `openSheet`. Returns the list, which grows. A frame a gate holds back counts as
 * sent: the page sent it.
 */
export function spySubmits(page) {
  const submits = [];
  page.on('websocket', (ws) =>
    ws.on('framesent', (f) => {
      if (typeof f.payload === 'string' && f.payload.includes('"submit"')) submits.push(JSON.parse(f.payload));
    }),
  );
  return submits;
}

/**
 * Lets a test hold back the `submit` frames of one page. While the gate is closed, a submit frame
 * is kept (the page still shows its own edit, as an offline page would) and goes to the server,
 * in order, when the gate opens. Everything else (hello, ping, resume) passes at once. Call it
 * before `openSheet`.
 *
 * With two pages, this decides which edit the server receives first, which makes "the later edit
 * wins" a fact of the test and not a race.
 */
export async function gateSubmits(page) {
  const held = [];
  let closed = false;
  let toServer = null;
  await page.routeWebSocket(/open-docex/, (ws) => {
    const server = ws.connectToServer();
    toServer = server;
    ws.onMessage((message) => {
      if (closed && typeof message === 'string' && message.includes('"submit"')) held.push(message);
      else server.send(message);
    });
    ws.onClose((code, reason) => server.close({ code, reason }));
    server.onMessage((message) => ws.send(message));
    server.onClose((code, reason) => ws.close({ code, reason }));
  });
  return {
    /** Starts holding submit frames back. */
    close() {
      closed = true;
    },
    /** How many frames are held. */
    get held() {
      return held.length;
    },
    /** Sends the held frames and lets new ones pass. */
    open() {
      closed = false;
      for (const m of held.splice(0)) toServer?.send(m);
    },
  };
}
