import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { SheetOtType } from '@open-docex/shared/sheet';
import type { Style, Workbook } from '@open-docex/shared/sheet';
import { FodsMapper } from '../../../src/codec/fods-mapper.js';
import { cellAt, empty, exportFods, flt, fods, formula, importFods, row, sheet0, str, styleOf, table, workbook, type Fods } from './fods-helpers.js';

const one = (cells: string, extra: Partial<Fods> = {}): Fods => ({ body: table('Data', row(cells)), ...extra });

/** A style with its keys in one fixed order, so that two styles compare as text. */
function canon(s: Style): string {
  const out: Record<string, unknown> = {};
  for (const k of ['font', 'fill', 'border', 'align', 'numFmt'] as const) if (s[k] !== undefined) out[k] = s[k];
  return JSON.stringify(out, (_k, v: unknown) => (v !== null && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => a.localeCompare(b))) : v));
}

/** The workbook with every random id replaced by what the id stands for, so two workbooks can be compared. */
function normalise(wb: Workbook): unknown {
  return {
    sheets: wb.sheets.map((s, i) => ({
      ...s,
      id: `sheet${String(i + 1)}`,
      order: undefined,
      cells: Object.fromEntries(Object.entries(s.cells).map(([r, cols]) => [r, Object.fromEntries(Object.entries(cols).map(([c, cell]) => [c, { ...cell, ...(cell.s === undefined ? {} : { s: canon(wb.styles[cell.s] as Style) }) }]))])),
    })),
    styles: Object.values(wb.styles).map(canon).sort(),
  };
}

describe('FodsMapper.import: sheets', () => {
  it('maps each table:table to a sheet with a random id and ordered keys', async () => {
    const r = await importFods({ body: table('Data', row(str('a'))) + table('My Sheet', row(str('b'))) + table("O'Neil", row(str('c'))) });
    expect(r.kind).toBe('sheet');
    expect(r.assetIds).toEqual([]);
    expect(r.wb.sheets.map((s) => s.name)).toEqual(['Data', 'My Sheet', "O'Neil"]);
    const ids = r.wb.sheets.map((s) => s.id);
    expect(new Set(ids).size).toBe(3);
    for (const id of ids) expect(id).toMatch(/^[A-Za-z0-9_-]{22}$/);
    const orders = r.wb.sheets.map((s) => s.order);
    expect([...orders].sort()).toEqual(orders); // file order
    expect(new Set(orders).size).toBe(3);
  });

  it('spreads the order keys over the key space, so that 1,024 sheets still pass validation and a sheet can be inserted anywhere', async () => {
    for (const n of [1, 2, 5, 61, 62, 200, 1024]) {
      const body = Array.from({ length: n }, (_, i) => table(`S${String(i)}`, row(str('a')))).join('');
      const r = await importFods({ body });
      const orders = r.wb.sheets.map((s) => s.order);
      expect(orders, String(n)).toHaveLength(n);
      expect([...orders].sort(), String(n)).toEqual(orders); // code-unit order is file order
      expect(new Set(orders).size, String(n)).toBe(n);
      for (const k of orders) expect(k, String(n)).toMatch(/^[0-9A-Za-z]{1,2}$/);
      for (const k of orders) expect(k.endsWith('0'), String(n)).toBe(false);
      expect(() => SheetOtType.deserializeSnapshot(r.snapshot), String(n)).not.toThrow();
    }
  });

  it('gives different ids on every import (they are random, not derived from the file)', async () => {
    const a = await importFods({ body: table('Data', row(str('a'))) });
    const b = await importFods({ body: table('Data', row(str('a'))) });
    expect(a.wb.sheets[0]?.id).not.toBe(b.wb.sheets[0]?.id);
  });

  it('passes SheetOtType.deserializeSnapshot (§14.1 step 6)', async () => {
    const r = await importFods({ body: table('Data', row(str('a') + flt(1) + formula('[.B1]*2', 2))) });
    expect(() => SheetOtType.deserializeSnapshot(r.snapshot)).not.toThrow();
  });

  it('rejects a file with no sheet, and a sheet with no name', async () => {
    await expect(importFods({ body: '' })).rejects.toMatchObject({ code: 'CONVERSION_FAILED' });
    await expect(importFods({ body: '<table:table><table:table-row/></table:table>' })).rejects.toMatchObject({ code: 'CONVERSION_FAILED' });
  });
});

describe('FodsMapper.import: rowCount and colCount', () => {
  it('is max(lastUsedRow + 1, 1000) and max(lastUsedCol + 1, 26)', async () => {
    const small = await importFods(one(str('a')));
    expect(small.wb.sheets[0]).toMatchObject({ rowCount: 1000, colCount: 26 });
    const rows = row(str('a')).repeat(5) + row(empty(' table:number-columns-repeated="30"') + str('z'));
    const big = await importFods({ body: table('Data', rows) });
    expect(big.wb.sheets[0]).toMatchObject({ rowCount: 1000, colCount: 31 });
    const tall = await importFods({ body: table('Data', `<table:table-row table:number-rows-repeated="1500"/>` + row(str('x'))) });
    expect(tall.wb.sheets[0]?.rowCount).toBe(1501);
  });

  it('counts the extent of a merge as used area', async () => {
    const r = await importFods({ body: table('Data', row(str('a', ' table:number-columns-spanned="40" table:number-rows-spanned="2"') + '<table:covered-table-cell table:number-columns-repeated="39"/>')) });
    expect(r.wb.sheets[0]?.colCount).toBe(40);
  });
});

