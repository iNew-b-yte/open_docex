// LLD P3 §0 L10 / §1: Univer's React peer range. The bundle is built with the React copy found in node_modules (19.x) or,
// with S1_REACT_DIR set, in that directory (see build.mjs). The result is stored per React version.
import { expect, test } from '@playwright/test';
import { clickCell, openUniver, probeResults } from './helpers.mjs';

const result = probeResults('10-react', { univer: '1.5.2' });

test('React version in the bundle: boot, type, commit, dispose unmounts the whole tree', async ({ page }) => {
  const { errors } = await openUniver(page, { variant: 'formula-ui' });
  const reactVersion = await page.evaluate(() => window.S1.reactVersion);
  await clickCell(page, 12, 1);
  await page.keyboard.type('react', { delay: 25 });
  await page.keyboard.press('Enter');
  await page.waitForTimeout(400);
  const typed = await page.evaluate(() => window.S1.state.api.getActiveWorkbook().getWorkbook().getSheetBySheetId('sh1').getCellRaw(12, 1)?.v ?? null);
  const dispose = await page.evaluate(() => window.S1.teardown());
  await page.waitForTimeout(300);
  const left = await page.evaluate(() => ({
    workbenches: document.querySelectorAll('[data-u-comp="workbench-layout"]').length,
    canvases: document.querySelectorAll('canvas').length,
    bodyChildren: [...document.body.children].map((e) => e.tagName + '#' + e.id),
  }));
  result.checks[`react_${reactVersion}`] = { reactVersion, typed, dispose, left, consoleErrors: errors.filter((e) => !/DevTools/.test(e)) };
  expect(typed).toBe('react');
  expect(dispose.elementsAfter).toBe(0);
  expect(left.workbenches).toBe(0);
});
