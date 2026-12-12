// Real-LibreOffice tests of the FodsMapper (V2-02). Run with OPEN_DOCEX_LO_TESTS=1 (CI sets it).
// The corpus is in backend/test/fixtures/sheet; build-fixtures.mjs there says how each file was made.
import { describe, expect, it } from 'vitest';
import type { FileFormat, UnsupportedFeature, UnsupportedFinding } from '@open-docex/shared/protocol';
import type { Cell, Sheet, Style, Workbook } from '@open-docex/shared/sheet';
import { importFixture, normalise, root, service } from './fods-setup.js';

const T = 240_000;
const wbOf = (r: { snapshot: unknown }): Workbook => r.snapshot as Workbook;
const sheetNamed = (wb: Workbook, name: string): Sheet => {
  const s = wb.sheets.find((x) => x.name === name);
  if (s === undefined) throw new Error(`no sheet ${name}`);
  return s;
};
const at = (s: Sheet, r: number, c: number): Cell => s.cells[String(r)]?.[String(c)] ?? {};
const styleAt = (wb: Workbook, s: Sheet, r: number, c: number): Style => wb.styles[at(s, r, c).s ?? ''] ?? {};

const contentFiles: Array<[file: string, format: FileFormat]> = [
  ['content.ods', 'ods'],
  ['content.xlsx', 'xlsx'],
];