describe('FodsMapper.import: columns and rows', () => {
  const colStyles = '<style:style style:name="co1" style:family="table-column"><style:table-column-properties style:column-width="3cm"/></style:style><style:style style:name="co2" style:family="table-column"><style:table-column-properties style:column-width="2.258cm"/></style:style>';
  const rowStyles =
    '<style:style style:name="ro1" style:family="table-row"><style:table-row-properties style:row-height="0.8cm" style:use-optimal-row-height="false"/></style:style>' +
    '<style:style style:name="ro2" style:family="table-row"><style:table-row-properties style:row-height="0.452cm" style:use-optimal-row-height="true"/></style:style>';

  it('records column widths in pt, sparse: the widest group of 64 or more columns is the default', async () => {
    const body = table(
      'Data',
      '<table:table-column table:style-name="co1"/><table:table-column table:style-name="co2" table:number-columns-repeated="2"/><table:table-column table:style-name="co1" table:number-columns-repeated="2"/><table:table-column table:style-name="co2" table:number-columns-repeated="16379"/>' + row(str('a')),
    );
    const r = await importFods({ body, auto: colStyles });
    const w = r.wb.sheets[0]?.colWidths ?? {};
    expect(w).toEqual({ '0': 85, '3': 85, '4': 85 }); // 3 cm = 85.04 pt snapped to 1/4 pt; 2.258 cm is the default
  });

  it('records every explicit width when no group is wide enough to be a default, except LibreOffice\'s own default of 2.258 cm', async () => {
    const auto = colStyles + '<style:style style:name="co3" style:family="table-column"><style:table-column-properties style:column-width="4cm"/></style:style>';
    const body = table('Data', '<table:table-column table:style-name="co1"/><table:table-column table:style-name="co2"/><table:table-column table:style-name="co3"/>' + row(str('a')));
    const r = await importFods({ body, auto });
    expect(r.wb.sheets[0]?.colWidths).toEqual({ '0': 85, '2': 113.5 });
  });

  it('records row heights only for rows that are not optimal, and never expands repeated empty rows', async () => {
    const body = table(
      'Data',
      row(str('a'), ' table:style-name="ro1"') + row(str('b'), ' table:style-name="ro2"') + `<table:table-row table:style-name="ro1" table:number-rows-repeated="1048000"><table:table-cell table:number-columns-repeated="3"/></table:table-row>` + row(str('end')),
    );
    const r = await importFods({ body, auto: rowStyles });
    const sheet = r.wb.sheets[0];
    expect(sheet?.rowHeights['0']).toBe(22.75); // 0.8 cm = 22.68 pt
    expect(sheet?.rowHeights['1']).toBeUndefined();
    // The repeated group is clipped to rowCount (the last used row is 1048002, so rowCount is 1048003).
    expect(Object.keys(sheet?.rowHeights ?? {}).length).toBe(1 + 1_048_000);
    expect(Object.keys(sheet?.cells ?? {})).toEqual(['0', '1', '1048002']);
  });

  it('does not expand repeated empty rows into cells', async () => {
    const body = table('Data', row(str('a')) + '<table:table-row table:number-rows-repeated="1048570"><table:table-cell table:number-columns-repeated="1024"/></table:table-row>');
    const r = await importFods({ body });
    expect(Object.keys(r.wb.sheets[0]?.cells ?? {})).toEqual(['0']);
    expect(r.wb.sheets[0]?.rowCount).toBe(1000);
  });

  it('expands a repeated row that has content', async () => {
    const r = await importFods({ body: table('Data', row(str('x'), ' table:number-rows-repeated="3"')) });
    expect(Object.keys(r.wb.sheets[0]?.cells ?? {})).toEqual(['0', '1', '2']);
    expect(cellAt(sheet0(r.wb), 2, 0)).toEqual({ v: 'x' });
  });

  it('expands a repeated cell that has a value', async () => {
    const r = await importFods({ body: table('Data', row(flt(7, ' table:number-columns-repeated="3"'))) });
    expect(r.wb.sheets[0]?.cells['0']).toEqual({ '0': { v: 7 }, '1': { v: 7 }, '2': { v: 7 } });
  });
});

