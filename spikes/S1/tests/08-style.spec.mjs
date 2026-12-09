// LLD P3 §12.2: does every field of P1 §9.1 `Style` map to Univer's IStyleData as the table says (round trip
// through real Univer), and which Univer properties have no Style field.
import { expect, test } from '@playwright/test';
import { clickCell, openUniver, probeResults } from './helpers.mjs';

const result = probeResults('08-style', { univer: '1.5.2' });

const STYLES = {
  fontFamily: { font: { family: 'Times New Roman' } },
  fontSize: { font: { size: 18 } },
  bold: { font: { bold: true } },
  italic: { font: { italic: true } },
  underline: { font: { underline: true } },
  strike: { font: { strike: true } },
  fontColor: { font: { color: '#ff0000' } },
  fill: { fill: { color: '#00ff00' } },
  borderThin: { border: { top: { style: 'thin', color: '#000000' }, right: { style: 'thin', color: '#111111' }, bottom: { style: 'thin', color: '#222222' }, left: { style: 'thin', color: '#333333' } } },
  borderMedium: { border: { top: { style: 'medium', color: '#000000' } } },
  borderThick: { border: { bottom: { style: 'thick', color: '#000000' } } },
  borderDashed: { border: { left: { style: 'dashed', color: '#000000' } } },
  borderDotted: { border: { right: { style: 'dotted', color: '#000000' } } },
  borderDouble: { border: { top: { style: 'double', color: '#000000' } } },
  alignLeft: { align: { h: 'left' } },
  alignCenter: { align: { h: 'center' } },
  alignRight: { align: { h: 'right' } },
  alignJustify: { align: { h: 'justify' } },
  valignTop: { align: { v: 'top' } },
  valignMiddle: { align: { v: 'middle' } },
  valignBottom: { align: { v: 'bottom' } },
  wrapTrue: { align: { wrap: true } },
  wrapFalse: { align: { wrap: false } },
  numFmt: { numFmt: '#,##0.00' },
  numFmtDate: { numFmt: 'yyyy-mm-dd' },
  everything: {
    font: { family: 'Georgia', size: 12, bold: true, italic: true, underline: true, strike: true, color: '#123456' },
    fill: { color: '#abcdef' },
    border: { top: { style: 'thin', color: '#000000' }, bottom: { style: 'double', color: '#ff00ff' } },
    align: { h: 'center', v: 'middle', wrap: true },
    numFmt: '0.00%',
  },
};

test('every P1 §9.1 Style field survives Style -> IStyleData -> set-range-values -> read back -> Style', async ({ page }) => {
  await openUniver(page, { variant: 'lld' });
  const out = await page.evaluate((styles) => {
    const S = window.S1;
    const { styleToUniver, univerToStyleDetailed } = S.mapping;
    const api = S.state.api;
    const wb = api.getActiveWorkbook().getWorkbook();
    const ws = wb.getSheetBySheetId('sh1');
    const rows = {};
    let r = 8;
    for (const [name, style] of Object.entries(styles)) {
      const u = styleToUniver(style);
      api.syncExecuteCommand(
        'sheet.mutation.set-range-values',
        { unitId: 'wb-s1', subUnitId: 'sh1', isOverrideStyle: true, cellValue: { [r % 30]: { [Math.floor(r / 30)]: { v: 1234.5, s: u, f: null, p: null, si: null } } } },
        { fromCollab: true },
      );
      const raw = ws.getCellRaw(r % 30, Math.floor(r / 30));
      const back = JSON.parse(JSON.stringify(wb.getStyles().getStyleByCell(raw) ?? null));
      const mapped = univerToStyleDetailed(back ?? {});
      rows[name] = {
        original: style,
        univerStyleSent: u,
        univerStyleStored: back,
        mappedBack: mapped.style,
        dropped: mapped.dropped,
        equal: JSON.stringify(sortKeys(mapped.style)) === JSON.stringify(sortKeys(style)),
        display: api.getActiveWorkbook().getSheetBySheetId('sh1').getRange(r % 30, Math.floor(r / 30)).getDisplayValue(),
      };
      r += 1;
    }
    function sortKeys(v) {
      if (Array.isArray(v)) return v.map(sortKeys);
      if (v && typeof v === 'object') return Object.fromEntries(Object.keys(v).sort().map((k) => [k, sortKeys(v[k])]));
      return v;
    }
    return rows;
  }, STYLES);
  result.checks.roundTrip = out;
  // wrap:false is stored as OVERFLOW (1) and read back as wrap=false, so it must round trip; the others too.
  const notEqual = Object.entries(out).filter(([, v]) => !v.equal).map(([k, v]) => ({ k, original: v.original, mappedBack: v.mappedBack, stored: v.univerStyleStored }));
  result.checks.roundTripMismatches = notEqual;
  expect(notEqual).toEqual([]);
});