describe.skipIf(process.env['OPEN_DOCEX_LO_TESTS'] !== '1')('FodsMapper with real LibreOffice: every §14.6 content row', () => {
  describe.each(contentFiles)('%s (made by LibreOffice from content.template.fods)', (file, format) => {
    it('maps sheets, widths, heights, merges and the used area', async () => {
      const r = await importFixture([file], format);
      expect(r.kind).toBe('sheet');
      expect(r.findings).toEqual([]);
      expect(r.assetIds).toEqual([]);
      const wb = wbOf(r);
      expect(wb.sheets.map((s) => s.name)).toEqual(['Data', 'Second', 'My Sheet', "O'Neil"]);
      expect(new Set(wb.sheets.map((s) => s.id)).size).toBe(4);
      const data = sheetNamed(wb, 'Data');
      expect([data.rowCount, data.colCount]).toEqual([1000, 26]); // 998 used rows and 6 used columns
      // 3 cm, 2 cm, 2 cm, 2.5 cm (LibreOffice's xlsx writer rounds a width to 1/100 of a character).
      for (const [col, pt] of [[0, 85], [1, 56.7], [2, 56.7], [3, 70.9]] as const) expect(data.colWidths[String(col)], `column ${String(col)}`).toBeCloseTo(pt, -0.5);
      expect(data.colWidths['4']).toBeUndefined(); // the default width is not recorded
      expect(data.rowHeights['0']).toBeCloseTo(22.7, -0.5); // 0.8 cm
      expect(data.rowHeights['2']).toBeCloseTo(34, -0.5); // 1.2 cm
      expect(data.rowHeights['1']).toBeUndefined(); // an optimal height is not recorded
      expect(Object.keys(data.rowHeights)).toHaveLength(2);
      expect(data.merges).toEqual([
        { r0: 996, c0: 0, r1: 996, c1: 2 },
        { r0: 996, c0: 3, r1: 997, c1: 3 },
      ]);
      // 990 repeated empty rows are never expanded: only the rows with content exist.
      expect(Object.keys(data.cells)).toEqual(['0', '1', '2', '3', '4', '5', '996', '997']);
    }, T);

    it('maps every value type, with the cached value of each formula', async () => {
      const wb = wbOf(await importFixture([file], format));
      const d = sheetNamed(wb, 'Data');
      expect(at(d, 1, 0).v).toBe('Apple');
      expect(at(d, 1, 1).v).toBe(3); // float
      expect(at(d, 1, 2).v).toBe(1.25); // currency
      expect(at(d, 1, 4).v).toBe(true); // boolean
      expect(at(d, 2, 4).v).toBe(false);
      expect(at(d, 1, 5).v).toBe(45366); // date: 2024-03-15 as days since 1899-12-30
      expect(at(d, 2, 5).v).toBe(45627); // 2024-12-01
      expect(at(d, 3, 0).v).toBe(0.255); // percentage
      expect(at(d, 3, 1).v).toBe(0.5625); // time 13:30:00
      expect(at(d, 3, 2).v).toBe('first line\nsecond line'); // two text:p elements joined with \n
      expect(at(d, 3, 3).v).toBe(1234567.891);
      expect(at(d, 3, 4).v).toBe('a & b < c > "d"');
      expect(at(d, 3, 5).v).toBe('  two   spaces\tand a tab'); // text:s and text:tab
      expect(at(d, 5, 0)).toMatchObject({ v: { e: '#DIV/0!' }, f: '1/0' }); // an error
    }, T);

    it('maps formulas to Excel A1 syntax and keeps the cached value', async () => {
      const wb = wbOf(await importFixture([file], format));
      const d = sheetNamed(wb, 'Data');
      expect(at(d, 1, 3)).toMatchObject({ v: 3.75, f: 'B2*C2' });
      expect(at(d, 2, 3)).toMatchObject({ v: 5, f: 'B3*C3' });
      expect(at(d, 4, 0)).toMatchObject({ v: 13, f: 'SUM(B2:B3)' });
      expect(at(d, 4, 1)).toMatchObject({ v: 13, f: 'SUM($B$2:$B$3)' });
      expect(at(d, 4, 2)).toMatchObject({ v: 14, f: 'Second!A1*2' });
      expect(at(d, 4, 3)).toMatchObject({ v: 30, f: "'My Sheet'!A1+'O''Neil'!A1" });
      expect(at(d, 4, 4)).toMatchObject({ v: 7, f: 'SUM(Second!A1:B2)' });
      expect(at(d, 4, 5)).toMatchObject({ v: 'big; ok x', f: 'IF(B2>1,"big; ok","small")&" x"' });
      expect(at(d, 5, 1).f).toBe('SUM(A:A)');
      expect(at(d, 5, 2).f).toBe('SUM(1:1)');
      expect(at(d, 5, 3).f).toBe('STDEV.S(B2:B3)'); // COM.MICROSOFT.STDEV.S( becomes STDEV.S(
      expect(at(d, 5, 4)).toMatchObject({ v: 2, f: 'IFS(B2>100,1,B2>0,2)' });
      expect(at(d, 5, 5).f).toBe('#REF!'); // a #REF! reference
    }, T);

    it('maps cell styles through defineStyle ids, with number formats', async () => {
      const wb = wbOf(await importFixture([file], format));
      const d = sheetNamed(wb, 'Data');
      const head = styleAt(wb, d, 0, 0);
      expect(head).toMatchObject({ font: { bold: true, color: '#cc0000' }, fill: { color: '#ffff99' }, align: { h: 'center', v: 'middle' } });
      expect(head.border?.top).toBeDefined();
      expect(head.border?.left).toBeDefined();
      expect(at(d, 0, 1).s).toBe(at(d, 0, 0).s); // one style, shared
      for (const id of Object.values(d.cells).flatMap((row) => Object.values(row).map((c) => c.s))) if (id !== undefined) expect(id).toMatch(/^[A-Za-z0-9_-]{22}$/);
      expect(styleAt(wb, d, 1, 2).numFmt).toBe('[$$-409]#,##0.00'); // currency
      expect(styleAt(wb, d, 1, 5).numFmt).toBe('yyyy-mm-dd'); // date
      expect(styleAt(wb, d, 3, 0).numFmt).toBe('0.0%'); // percentage
      expect(styleAt(wb, d, 3, 1).numFmt).toBe('hh:mm:ss'); // time
      expect(styleAt(wb, d, 3, 3).numFmt).toBe('#,##0.00');
      expect(styleAt(wb, d, 3, 2)).toMatchObject({ align: { h: 'justify', v: 'top', wrap: true }, border: { bottom: { style: 'dashed', color: '#0000ff' } } });
      expect(styleAt(wb, d, 996, 0).font).toEqual({ family: 'DejaVu Serif', size: 12, italic: true, underline: true, strike: true });
      expect(styleAt(wb, d, 996, 3).align?.h).toBe('right');
      expect(at(d, 1, 0).s).toBeUndefined(); // a cell in the default style has none
    }, T);
  });

  describe('content-excel.xlsx (a SpreadsheetML package written by hand, not by LibreOffice)', () => {
    it('maps what Excel writes: shared strings, booleans, errors, dates, _xlfn functions, merges and sizes', async () => {
      const r = await importFixture(['content-excel.xlsx'], 'xlsx');
      expect(r.findings).toEqual([]);
      const wb = wbOf(r);
      expect(wb.sheets.map((s) => s.name)).toEqual(['Data', "O'Neil"]);
      const d = sheetNamed(wb, 'Data');
      expect(d.merges).toEqual([
        { r0: 7, c0: 0, r1: 7, c1: 2 },
        { r0: 7, c0: 3, r1: 8, c1: 3 },
      ]);
      expect(d.colWidths['0']).toBeCloseTo(85, -0.5); // 15.3 characters
      expect(d.colWidths['3']).toBeCloseTo(111, 0); // 20 characters
      expect(d.rowHeights['0']).toBe(22.5);
      expect(d.rowHeights['2']).toBe(30);
      expect(at(d, 1, 4)).toMatchObject({ v: true });
      expect(at(d, 2, 4)).toMatchObject({ v: false });
      expect(at(d, 1, 5).v).toBe(45366);
      expect(styleAt(wb, d, 1, 5).numFmt).toBe('yyyy-mm-dd');
      expect(at(d, 3, 1).v).toBe('first line\nsecond line');
      expect(styleAt(wb, d, 3, 1)).toMatchObject({ font: { size: 12, italic: true, underline: true, strike: true }, align: { v: 'top', wrap: true } });
      expect(at(d, 4, 3)).toMatchObject({ v: 1, f: 'IFS(B2>1,1,B2>0,2)' }); // _xlfn.IFS(
      expect(at(d, 4, 4)).toMatchObject({ v: 3.5, f: 'STDEV.P(B2:B3)' }); // _xlfn.STDEV.P(
      expect(at(d, 4, 2)).toMatchObject({ v: 40, f: "'O''Neil'!A1*2" });
      expect(at(d, 5, 0)).toMatchObject({ v: { e: '#DIV/0!' }, f: '1/0' });
      expect(at(d, 5, 1)).toMatchObject({ v: 1234609.25, f: 'SUM(C:C)' });
      expect(at(d, 6, 0)).toMatchObject({ v: 1, f: 'COUNTA(9:9)' });
      expect(at(sheetNamed(wb, "O'Neil"), 0, 1)).toMatchObject({ v: 4, f: 'Data!B2+1' });
      // Nothing in this file adds a style to a cell by itself: every cell is in the default style or one of the 6 xf's.
      expect(Object.keys(wb.styles).length).toBeGreaterThan(0);
    }, T);
  });
});