describe('FodsMapper.import: values', () => {
  it('maps float, percentage and currency to the number in office:value', async () => {
    const cells =
      flt(3.5) +
      '<table:table-cell office:value-type="percentage" office:value="0.255"><text:p>25.5%</text:p></table:table-cell>' +
      '<table:table-cell office:value-type="currency" office:currency="USD" office:value="1.25"><text:p>$1.25</text:p></table:table-cell>';
    const r = await importFods(one(cells));
    expect(r.wb.sheets[0]?.cells['0']).toEqual({ '0': { v: 3.5 }, '1': { v: 0.255 }, '2': { v: 1.25 } });
  });

  it('maps boolean to office:boolean-value', async () => {
    const cells =
      '<table:table-cell office:value-type="boolean" office:boolean-value="true"><text:p>TRUE</text:p></table:table-cell>' +
      '<table:table-cell office:value-type="boolean" office:boolean-value="false"><text:p>FALSE</text:p></table:table-cell>';
    const r = await importFods(one(cells));
    expect(r.wb.sheets[0]?.cells['0']).toEqual({ '0': { v: true }, '1': { v: false } });
  });

  it('maps a date to an Excel serial number (days since 1899-12-30) and gives it a date format', async () => {
    const cell = (v: string): string => `<table:table-cell office:value-type="date" office:date-value="${v}"><text:p>x</text:p></table:table-cell>`;
    const r = await importFods(one(cell('2024-03-15') + cell('1899-12-30') + cell('1900-03-01') + cell('2024-03-15T13:30:00') + cell('1899-12-29')));
    const cells = r.wb.sheets[0]?.cells['0'] ?? {};
    expect(cells['0']?.v).toBe(45366);
    expect(cells['1']?.v).toBe(0);
    expect(cells['2']?.v).toBe(61); // Excel's serial for 1900-03-01 (the 1900 leap-year bug is already in the epoch)
    expect(cells['3']?.v).toBe(45366.5625);
    expect(cells['4']?.v).toBe(-1);
    const fmts = ['0', '1', '2', '3'].map((c) => styleOf(r.wb, cells[c])?.numFmt);
    expect(fmts).toEqual(['yyyy-mm-dd', 'yyyy-mm-dd', 'yyyy-mm-dd', 'yyyy-mm-dd hh:mm:ss']);
  });

  it('keeps the data style of a date cell instead of adding a default', async () => {
    const auto = '<number:date-style style:name="N1"><number:day number:style="long"/><number:text>/</number:text><number:month number:style="long"/><number:text>/</number:text><number:year number:style="long"/></number:date-style><style:style style:name="ce1" style:family="table-cell" style:parent-style-name="Default" style:data-style-name="N1"/>';
    const r = await importFods({ body: table('Data', row('<table:table-cell table:style-name="ce1" office:value-type="date" office:date-value="2024-03-15"><text:p>x</text:p></table:table-cell>')), auto });
    expect(styleOf(r.wb, cellAt(sheet0(r.wb), 0, 0))?.numFmt).toBe('dd/mm/yyyy');
  });

  it('maps a time to a fraction of a day and gives it a time format', async () => {
    const cell = (v: string): string => `<table:table-cell office:value-type="time" office:time-value="${v}"><text:p>x</text:p></table:table-cell>`;
    const r = await importFods(one(cell('PT13H30M00S') + cell('PT25H') + cell('PT00H00M30.5S') + cell('P1DT06H00M00S')));
    const cells = r.wb.sheets[0]?.cells['0'] ?? {};
    expect(cells['0']?.v).toBe(0.5625);
    expect(cells['1']?.v).toBeCloseTo(25 / 24, 12);
    expect(cells['2']?.v).toBeCloseTo(30.5 / 86400, 12);
    expect(cells['3']?.v).toBe(1.25);
    expect(styleOf(r.wb, cells['0'])?.numFmt).toBe('hh:mm:ss');
  });

  it('joins the text:p elements of a string with a newline, and reads text:s, text:tab and text:line-break', async () => {
    const cells =
      '<table:table-cell office:value-type="string"><text:p>first</text:p><text:p>second</text:p></table:table-cell>' +
      '<table:table-cell office:value-type="string"><text:p><text:s text:c="2"/>two <text:s text:c="2"/>spaces<text:tab/>tab<text:line-break/>break</text:p></table:table-cell>' +
      '<table:table-cell office:value-type="string"><text:p>  collapse   runs\n   of   white </text:p></table:table-cell>' +
      '<table:table-cell office:value-type="string"><text:p>a &amp; b &lt; c &gt; &quot;d&quot;</text:p></table:table-cell>';
    const r = await importFods(one(cells));
    const c = r.wb.sheets[0]?.cells['0'] ?? {};
    expect(c['0']?.v).toBe('first\nsecond');
    expect(c['1']?.v).toBe('  two   spaces\ttab\nbreak');
    expect(c['2']?.v).toBe('collapse runs of white');
    expect(c['3']?.v).toBe('a & b < c > "d"');
  });

  it('treats an empty string constant as an empty cell, but keeps the empty result of a formula', async () => {
    const cells =
      '<table:table-cell office:value-type="string"><text:p/></table:table-cell>' +
      '<table:table-cell table:formula="of:=&quot;&quot;" office:value-type="string" office:string-value=""><text:p/></table:table-cell>';
    const r = await importFods(one(cells));
    expect(r.wb.sheets[0]?.cells['0']).toEqual({ '1': { v: '', f: '""' } });
  });

  it('reads an error from calcext:value-type="error" and drops an unknown error text', async () => {
    const err = (t: string): string => `<table:table-cell table:formula="of:=1/0" office:value-type="string" office:string-value="" calcext:value-type="error"><text:p>${t}</text:p></table:table-cell>`;
    const r = await importFods(one(err('#DIV/0!') + err('#N/A') + err('Err:502')));
    const c = r.wb.sheets[0]?.cells['0'] ?? {};
    expect(c['0']).toEqual({ v: { e: '#DIV/0!' }, f: '1/0' });
    expect(c['1']?.v).toEqual({ e: '#N/A' });
    expect(c['2']).toEqual({ f: '1/0' });
  });

  it('does not read the text of an annotation or a frame as the cell value', async () => {
    const cell = '<table:table-cell office:value-type="string"><text:p>real</text:p><office:annotation><dc:creator>me</dc:creator><text:p>note</text:p></office:annotation></table:table-cell>';
    const r = await importFods(one(cell));
    expect(r.wb.sheets[0]?.cells['0']?.['0']?.v).toBe('real');
  });
});

describe('FodsMapper.import: LibreOffice artefacts', () => {
  it('does not read the cache sheet of a reference to another workbook (style ta_extref) as a sheet', async () => {
    const cache = "<table:table table:name=\"'file:///other.xlsx'#Sheet1\" table:style-name=\"ta_extref\"><table:table-source xlink:type=\"simple\" xlink:href=\"/other.xlsx\" table:table-name=\"Sheet1\"/>" + row(flt(7)) + '</table:table>';
    const r = await importFods({ body: table('Data', row(flt(1))) + cache });
    expect(r.wb.sheets.map((s) => s.name)).toEqual(['Data']);
    expect(r.findings).toEqual([{ feature: 'other', count: 1, detail: 'external-link' }]);
  });

  it('reads a number that has a boolean format as a boolean (LibreOffice reads a FALSE() result as 0)', async () => {
    const auto = '<number:boolean-style style:name="N99"><number:boolean/></number:boolean-style><style:style style:name="ce1" style:family="table-cell" style:parent-style-name="Default" style:data-style-name="N99"/>';
    const r = await importFods({ body: table('Data', row(formula('FALSE()', 0, ' table:style-name="ce1"') + formula('TRUE()', 1, ' table:style-name="ce1"') + flt(0))), auto });
    expect(r.wb.sheets[0]?.cells['0']).toEqual({ '0': { v: false, f: 'FALSE()' }, '1': { v: true, f: 'TRUE()' }, '2': { v: 0 } });
    expect(r.wb.styles).toEqual({});
  });
});

