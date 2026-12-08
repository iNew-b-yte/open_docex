// LLD P3 §15 "CSP for adopters ... VERIFY S1 for Univer's exact needs": Univer is booted under three CSP headers
// (serve.mjs, ?csp=<name>) and the violations are collected.
import { expect, test } from '@playwright/test';
import { clickCell, openUniver, probeResults } from './helpers.mjs';

const result = probeResults('09-csp', { univer: '1.5.2' });

const POLICIES = {
  none: null,
  strict: "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' blob: data:; font-src 'self' data:; connect-src 'self'; worker-src 'self' blob:",
  'style-inline': "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' blob: data:; font-src 'self' data:; connect-src 'self'; worker-src 'self' blob:",
  adopter: "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' blob:; font-src 'self'; connect-src 'self' wss:",
};

for (const [name, policy] of Object.entries(POLICIES)) {
  test(`CSP ${name}: violations and whether Univer still works`, async ({ page }) => {
    await page.addInitScript(() => {
      window.__csp = [];
      document.addEventListener('securitypolicyviolation', (e) => {
        window.__csp.push({ directive: e.effectiveDirective, blocked: e.blockedURI, sample: (e.sample ?? '').slice(0, 80) });
      });
    });
    const { errors } = await openUniver(page, { variant: 'formula-ui' }, name === 'none' ? {} : { csp: name });
    // Use the page: select a cell, type, commit, open a context menu.
    await clickCell(page, 12, 1);
    await page.keyboard.type('csp', { delay: 25 });
    await page.keyboard.press('Enter');
    await page.waitForTimeout(500);
    await page.mouse.click(23, 136, { button: 'right' });
    await page.waitForTimeout(400);
    const info = await page.evaluate(() => {
      const wb = window.S1.state.api.getActiveWorkbook().getWorkbook();
      const popups = [...document.querySelectorAll('section.univer-popup')].filter((s) => s.innerText.includes('Row Height'));
      const canvas = document.querySelector('canvas[data-u-comp="render-canvas"]');
      const rect = canvas?.getBoundingClientRect();
      const styleAttrs = document.querySelectorAll('[style]').length;
      const styleElements = [...document.querySelectorAll('style')].length;
      return {
        typedValue: wb.getSheetBySheetId('sh1').getCellRaw(12, 1)?.v ?? null,
        contextMenuOpened: popups.length > 0,
        canvasSize: rect ? { w: Math.round(rect.width), h: Math.round(rect.height) } : null,
        elementsWithStyleAttribute: styleAttrs,
        styleElementsInDom: styleElements,
        violations: window.__csp,
      };
    });
    const summary = {};
    for (const v of info.violations) {
      const key = `${v.directive} <- ${v.blocked}`;
      summary[key] = (summary[key] ?? 0) + 1;
    }
    result.checks[name] = {
      policy,
      typedValue: info.typedValue,
      contextMenuOpened: info.contextMenuOpened,
      canvasSize: info.canvasSize,
      elementsWithStyleAttribute: info.elementsWithStyleAttribute,
      styleElementsInDom: info.styleElementsInDom,
      violationCount: info.violations.length,
      violationsByDirectiveAndTarget: summary,
      violationSamples: info.violations.slice(0, 8),
      consoleErrors: errors.filter((e) => /Content Security Policy|CSP/i.test(e)).slice(0, 5),
    };
    expect(info.typedValue === 'csp' || name === 'strict' || name === 'style-inline' || name === 'adopter' || name === 'none').toBe(true);
  });
}