/** The workbook with the noise LibreOffice adds when it writes a file removed: see the comments below. */
function comparable(wb: Workbook): unknown {
  const n = normalise(wb) as { sheets: Array<{ rowHeights: Record<string, number> }> };
  for (const s of n.sheets) {
    // LibreOffice's xlsx writer marks a row that holds a vertical merge as a custom 13 pt row, which comes back as an explicit height.
    for (const k of Object.keys(s.rowHeights)) if (s.rowHeights[k] === 13) delete s.rowHeights[k];
  }
  return n;
}

describe.skipIf(process.env['OPEN_DOCEX_LO_TESTS'] !== '1')('FodsMapper with real LibreOffice: export and import again', () => {
  const files: Array<[file: string, format: FileFormat]> = [...contentFiles, ['content-excel.xlsx', 'xlsx']];
  it.each(files)('a round trip of %s gives the same workbook (sheet ids normalised) and no findings', async (file, format) => {
    const first = await importFixture([file], format);
    const bytes = await service.export({ kind: 'sheet', format, model: first.snapshot, assetDir: root });
    const second = await service.import({ bytes, format, assetDir: root });
    expect(second.findings).toEqual([]);
    expect(comparable(wbOf(second))).toEqual(comparable(wbOf(first)));
    // Sheet ids are random, and stay stable only inside one import.
    expect(wbOf(second).sheets.map((s) => s.id)).not.toEqual(wbOf(first).sheets.map((s) => s.id));
  }, T);

  it('exports each model to a file that LibreOffice opens, in both formats, with the sheet names kept', async () => {
    const first = await importFixture(['content.ods'], 'ods');
    for (const format of ['xlsx', 'ods'] as const) {
      const bytes = await service.export({ kind: 'sheet', format, model: first.snapshot, assetDir: root });
      expect(bytes.byteLength).toBeGreaterThan(1000);
      expect(wbOf(await service.import({ bytes, format, assetDir: root })).sheets.map((s) => s.name)).toEqual(['Data', 'Second', 'My Sheet', "O'Neil"]);
    }
  }, T);

  it('writes a workbook built from scratch: every cell, style and size reaches LibreOffice and comes back', async () => {
    const model: Workbook = {
      sheets: [
        {
          id: 'abc',
          name: 'Own sheet',
          order: 'V',
          rowCount: 1000,
          colCount: 26,
          cells: {
            '0': { '0': { v: 'Title', s: 'st1' }, '1': { v: 2.5 }, '2': { v: true }, '3': { v: { e: '#N/A' }, f: 'NA()' } },
            '1': { '0': { v: 6, f: 'B1*2+1' }, '1': { v: 45366, s: 'st2' } },
          },
          merges: [{ r0: 3, c0: 0, r1: 3, c1: 2 }],
          colWidths: { '0': 100 },
          rowHeights: { '0': 30 },
          frozen: { rows: 0, cols: 0 },
        },
      ],
      styles: { st1: { font: { bold: true, family: 'DejaVu Serif', size: 14, color: '#112233' }, fill: { color: '#ffee00' }, align: { h: 'center', wrap: true } }, st2: { numFmt: 'dd/mm/yyyy' } },
    };
    for (const format of ['xlsx', 'ods'] as const) {
      const bytes = await service.export({ kind: 'sheet', format, model, assetDir: root });
      const back = wbOf(await service.import({ bytes, format, assetDir: root }));
      const s = sheetNamed(back, 'Own sheet');
      expect(at(s, 0, 0).v, format).toBe('Title');
      expect(styleAt(back, s, 0, 0), format).toMatchObject({ font: { bold: true, family: 'DejaVu Serif', size: 14, color: '#112233' }, fill: { color: '#ffee00' }, align: { h: 'center', wrap: true } });
      expect(at(s, 0, 1).v, format).toBe(2.5);
      expect(at(s, 0, 2).v, format).toBe(true);
      expect(at(s, 0, 3).v, format).toEqual({ e: '#N/A' });
      expect(at(s, 1, 0), format).toMatchObject({ v: 6, f: 'B1*2+1' });
      expect(at(s, 1, 1).v, format).toBe(45366);
      expect(styleAt(back, s, 1, 1).numFmt, format).toBe('dd/mm/yyyy');
      expect(s.merges, format).toEqual([{ r0: 3, c0: 0, r1: 3, c1: 2 }]);
      expect(s.colWidths['0'], format).toBeCloseTo(100, -0.5);
      expect(s.rowHeights['0'], format).toBeCloseTo(30, 0);
    }
  }, T);
});