describe('FodsMapper.import: formulas', () => {
  it('keeps the A1 formula and the cached value', async () => {
    const r = await importFods(one(flt(2) + formula('[.A1]*2', 4) + formula('SUM([.A1:.B1])', 6) + formula("[$'My Sheet'.A1]+[$'O''Neil'.A1]", 30)));
    const c = r.wb.sheets[0]?.cells['0'] ?? {};
    expect(c['1']).toEqual({ v: 4, f: 'A1*2' });
    expect(c['2']).toEqual({ v: 6, f: 'SUM(A1:B1)' });
    expect(c['3']).toEqual({ v: 30, f: "'My Sheet'!A1+'O''Neil'!A1" });
    expect(r.findings).toEqual([]);
  });

  it('converts COM.MICROSOFT. functions on the known list', async () => {
    const r = await importFods(one(formula('COM.MICROSOFT.IFS([.A1]&gt;1;1;2)', 1)));
    expect(r.wb.sheets[0]?.cells['0']?.['0']).toEqual({ v: 1, f: 'IFS(A1>1,1,2)' });
    expect(r.findings).toEqual([]);
  });

  it.each([
    ['formula-3d-ref', 'SUM([$Data.A1:$Second.A1])'],
    ['formula-operator', 'SUM(([.A1:.A2]~[.B1:.B2]))'],
    ['formula-function', 'ORG.OPENOFFICE.EASTERSUNDAY(2020)'],
    ['external-link', "['file:///C:/other.ods'#$Sheet1.A1]+1"],
    ['formula-reference', 'SUM(table1[col])'],
  ])('a formula that causes %s is dropped, its cached value is kept, and it is reported', async (id, f) => {
    const r = await importFods(one(formula(f, 9)));
    expect(r.wb.sheets[0]?.cells['0']?.['0']).toEqual({ v: 9 });
    expect(r.findings).toEqual([{ feature: 'other', count: 1, detail: id }]);
  });

  it('drops a formula in another namespace and reports formula-syntax', async () => {
    const r = await importFods(one('<table:table-cell table:formula="oooc:=A1+1" office:value-type="float" office:value="3"><text:p>3</text:p></table:table-cell>'));
    expect(r.wb.sheets[0]?.cells['0']?.['0']).toEqual({ v: 3 });
    expect(r.findings).toEqual([{ feature: 'other', count: 1, detail: 'formula-syntax' }]);
  });

  it('counts each formula with a finding', async () => {
    const r = await importFods(one(formula('ORG.OPENOFFICE.X(1)', 1) + formula('ORG.OPENOFFICE.Y(1)', 1)));
    expect(r.findings).toEqual([{ feature: 'other', count: 2, detail: 'formula-function' }]);
  });
});

