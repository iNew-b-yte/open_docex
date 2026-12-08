// Shared helpers for the S1 probes. Results go to ../results/*.json; fixtures to ../results/fixtures/*.json.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export const RESULTS = join(import.meta.dirname, '..', 'results');
export const FIXTURES = join(RESULTS, 'fixtures');
mkdirSync(FIXTURES, { recursive: true });

/** Writes results/<name>.json (pretty, stable). */
export function writeResult(name, data) {
  writeFileSync(join(RESULTS, `${name}.json`), `${JSON.stringify(data, null, 2)}\n`);
}

/** Writes results/fixtures/<name>.json: a recorded CommandExecuted sequence for V2-05's fake facade. */
export function writeFixture(name, data) {
  writeFileSync(join(FIXTURES, `${name}.json`), `${JSON.stringify(data, null, 2)}\n`);
}

/**
 * Opens the harness page and boots Univer.
 * @param {import('@playwright/test').Page} page
 * @param {object} [opts] boot options (variant, menu, workbook, notExecuteFormula, ...)
 * @param {{ csp?: string }} [nav]
 */
export async function openUniver(page, opts = {}, nav = {}) {
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => {
    if (m.type() === 'error' || m.type() === 'warning') errors.push(`${m.type()}: ${m.text()}`);
  });
  await page.goto(nav.csp ? `/index.html?csp=${nav.csp}` : '/index.html');
  await page.waitForFunction(() => window.S1?.ready === true);
  await page.evaluate((o) => window.S1.boot(o), opts);
  await page.waitForSelector('canvas[data-u-comp="render-canvas"]');
  await page.waitForTimeout(800);
  return { errors };
}

/** Pixel centre of cell (r, c) in the default layout of the fixture workbook (80 px columns, 24 px rows). */
export function cellXY(r, c) {
  return { x: 46 + c * 80 + 40, y: 124 + r * 24 + 12 };
}

export async function clickCell(page, r, c, opts = {}) {
  const { x, y } = cellXY(r, c);
  await page.mouse.click(x, y, opts);
}

/** Runs fn while recording the facade's Before/After events; returns { events, result }. */
export async function record(page, action) {
  await page.evaluate(() => window.S1.startRecorder());
  let result;
  try {
    result = await action();
    // Let async commands and microtasks settle.
    await page.waitForTimeout(400);
  } finally {
    // events are read below
  }
  const events = await page.evaluate(() => window.S1.stopRecorder());
  return { events, result };
}

/** Compact one-line-per-event text for debugging. */
export function fmt(events) {
  return events
    .map((e) => `${e.seq} ${e.phase.padEnd(6)} d${e.depth} ${e.id} ${e.type} ${JSON.stringify(e.options ?? {})}`)
    .join('\n');
}

/** Events without the noise that every action emits (selection operations, doc-editor internals). */
export function sheetMutationsOf(events) {
  return events.filter((e) => e.type === 'MUTATION' && e.id.startsWith('sheet.mutation.'));
}