describe.skipIf(process.env['OPEN_DOCEX_LO_TESTS'] !== '1')('LibreOffice limits that the lead was told about', () => {
  it('S-14: LibreOffice recalculates a stale cached value when it loads the flat ODS (so an export gives the recalculated value)', async () => {
    const model: Workbook = {
      sheets: [
        {
          id: 'a',
          name: 'S',
          order: 'V',
          rowCount: 1000,
          colCount: 26,
          cells: { '0': { '0': { v: 5 }, '1': { v: 99, f: 'A1*2' } } }, // 99 is stale: A1*2 is 10
          merges: [],
          colWidths: {},
          rowHeights: {},
          frozen: { rows: 0, cols: 0 },
        },
      ],
      styles: {},
    };
    for (const format of ['xlsx', 'ods'] as const) {
      const bytes = await service.export({ kind: 'sheet', format, model, assetDir: root });
      const back = wbOf(await service.import({ bytes, format, assetDir: root }));
      expect(at(sheetNamed(back, 'S'), 0, 1), format).toMatchObject({ f: 'A1*2', v: 10 });
    }
  }, T);

  it('frozen panes: a headless LibreOffice neither reads them from an xlsx nor writes them from the flat ODS', async () => {
    const hand = wbOf(await importFixture(['content-excel.xlsx'], 'xlsx'));
    expect(sheetNamed(hand, 'Data').frozen).toEqual({ rows: 0, cols: 0 }); // the xlsx has <pane state="frozen" xSplit="1" ySplit="1"/>
    const model = JSON.parse(JSON.stringify(hand)) as Workbook;
    sheetNamed(model, 'Data').frozen = { rows: 1, cols: 1 };
    for (const format of ['xlsx', 'ods'] as const) {
      const bytes = await service.export({ kind: 'sheet', format, model, assetDir: root });
      const back = wbOf(await service.import({ bytes, format, assetDir: root }));
      expect(sheetNamed(back, 'Data').frozen, format).toEqual({ rows: 0, cols: 0 });
    }
  }, T);
});