describe('FodsMapper.import: cell styles', () => {
  const auto =
    '<number:number-style style:name="N10"><number:number number:decimal-places="2" number:min-integer-digits="1" number:grouping="true"/></number:number-style>' +
    '<style:style style:name="ceHead" style:family="table-cell" style:parent-style-name="Default"><style:table-cell-properties fo:background-color="#ffff99" style:vertical-align="middle" fo:border-top="1.76pt solid #000000" fo:border-bottom="0.74pt dashed #0000ff" fo:border-left="0.74pt dotted #00aa00" fo:border-right="2.49pt solid #112233"/><style:paragraph-properties fo:text-align="center"/><style:text-properties fo:font-weight="bold" fo:color="#CC0000" style:font-name="DejaVu Serif" fo:font-size="12pt" fo:font-style="italic" style:text-underline-style="solid" style:text-line-through-style="solid"/></style:style>' +
    '<style:style style:name="ceWrap" style:family="table-cell" style:parent-style-name="Default"><style:table-cell-properties fo:wrap-option="wrap" style:vertical-align="top" fo:border="0.74pt double #000000"/><style:paragraph-properties fo:text-align="end"/></style:style>' +
    '<style:style style:name="ceNum" style:family="table-cell" style:parent-style-name="Default" style:data-style-name="N10"/>' +
    '<style:style style:name="ceSame" style:family="table-cell" style:parent-style-name="Default"><style:text-properties style:font-name="Arial" fo:font-size="10pt" fo:font-weight="normal" fo:font-style="normal"/></style:style>' +
    '<style:style style:name="ceNum2" style:family="table-cell" style:parent-style-name="Default" style:data-style-name="N10"/>';

  it('maps background, borders, alignment, wrap and every text property', async () => {
    const r = await importFods({ body: table('Data', row(str('a', ' table:style-name="ceHead"') + str('b', ' table:style-name="ceWrap"'))), auto });
    const c = r.wb.sheets[0]?.cells['0'] ?? {};
    expect(styleOf(r.wb, c['0'])).toEqual({
      font: { family: 'DejaVu Serif', size: 12, bold: true, italic: true, underline: true, strike: true, color: '#cc0000' },
      fill: { color: '#ffff99' },
      border: { top: { style: 'medium', color: '#000000' }, right: { style: 'thick', color: '#112233' }, bottom: { style: 'dashed', color: '#0000ff' }, left: { style: 'dotted', color: '#00aa00' } },
      align: { h: 'center', v: 'middle' },
    });
    expect(styleOf(r.wb, c['1'])).toEqual({
      border: { top: { style: 'double', color: '#000000' }, right: { style: 'double', color: '#000000' }, bottom: { style: 'double', color: '#000000' }, left: { style: 'double', color: '#000000' } },
      align: { h: 'right', v: 'top', wrap: true },
    });
  });

  it('maps a number format to an Excel code', async () => {
    const r = await importFods({ body: table('Data', row(flt(1234.5, ' table:style-name="ceNum"'))), auto });
    expect(styleOf(r.wb, cellAt(sheet0(r.wb), 0, 0))).toEqual({ numFmt: '#,##0.00' });
  });

  it('omits what equals the default style, and gives no style to a cell that adds nothing', async () => {
    const r = await importFods({ body: table('Data', row(str('a', ' table:style-name="ceSame"') + str('b', ' table:style-name="Default"') + str('c'))), auto });
    const c = r.wb.sheets[0]?.cells['0'] ?? {};
    expect(c['0']).toEqual({ v: 'a' });
    expect(c['1']).toEqual({ v: 'b' });
    expect(r.wb.styles).toEqual({});
  });

  it('defines one style per distinct content, shared by every cell that uses it', async () => {
    const r = await importFods({ body: table('Data', row(flt(1, ' table:style-name="ceNum"') + flt(2, ' table:style-name="ceNum2"') + flt(3, ' table:style-name="ceNum"'))), auto });
    const c = r.wb.sheets[0]?.cells['0'] ?? {};
    expect(c['0']?.s).toBeDefined();
    expect(c['1']?.s).toBe(c['0']?.s);
    expect(c['2']?.s).toBe(c['0']?.s);
    expect(Object.keys(r.wb.styles)).toHaveLength(1);
    for (const id of Object.keys(r.wb.styles)) expect(id).toMatch(/^[A-Za-z0-9_-]{22}$/);
  });

  it('keeps an empty cell that only has a style, but not a large repeated block of them', async () => {
    const body = table('Data', row(empty(' table:style-name="ceHead"') + empty(' table:style-name="ceHead" table:number-columns-repeated="5000"')));
    const r = await importFods({ body, auto });
    expect(Object.keys(r.wb.sheets[0]?.cells['0'] ?? {})).toEqual(['0']);
    expect(styleOf(r.wb, cellAt(sheet0(r.wb), 0, 0))?.fill).toEqual({ color: '#ffff99' });
  });

  it('does not keep an empty cell that only has the style of its column (column formatting)', async () => {
    const body = table('Data', '<table:table-column table:default-cell-style-name="ceHead"/>' + row(flt(1)) + row(empty(' table:style-name="ceHead"')) + row(empty()) + row(empty(' table:style-name="ceWrap"')));
    const r = await importFods({ body, auto });
    expect(Object.keys(r.wb.sheets[0]?.cells ?? {})).toEqual(['0', '3']); // the value cell, and the cell with a style of its own
  });

  it('gives a cell without a style the default style of its column', async () => {
    const body = table('Data', '<table:table-column table:default-cell-style-name="ceNum"/>' + row(flt(5)));
    const r = await importFods({ body, auto });
    expect(styleOf(r.wb, cellAt(sheet0(r.wb), 0, 0))?.numFmt).toBe('#,##0.00');
  });

  it('ignores the fo:wrap-option of LibreOffice\'s default cell style, which Excel does not show as wrapped text', async () => {
    const styles = '<style:style style:name="Default" style:family="table-cell"/>';
    const a = '<style:style style:name="ceW" style:family="table-cell" style:parent-style-name="Default"><style:table-cell-properties fo:wrap-option="wrap"/></style:style><style:style style:name="ceN" style:family="table-cell" style:parent-style-name="Default"><style:text-properties fo:font-weight="bold"/></style:style>';
    const body = table('Data', row(str('a', ' table:style-name="ceW"') + str('b', ' table:style-name="ceN"')));
    const r = await importFods({ body, auto: a, styles, defaultCell: '<style:table-cell-properties fo:wrap-option="wrap"/>' });
    const c = sheet0(r.wb).cells['0'] ?? {};
    expect(styleOf(r.wb, c['0'])).toEqual({ align: { wrap: true } }); // a cell style that asks for wrapping
    expect(styleOf(r.wb, c['1'])).toEqual({ font: { bold: true } }); // the default style's wrap-option is not inherited
  });

  it('a style that names its font with style:font-name replaces the fo:font-family it inherits', async () => {
    const styles = '<style:style style:name="Default" style:family="table-cell"><style:text-properties style:font-name="Arial" fo:font-family="Arial"/></style:style>';
    const a = '<style:style style:name="ceSerif" style:family="table-cell" style:parent-style-name="Default"><style:text-properties style:font-name="DejaVu Serif" fo:font-size="12pt"/></style:style>';
    const r = await importFods({ body: table('Data', row(str('a', ' table:style-name="ceSerif"'))), auto: a, styles });
    expect(styleOf(r.wb, cellAt(sheet0(r.wb), 0, 0))).toEqual({ font: { family: 'DejaVu Serif', size: 12 } });
  });

  it('a border shorthand replaces the sides it inherits, and the default style is the baseline for wrap, alignment and borders', async () => {
    const styles =
      '<style:style style:name="Default" style:family="table-cell"><style:table-cell-properties fo:wrap-option="wrap" fo:border-top="0.74pt solid #ff0000" style:vertical-align="top"/></style:style>';
    const a =
      '<style:style style:name="ceA" style:family="table-cell" style:parent-style-name="Default"><style:table-cell-properties fo:border="none"/></style:style>' +
      '<style:style style:name="ceB" style:family="table-cell" style:parent-style-name="Default"><style:table-cell-properties fo:wrap-option="no-wrap" style:vertical-align="bottom"/></style:style>' +
      '<style:style style:name="ceC" style:family="table-cell" style:parent-style-name="Default"/>';
    const r = await importFods({ body: table('Data', row(str('a', ' table:style-name="ceA"') + str('b', ' table:style-name="ceB"') + str('c', ' table:style-name="ceC"'))), auto: a, styles });
    const c = sheet0(r.wb).cells['0'] ?? {};
    expect(styleOf(r.wb, c['0'])).toBeUndefined(); // no border at all is "no border" in the model, which is the same as no style
    expect(styleOf(r.wb, c['1'])).toEqual({ align: { v: 'bottom', wrap: false } });
    expect(c['2']).toEqual({ v: 'c' });
  });

  it('drops a font family that the schema would reject', async () => {
    const a = '<style:style style:name="ceBad" style:family="table-cell" style:parent-style-name="Default"><style:text-properties fo:font-family="&quot;Bad&lt;Font&quot;" fo:font-weight="bold"/></style:style>';
    const r = await importFods({ body: table('Data', row(str('a', ' table:style-name="ceBad"'))), auto: a });
    expect(styleOf(r.wb, cellAt(sheet0(r.wb), 0, 0))).toEqual({ font: { bold: true } });
  });
});