test('Univer-only style properties, border styles and colour forms that Style has no counterpart for', async ({ page }) => {
  await openUniver(page, { variant: 'lld' });
  const out = await page.evaluate(() => {
    const S = window.S1;
    const { univerToStyleDetailed, normaliseColour } = S.mapping;
    const cases = {
      univerOnlyProps: { ff: 'Arial', eastAsiaFontFamily: 'SimSun', tr: { a: 45 }, td: 1, pd: { t: 2, r: 2, b: 2, l: 2 }, ol: { s: 1 }, bbl: { s: 1 }, va: 1, stf: 1 },
      underlineDetails: { ul: { s: 1, t: 2, cl: { rgb: '#ff0000' } } },
      diagonalBorders: { bd: { t: { s: 1, cl: { rgb: '#000000' } }, tl_br: { s: 1, cl: { rgb: '#000000' } } } },
      borderStylesWithNoCounterpart: { bd: { t: { s: 2, cl: { rgb: '#000000' } }, r: { s: 5, cl: { rgb: '#000000' } }, b: { s: 9, cl: { rgb: '#000000' } }, l: { s: 12, cl: { rgb: '#000000' } } } },
      themeColours: { cl: { th: 3 }, bg: { th: 5 } },
      clipWrap: { tb: 2 },
      textColourDefaultOfTheEditor: { cl: { rgb: '#1B1C1F' } },
    };
    const mapped = Object.fromEntries(Object.entries(cases).map(([k, v]) => [k, { univer: v, ...univerToStyleDetailed(v) }]));
    const colours = Object.fromEntries(['#FF0000', '#f00', 'rgb(255, 0, 0)', 'rgba(255,0,0,0.5)', 'red', 'hsl(0,100%,50%)'].map((c) => [c, normaliseColour({ rgb: c }) ?? null]));
    const themeGray900 = (() => {
      try {
        const themeService = S.state.injector.get(S.ThemeService);
        return themeService.getColorFromTheme('gray.900');
      } catch (e) {
        return `error: ${String(e).slice(0, 100)}`;
      }
    })();
    return { mapped, colours, themeGray900 };
  });
  result.checks.univerOnly = out;
  expect(out.mapped.univerOnlyProps.dropped.length).toBeGreaterThan(0);
});

test('a cell typed in the editor carries the theme text colour as a style; the plain-text style must be dropped', async ({ page }) => {
  await openUniver(page, { variant: 'formula-ui' });
  await clickCell(page, 12, 1);
  await page.keyboard.type('plain', { delay: 25 });
  await page.keyboard.press('Enter');
  await page.waitForTimeout(500);
  const out = await page.evaluate(() => {
    const S = window.S1;
    const wb = S.state.api.getActiveWorkbook().getWorkbook();
    const raw = wb.getSheetBySheetId('sh1').getCellRaw(12, 1);
    const style = JSON.parse(JSON.stringify(wb.getStyles().getStyleByCell(raw) ?? null));
    return { raw: JSON.parse(JSON.stringify(raw)), style, asOurStyle: S.mapping.univerToStyleDetailed(style) };
  });
  result.checks.typedCellStyle = out;
  expect(out.style).toEqual({ cl: { rgb: '#1B1C1F' } });
});

for (const numfmt of [false, true]) {
  test(`number format (sheets-numfmt plugin ${numfmt ? 'registered' : 'not registered'}): style n.pattern and the numfmt mutations`, async ({ page }) => {
    await openUniver(page, { variant: 'lld', numfmt });
    const out = await page.evaluate(() => {
      const S = window.S1;
      const api = S.state.api;
      api.syncExecuteCommand(
        'sheet.mutation.set-range-values',
        {
          unitId: 'wb-s1',
          subUnitId: 'sh1',
          isOverrideStyle: true,
          cellValue: {
            9: {
              0: { v: 1234.5, t: 2, s: { n: { pattern: '#,##0.00' } } },
              1: { v: 0.256, t: 2, s: { n: { pattern: '0.0%' } } },
              2: { v: 45000, t: 2, s: { n: { pattern: 'yyyy-mm-dd' } } },
              3: { v: 5, t: 2, s: { n: { pattern: '"$"0.00' } } },
            },
          },
        },
        { fromCollab: true },
      );
      const ws = api.getActiveWorkbook().getSheetBySheetId('sh1');
      const displayFromStyle = [0, 1, 2, 3].map((c) => ws.getRange(9, c).getDisplayValue());
      let numfmtMutation;
      try {
        numfmtMutation = api.syncExecuteCommand(
          'sheet.mutation.set.numfmt',
          { unitId: 'wb-s1', subUnitId: 'sh1', values: { a: { ranges: [{ startRow: 10, endRow: 10, startColumn: 0, endColumn: 0 }] } }, refMap: { a: { pattern: '0.00' } } },
          { fromCollab: true },
        );
        api.syncExecuteCommand('sheet.mutation.set-range-values', { unitId: 'wb-s1', subUnitId: 'sh1', cellValue: { 10: { 0: { v: 7, t: 2 } } } }, { fromCollab: true });
      } catch (e) {
        numfmtMutation = `threw: ${String(e).slice(0, 160)}`;
      }
      const displayFromNumfmtMutation = ws.getRange(10, 0).getDisplayValue();
      const raw = JSON.parse(JSON.stringify(ws.getSheet().getCellRaw(9, 0)));
      return { displayFromStyle, numfmtMutation, displayFromNumfmtMutation, rawCellWithStyleN: raw };
    });
    result.checks[numfmt ? 'numberFormat_withSheetsNumfmtPlugin' : 'numberFormat_withoutPlugin'] = out;
    if (numfmt) expect(out.displayFromStyle[0]).toBe('1,234.50');
  });
}