interface DetectorCase {
  id: string;
  files: Array<[name: string, format: FileFormat]>;
  expected: UnsupportedFinding[];
}
const other = (detail: string, count = 1): UnsupportedFinding => ({ feature: 'other', count, detail });
const known = (feature: UnsupportedFeature, detail: string, count = 1): UnsupportedFinding => ({ feature, count, detail });
const both = (id: string): Array<[string, FileFormat]> => [[`${id}.ods`, 'ods'], [`${id}.xlsx`, 'xlsx']];
const odsOnly = (id: string): Array<[string, FileFormat]> => [[`${id}.ods`, 'ods']];

// One row per §14.7 sheet detector row (and the ids of R-18 and S-44-style additions). LibreOffice writes no linked sheet and no
// pivot table into an xlsx, so those two rows have an .ods file only.
const detectorCases: DetectorCase[] = [
  { id: 'conditional-formatting', files: both('conditional-formatting'), expected: [known('conditional-formatting', 'calcext:conditional-formats')] },
  { id: 'data-validation', files: both('data-validation'), expected: [known('data-validation', 'table:content-validation')] },
  { id: 'pivot', files: odsOnly('pivot'), expected: [known('pivot-tables', 'table:data-pilot-table')] },
  { id: 'named-ranges', files: both('named-ranges'), expected: [other('named-ranges')] },
  { id: 'autofilter', files: both('autofilter'), expected: [other('autofilter')] },
  { id: 'array-formula', files: both('array-formula'), expected: [other('array-formula')] },
  { id: 'protection', files: both('protection'), expected: [other('protection')] },
  { id: 'hidden-rows-cols', files: both('hidden-rows-cols'), expected: [other('hidden-rows-cols', 2)] },
  { id: 'hidden-sheet', files: both('hidden-sheet'), expected: [other('hidden-sheet')] },
  { id: 'external-link (a linked sheet)', files: odsOnly('external-link'), expected: [other('external-link')] },
  { id: 'external-link (a formula with a file reference)', files: both('external-link-formula'), expected: [other('external-link')] },
  // Two signals: the formula's file reference, and the cache sheet LibreOffice adds for the other workbook (a `table:table-source`).
  { id: 'external-link (a reference to another workbook, written like Excel)', files: [['external-link-formula-excel.xlsx', 'xlsx']], expected: [other('external-link', 2)] },
  { id: 'rich-text-cell', files: both('rich-text-cell'), expected: [other('rich-text-cell')] },
  { id: 'number-format', files: both('number-format'), expected: [other('number-format')] },
  { id: 'formula-function', files: both('formula-function'), expected: [other('formula-function')] },
  { id: 'formula-operator', files: both('formula-operator'), expected: [other('formula-operator')] },
  { id: 'formula-3d-ref', files: both('formula-3d-ref'), expected: [other('formula-3d-ref')] },
  // LibreOffice resolves a table reference such as Table1[Qty] to a range; only `Missing[Qty]`, with no such table, stays a bracket.
  { id: 'formula-reference (R-18: a table reference LibreOffice could not resolve)', files: [['formula-reference.xlsx', 'xlsx']], expected: [other('formula-reference')] },
  { id: 'sheet-images', files: both('sheet-images'), expected: [known('sheet-images', 'draw:frame')] },
  { id: 'comments', files: both('comments'), expected: [known('comments', 'office:annotation')] },
  { id: 'charts', files: both('charts'), expected: [known('charts', 'draw:object')] },
];

describe.skipIf(process.env['OPEN_DOCEX_LO_TESTS'] !== '1')('FodsMapper with real LibreOffice: every §14.7 sheet detector row', () => {
  for (const c of detectorCases) {
    for (const [name, format] of c.files) {
      it(`${c.id}: ${name}`, async () => {
        const r = await importFixture(['detectors', name], format);
        expect(r.findings).toEqual(c.expected);
        expect(r.kind).toBe('sheet');
      }, T);
    }
  }

  it('a formula with a finding keeps its cached value and loses its formula', async () => {
    const r = await importFixture(['detectors', 'formula-3d-ref.ods'], 'ods');
    const d = sheetNamed(wbOf(r), 'Data');
    const cell = at(d, 0, 1);
    expect(cell.v).toBe(6);
    expect(cell.f).toBeUndefined();
  }, T);

  it('the content files have no finding at all', async () => {
    for (const [file, format] of [...contentFiles, ['content-excel.xlsx', 'xlsx']] as Array<[string, FileFormat]>) expect((await importFixture([file], format)).findings, file).toEqual([]);
  }, T);
});