describe('FodsMapper.import: merges and frozen panes', () => {
  it('turns number-columns-spanned and number-rows-spanned into merges and ignores covered cells', async () => {
    const rows =
      row(str('across', ' table:number-columns-spanned="3" table:number-rows-spanned="1"') + '<table:covered-table-cell table:number-columns-repeated="2"/>' + str('down', ' table:number-columns-spanned="1" table:number-rows-spanned="2"')) +
      row(str('below') + empty(' table:number-columns-repeated="2"') + '<table:covered-table-cell/>');
    const r = await importFods({ body: table('Data', rows) });
    const s = r.wb.sheets[0];
    expect(s?.merges).toEqual([
      { r0: 0, c0: 0, r1: 0, c1: 2 },
      { r0: 0, c0: 3, r1: 1, c1: 3 },
    ]);
    expect(cellAt(sheet0(r.wb), 0, 1)).toBeUndefined();
    expect(cellAt(sheet0(r.wb), 1, 3)).toBeUndefined();
  });

  it('does not make a merge of a 1x1 span', async () => {
    const r = await importFods(one(str('a', ' table:number-columns-spanned="1" table:number-rows-spanned="1"')));
    expect(r.wb.sheets[0]?.merges).toEqual([]);
  });

  it('keeps the values that the covered cells of an array formula carry', async () => {
    const r = await importFods(one(formula('MMULT([.A1:.B2];[.A1:.B2])', 1, ' table:number-matrix-columns-spanned="2" table:number-matrix-rows-spanned="1"') + '<table:covered-table-cell office:value-type="float" office:value="2"><text:p>2</text:p></table:covered-table-cell>'));
    expect(r.wb.sheets[0]?.cells['0']).toEqual({ '0': { v: 1 }, '1': { v: 2 } });
    expect(r.findings).toEqual([{ feature: 'other', count: 1, detail: 'array-formula' }]);
  });

  const settings = (name: string, items: Record<string, number>): string =>
    '<config:config-item-set config:name="ooo:view-settings"><config:config-item-map-indexed config:name="Views"><config:config-item-map-entry><config:config-item config:name="ViewId" config:type="string">view1</config:config-item><config:config-item-map-named config:name="Tables"><config:config-item-map-entry config:name="' +
    name +
    '">' +
    Object.entries(items)
      .map(([k, v]) => `<config:config-item config:name="${k}" config:type="int">${String(v)}</config:config-item>`)
      .join('') +
    '</config:config-item-map-entry></config:config-item-map-named></config:config-item-map-entry></config:config-item-map-indexed></config:config-item-set>';

  it('reads frozen panes from office:settings: split mode 2 and the split positions', async () => {
    const r = await importFods({ body: table('Data', row(str('a'))) + table('Other', row(str('b'))), settings: settings('Data', { HorizontalSplitMode: 2, VerticalSplitMode: 2, HorizontalSplitPosition: 1, VerticalSplitPosition: 2 }) });
    expect(r.wb.sheets[0]?.frozen).toEqual({ rows: 2, cols: 1 });
    expect(r.wb.sheets[1]?.frozen).toEqual({ rows: 0, cols: 0 });
  });

  it('ignores a split that is not fixed (mode 1 is a movable split, mode 0 none)', async () => {
    const r = await importFods({ body: table('Data', row(str('a'))), settings: settings('Data', { HorizontalSplitMode: 1, VerticalSplitMode: 0, HorizontalSplitPosition: 3, VerticalSplitPosition: 4 }) });
    expect(r.wb.sheets[0]?.frozen).toEqual({ rows: 0, cols: 0 });
  });

  it('freezes only columns or only rows', async () => {
    const r = await importFods({ body: table('Data', row(str('a'))), settings: settings('Data', { HorizontalSplitMode: 2, HorizontalSplitPosition: 3, VerticalSplitMode: 0 }) });
    expect(r.wb.sheets[0]?.frozen).toEqual({ rows: 0, cols: 3 });
  });
});

describe('FodsMapper.import: hardening', () => {
  it('rejects a DTD and entities', async () => {
    await expect(importFods('<?xml version="1.0"?><!DOCTYPE x [<!ENTITY e "boom">]><office:document/>')).rejects.toMatchObject({ code: 'CONVERSION_FAILED' });
  });

  it('rejects a text format', async () => {
    await expect(new FodsMapper().import({ format: 'docx', flatXmlPath: 'x', assetDir: 'x', limits: {} as never, lo: {} as never })).rejects.toMatchObject({ code: 'CONVERSION_FAILED' });
  });

  it('rejects a flat XML larger than the limit', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'fods-big-'));
    const flatXmlPath = join(dir, 'a.fods');
    writeFileSync(flatXmlPath, fods(one(str('a'))));
    await expect(new FodsMapper().import({ format: 'ods', flatXmlPath, assetDir: dir, limits: { soffice: '', timeoutMs: 1, maxFlatXmlBytes: 100, maxFileBytes: 1 }, lo: {} as never })).rejects.toMatchObject({ code: 'DOCUMENT_TOO_LARGE' });
  });

  it('refuses a file with more than 1024 sheets', async () => {
    const body = Array.from({ length: 1025 }, (_, i) => table(`S${String(i)}`, row(str('a')))).join('');
    await expect(importFods({ body })).rejects.toMatchObject({ code: 'DOCUMENT_TOO_LARGE' });
    const ok = Array.from({ length: 1024 }, (_, i) => table(`S${String(i)}`, row(str('a')))).join('');
    expect((await importFods({ body: ok })).wb.sheets).toHaveLength(1024);
  });

  it('refuses more than 2,000,000 populated cells, before it builds them', async () => {
    const rows = row(flt(1, ' table:number-columns-repeated="2000"'), ' table:number-rows-repeated="1001"');
    await expect(importFods({ body: table('Data', rows) })).rejects.toMatchObject({ code: 'DOCUMENT_TOO_LARGE' });
  });

  it('keeps __proto__ and similar names as ordinary sheet names and does not pollute anything', async () => {
    const r = await importFods({ body: table('__proto__', row(str('a'))) + table('constructor', row(str('b'))) });
    expect(r.wb.sheets.map((s) => s.name)).toEqual(['__proto__', 'constructor']);
    expect(({} as Record<string, unknown>)['a']).toBeUndefined();
  });
});

describe('FodsMapper.export: structure', () => {
  const wb = (): Workbook =>
    workbook(
      {
        cells: { '0': { '0': { v: 'a & b < c', s: 'st1' }, '2': { v: 7, f: 'A1' } }, '5': { '1': { v: true }, '3': { v: { e: '#DIV/0!' } } } },
        colWidths: { '0': 85, '1': 85, '4': 40 },
        rowHeights: { '0': 22.75, '7': 30 },
        merges: [{ r0: 2, c0: 0, r1: 3, c1: 1 }],
      },
      { st1: { font: { bold: true } } },
    );

  it('writes a document with the spreadsheet MIME type, ODF 1.3 and the namespaces it uses', async () => {
    const xml = await exportFods(wb());
    expect(xml).toMatch(/^<\?xml version="1.0" encoding="UTF-8"\?>/);
    expect(xml).toContain('office:mimetype="application/vnd.oasis.opendocument.spreadsheet"');
    expect(xml).toContain('office:version="1.3"');
    expect(xml).toContain('<table:table table:name="Data">');
  });

  it('compresses empty rows and columns with number-rows-repeated and number-columns-repeated', async () => {
    const xml = await exportFods(wb());
    // Columns: 85 pt (A,B), default (C,D), 40 pt (E), then the 21 default columns up to colCount 26.
    expect(xml).toContain('<table:table-column table:style-name="co1" table:number-columns-repeated="2"/><table:table-column table:number-columns-repeated="2"/><table:table-column table:style-name="co2"/><table:table-column table:number-columns-repeated="21"/>');
    // Rows 8..999 are one repeated empty row of colCount cells.
    expect(xml).toContain('<table:table-row table:number-rows-repeated="992"><table:table-cell table:number-columns-repeated="26"/></table:table-row>');
    expect(xml.match(/<table:table-row/g)?.length).toBeLessThan(12);
  });

  it('writes column widths and row heights as styles in cm', async () => {
    const xml = await exportFods(wb());
    expect(xml).toContain('style:column-width="2.9986cm"'); // 85 pt = 2.9986 cm, to 4 decimals
    expect(xml).toMatch(/style:row-height="0\.8\d*cm" style:use-optimal-row-height="false"/);
  });

  it('writes cell text as String(v), escaped, and every value type', async () => {
    const xml = await exportFods(wb());
    expect(xml).toContain('<text:p>a &amp; b &lt; c</text:p>');
    expect(xml).toContain('office:value-type="float" office:value="7"');
    expect(xml).toContain('table:formula="of:=[.A1]"');
    expect(xml).toContain('office:value-type="boolean" office:boolean-value="true"');
    expect(xml).toContain('calcext:value-type="error"');
    expect(xml).toContain('table:formula="of:=#DIV/0!"');
  });

  it('writes a merge as number-*-spanned and covered cells', async () => {
    const xml = await exportFods(wb());
    expect(xml).toContain('table:number-columns-spanned="2" table:number-rows-spanned="2"');
    expect(xml.match(/<table:covered-table-cell table:number-columns-repeated="2"\/>/g)).toHaveLength(1);
    expect(xml.match(/<table:covered-table-cell/g)?.length).toBe(2); // row 3: both cells covered; row 2: the covered cell after the span
  });

  it('writes the cached value next to a formula and the formula in ODF syntax', async () => {
    const xml = await exportFods(workbook({ cells: { '0': { '0': { v: 3, f: "SUM(B1:C1)+'My Sheet'!A1+IFS(A2>1,1,2)" } } } }));
    expect(xml).toContain('table:formula="of:=SUM([.B1:.C1])+[$\'My Sheet\'.A1]+COM.MICROSOFT.IFS([.A2]&gt;1;1;2)"');
  });

  it('writes a string with leading, trailing and repeated spaces, a tab and a line break', async () => {
    const xml = await exportFods(workbook({ cells: { '0': { '0': { v: '  a   b \tc\nd ' } } } }));
    expect(xml).toContain('<text:p><text:s text:c="2"/>a <text:s text:c="2"/>b <text:tab/>c</text:p><text:p>d<text:s/></text:p>');
  });

  it('strips characters XML cannot hold', async () => {
    const xml = await exportFods(workbook({ name: 'A\u0001B', cells: { '0': { '0': { v: 'x\u0002y' } } } }));
    expect(xml).toContain('table:name="AB"');
    expect(xml).toContain('<text:p>xy</text:p>');
  });

  it('removes a formula that cannot be adjusted (a bracket or a 3-D reference) and writes its value', async () => {
    const xml = await exportFods(workbook({ cells: { '0': { '0': { v: 1, f: 'SUM(Sheet1:Sheet3!A1)' }, '1': { v: 2, f: 'Table1[Col]' } } } }));
    expect(xml).not.toContain('table:formula');
    expect(xml).toContain('office:value="1"');
    expect(xml).toContain('office:value="2"');
  });

  it('writes a formula without a cached value', async () => {
    const xml = await exportFods(workbook({ cells: { '0': { '0': { f: 'A2+1' } } } }));
    expect(xml).toContain('<table:table-cell table:formula="of:=[.A2]+1"/>');
  });

  it('writes every sheet in the order of the model', async () => {
    const model = workbook();
    model.sheets.push({ ...sheet0(model), id: 'sheet2', name: 'Second', order: 'W' });
    const xml = await exportFods(model);
    expect(xml.indexOf('table:name="Data"')).toBeLessThan(xml.indexOf('table:name="Second"'));
  });
});

describe('FodsMapper.export: styles', () => {
  const style: Style = {
    font: { family: 'DejaVu Serif', size: 12, bold: true, italic: true, underline: true, strike: true, color: '#cc0000' },
    fill: { color: '#ffff99' },
    border: { top: { style: 'thin', color: '#000000' }, right: { style: 'medium', color: '#111111' }, bottom: { style: 'thick', color: '#222222' }, left: { style: 'dashed', color: '#333333' } },
    align: { h: 'center', v: 'middle', wrap: true },
    numFmt: '#,##0.00',
  };

  it('writes one table-cell style with every property, and the font face', async () => {
    const xml = await exportFods(workbook({ cells: { '0': { '0': { v: 1, s: 'st1' } } } }, { st1: style }));
    expect(xml).toContain('style:font-name="DejaVu Serif"');
    expect(xml).toContain('<style:font-face style:name="DejaVu Serif"');
    expect(xml).toContain('fo:font-size="12pt"');
    expect(xml).toContain('fo:font-weight="bold"');
    expect(xml).toContain('fo:font-style="italic"');
    expect(xml).toContain('style:text-underline-style="solid"');
    expect(xml).toContain('style:text-line-through-style="solid"');
    expect(xml).toContain('fo:color="#cc0000"');
    expect(xml).toContain('fo:background-color="#ffff99"');
    expect(xml).toContain('fo:border-top="0.74pt solid #000000"');
    expect(xml).toContain('fo:border-right="1.76pt solid #111111"');
    expect(xml).toContain('fo:border-bottom="2.49pt solid #222222"');
    expect(xml).toContain('fo:border-left="0.74pt dashed #333333"');
    expect(xml).toContain('fo:wrap-option="wrap"');
    expect(xml).toContain('style:vertical-align="middle"');
    expect(xml).toContain('style:text-align-source="fix"');
    expect(xml).toContain('fo:text-align="center"');
    expect(xml).toContain('<number:number-style style:name="N1"><number:number number:decimal-places="2" number:min-integer-digits="1" number:grouping="true"/></number:number-style>');
  });

  it('reuses one ODF style for every cell with the same style id', async () => {
    const xml = await exportFods(workbook({ cells: { '0': { '0': { v: 1, s: 'st1' }, '1': { v: 2, s: 'st1' } } } }, { st1: { font: { bold: true } } }));
    expect(xml.match(/<style:style style:name="ce1"/g)).toHaveLength(1);
    expect(xml.match(/table:style-name="ce1"/g)).toHaveLength(2);
  });

  it('writes a cell that only has a style', async () => {
    const xml = await exportFods(workbook({ cells: { '0': { '0': { s: 'st1' } } } }, { st1: { fill: { color: '#ff0000' } } }));
    expect(xml).toContain('<table:table-cell table:style-name="ce1"/>');
  });

  it('does not write a number format it cannot map', async () => {
    const xml = await exportFods(workbook({ cells: { '0': { '0': { v: 1, s: 'st1' } } } }, { st1: { numFmt: '[Red]0.00;(0.00)' } }));
    expect(xml).not.toContain('data-style-name');
  });
});

describe('FodsMapper.export: frozen panes and validation', () => {
  it('writes frozen panes into office:settings: split mode 2 and the split positions', async () => {
    const xml = await exportFods(workbook({ frozen: { rows: 2, cols: 1 } }));
    expect(xml).toContain('<config:config-item-map-entry config:name="Data">');
    expect(xml).toContain('<config:config-item config:name="HorizontalSplitMode" config:type="short">2</config:config-item>');
    expect(xml).toContain('<config:config-item config:name="VerticalSplitMode" config:type="short">2</config:config-item>');
    expect(xml).toContain('<config:config-item config:name="HorizontalSplitPosition" config:type="int">1</config:config-item>');
    expect(xml).toContain('<config:config-item config:name="VerticalSplitPosition" config:type="int">2</config:config-item>');
  });

  it('writes no settings when nothing is frozen', async () => {
    expect(await exportFods(workbook())).not.toContain('office:settings');
  });

  it('rejects a model that is not a valid workbook, and a text kind', async () => {
    await expect(exportFods({ sheets: [], styles: {} })).rejects.toMatchObject({ code: 'DOCUMENT_FAULTED' });
    await expect(new FodsMapper().export({ kind: 'text', format: 'docx', model: {}, flatXmlPath: 'x', assetDir: 'x', limits: {} as never, lo: {} as never })).rejects.toMatchObject({ code: 'CONVERSION_FAILED' });
  });
});

describe('FodsMapper: export then import gives the same workbook', () => {
  it('round-trips every §14.6 content row through the flat XML (no LibreOffice)', async () => {
    const model = workbook(
      {
        cells: {
          '0': { '0': { v: 'Name', s: 'head' }, '1': { v: 'Qty', s: 'head' }, '2': { v: 'multi\nline  text\t!', s: 'wrap' } },
          '1': { '0': { v: 3.5 }, '1': { v: 10, s: 'num' }, '2': { v: true }, '3': { v: 45366, s: 'date' }, '4': { v: 0.5625, s: 'time' }, '5': { v: 0.255, s: 'pct' } },
          '2': { '0': { v: 13, f: 'SUM(A2:B2)' }, '1': { v: 14, f: "Second!A1*2" }, '2': { v: 'x', f: 'IF(A2>1,"a;b","c")' }, '3': { v: 4, f: 'STDEV.S(A2:B2)' }, '4': { v: { e: '#DIV/0!' }, f: '1/0' } },
          '3': { '0': { s: 'fill' } },
        },
        colWidths: { '0': 85, '2': 120.25 },
        rowHeights: { '0': 22.75 },
        merges: [{ r0: 5, c0: 0, r1: 5, c1: 2 }, { r0: 5, c0: 4, r1: 6, c1: 4 }],
        frozen: { rows: 1, cols: 1 },
      },
      {
        head: { font: { bold: true, color: '#cc0000' }, fill: { color: '#ffff99' }, border: { top: { style: 'thin', color: '#000000' }, bottom: { style: 'medium', color: '#000000' } }, align: { h: 'center', v: 'middle' } },
        wrap: { align: { wrap: true, v: 'top', h: 'justify' }, font: { family: 'DejaVu Serif', size: 12, italic: true, underline: true, strike: true } },
        num: { numFmt: '#,##0.00' },
        date: { numFmt: 'yyyy-mm-dd' },
        time: { numFmt: 'hh:mm:ss' },
        pct: { numFmt: '0.0%' },
        fill: { fill: { color: '#e6f0ff' } },
      },
    );
    const xml = await exportFods(model);
    const back = await importFods(xml);
    expect(back.findings).toEqual([]);
    const a = normalise(model);
    const b = normalise(back.wb);
    // The importer gives the sheet a fresh id and order key; everything else must match.
    expect((b as { sheets: unknown[] }).sheets).toEqual((a as { sheets: unknown[] }).sheets);
    expect((b as { styles: string[] }).styles).toEqual((a as { styles: string[] }).styles);
  });
});

