// Number formats of the FodsMapper (LLD Part 2 §14.6: "style:data-style-name → a number:* style → an Excel format code"),
// tested through the mapper's import and export, since the converters are internal.
import { describe, expect, it } from 'vitest';
import { exportFods, flt, importFods, row, sheet0, styleOf, table, workbook } from './fods-helpers.js';

/** Imports one cell that uses the data style `inner` (the children of a `number:*-style` element). */
async function readFormat(root: string, inner: string, attrs = ''): Promise<{ numFmt: string | undefined; findings: string[] }> {
  const auto =
    `<number:${root} style:name="N1"${attrs}>${inner}</number:${root}>` +
    '<style:style style:name="ce1" style:family="table-cell" style:parent-style-name="Default" style:data-style-name="N1"/>';
  const r = await importFods({ body: table('Data', row(flt(1, ' table:style-name="ce1"'))), auto });
  const cell = sheet0(r.wb).cells['0']?.['0'];
  return { numFmt: styleOf(r.wb, cell)?.numFmt, findings: r.findings.map((f) => f.detail ?? f.feature) };
}

describe('FodsMapper.import: ODF data style to Excel format code', () => {
  const num = (a: string): string => `<number:number ${a}/>`;
  const cases: Array<[name: string, root: string, inner: string, code: string]> = [
    ['integer', 'number-style', num('number:decimal-places="0" number:min-integer-digits="1"'), '0'],
    ['two decimals', 'number-style', num('number:decimal-places="2" number:min-integer-digits="1"'), '0.00'],
    ['grouping', 'number-style', num('number:decimal-places="2" number:min-integer-digits="1" number:grouping="true"'), '#,##0.00'],
    ['zero-padded integer', 'number-style', num('number:decimal-places="0" number:min-integer-digits="5"'), '00000'],
    ['optional decimals', 'number-style', num('number:decimal-places="2" number:min-decimal-places="1" number:min-integer-digits="1"'), '0.0#'],
    ['thousands scale', 'number-style', num('number:decimal-places="1" number:min-integer-digits="1" number:display-factor="1000"'), '0.0,'],
    ['percentage', 'percentage-style', `${num('number:decimal-places="1" number:min-integer-digits="1"')}<number:text>%</number:text>`, '0.0%'],
    ['literal text', 'number-style', `${num('number:decimal-places="0" number:min-integer-digits="1"')}<number:text> kg</number:text>`, '0 "kg"'],
    ['literal before', 'number-style', `<number:text>Total: </number:text>${num('number:decimal-places="2" number:min-integer-digits="1"')}`, '"Total": 0.00'],
    ['scientific', 'number-style', '<number:scientific-number number:decimal-places="2" number:min-integer-digits="1" number:min-exponent-digits="2" number:forced-exponent-sign="true"/>', '0.00E+00'],
    ['currency with a locale', 'currency-style', `<number:currency-symbol number:language="en" number:country="US">$</number:currency-symbol>${num('number:decimal-places="2" number:min-integer-digits="1" number:grouping="true"')}`, '[$$-409]#,##0.00'],
    ['currency after the number', 'currency-style', `${num('number:decimal-places="2" number:min-integer-digits="1" number:grouping="true"')}<number:text> </number:text><number:currency-symbol number:language="de" number:country="DE">€</number:currency-symbol>`, '#,##0.00 [$€-407]'],
    ['currency without a locale', 'currency-style', `<number:currency-symbol>kr</number:currency-symbol>${num('number:decimal-places="0" number:min-integer-digits="1"')}`, '[$kr]0'],
    ['fraction', 'number-style', '<number:fraction number:min-integer-digits="1" number:min-numerator-digits="1" number:min-denominator-digits="1"/>', '# ?/?'],
    ['fixed denominator', 'number-style', '<number:fraction number:min-integer-digits="0" number:min-numerator-digits="1" number:denominator-value="16"/>', '?/16'],
    ['date yyyy-mm-dd', 'date-style', '<number:year number:style="long"/><number:text>-</number:text><number:month number:style="long"/><number:text>-</number:text><number:day number:style="long"/>', 'yyyy-mm-dd'],
    ['date d/m/yy', 'date-style', '<number:day/><number:text>/</number:text><number:month/><number:text>/</number:text><number:year/>', 'd/m/yy'],
    ['textual month', 'date-style', '<number:month number:textual="true"/><number:text> </number:text><number:day/><number:text>, </number:text><number:year number:style="long"/>', 'mmm d"," yyyy'],
    ['long textual month and weekday', 'date-style', '<number:day-of-week number:style="long"/><number:text> </number:text><number:month number:textual="true" number:style="long"/>', 'dddd mmmm'],
    ['time', 'time-style', '<number:hours number:style="long"/><number:text>:</number:text><number:minutes number:style="long"/><number:text>:</number:text><number:seconds number:style="long"/>', 'hh:mm:ss'],
    ['12-hour time', 'time-style', '<number:hours/><number:text>:</number:text><number:minutes number:style="long"/><number:text> </number:text><number:am-pm/>', 'h:mm AM/PM'],
    ['elapsed hours', 'time-style', '<number:hours number:truncate-on-overflow="false"/><number:text>:</number:text><number:minutes number:style="long"/>', '[h]:mm'],
    ['fractional seconds', 'time-style', '<number:minutes number:style="long"/><number:text>:</number:text><number:seconds number:style="long" number:decimal-places="2"/>', 'mm:ss.00'],
    ['date and time', 'date-style', '<number:year number:style="long"/><number:text>-</number:text><number:month number:style="long"/><number:text>-</number:text><number:day number:style="long"/><number:text> </number:text><number:hours number:style="long"/><number:text>:</number:text><number:minutes number:style="long"/>', 'yyyy-mm-dd hh:mm'],
    ['text', 'text-style', '<number:text-content/>', '@'],
  ];
  it.each(cases)('%s', async (_name, root, inner, code) => {
    expect(await readFormat(root, inner)).toEqual({ numFmt: code, findings: [] });
  });

  it('gives no format for "General" (a number with no decimal places) and for a boolean style', async () => {
    expect(await readFormat('number-style', '<number:number number:min-integer-digits="1"/>')).toEqual({ numFmt: undefined, findings: [] });
    expect(await readFormat('boolean-style', '<number:boolean/>')).toEqual({ numFmt: undefined, findings: [] });
  });

  it.each([
    ['a condition (style:map)', 'number-style', `${'<number:number number:decimal-places="2" number:min-integer-digits="1"/>'}<style:map style:condition="value()&gt;=0" style:apply-style-name="N2"/>`],
    ['a colour', 'number-style', '<style:text-properties fo:color="#ff0000"/><number:number number:decimal-places="2" number:min-integer-digits="1"/>'],
    ['a week number', 'date-style', '<number:week-of-year/>'],
    ['a quarter', 'date-style', '<number:quarter/>'],
    ['a decimal replacement', 'number-style', '<number:number number:decimal-places="2" number:min-integer-digits="1" number:decimal-replacement="-"/>'],
    ['a fill character', 'number-style', '<number:fill-character> </number:fill-character><number:number number:decimal-places="0" number:min-integer-digits="1"/>'],
    ['a display factor that is not a power of 1000', 'number-style', '<number:number number:decimal-places="0" number:min-integer-digits="1" number:display-factor="100"/>'],
    ['a percentage style with no percent sign', 'percentage-style', '<number:number number:decimal-places="0" number:min-integer-digits="1"/>'],
  ])('reports number-format for %s and drops the format', async (_name, root, inner) => {
    expect(await readFormat(root, inner)).toEqual({ numFmt: undefined, findings: ['number-format'] });
  });

  it('reports a style that cannot be mapped once, however many cells use it', async () => {
    const auto =
      '<number:date-style style:name="N1"><number:week-of-year/></number:date-style><style:style style:name="ce1" style:family="table-cell" style:parent-style-name="Default" style:data-style-name="N1"/>';
    const r = await importFods({ body: table('Data', row(flt(1, ' table:style-name="ce1"') + flt(2, ' table:style-name="ce1"'))), auto });
    expect(r.findings).toEqual([{ feature: 'other', count: 1, detail: 'number-format' }]);
  });
});

describe('FodsMapper.export: Excel format code to ODF data style', () => {
  const style = async (numFmt: string): Promise<string> => exportFods(workbook({ cells: { '0': { '0': { v: 1, s: 'st' } } } }, { st: { numFmt } }));
  const dataStyle = (xml: string): string => /<number:[a-z-]+-style style:name="N1">.*?<\/number:[a-z-]+-style>/.exec(xml)?.[0] ?? '';

  it.each([
    ['0', '<number:number-style style:name="N1"><number:number number:decimal-places="0" number:min-integer-digits="1"/></number:number-style>'],
    ['#,##0.00', '<number:number-style style:name="N1"><number:number number:decimal-places="2" number:min-integer-digits="1" number:grouping="true"/></number:number-style>'],
    ['0.0%', '<number:percentage-style style:name="N1"><number:number number:decimal-places="1" number:min-integer-digits="1"/><number:text>%</number:text></number:percentage-style>'],
    ['0.00E+00', '<number:number-style style:name="N1"><number:scientific-number number:decimal-places="2" number:min-integer-digits="1" number:min-exponent-digits="2" number:forced-exponent-sign="true"/></number:number-style>'],
    ['[$$-409]#,##0.00', '<number:currency-style style:name="N1"><number:currency-symbol number:language="en" number:country="US">$</number:currency-symbol><number:number number:decimal-places="2" number:min-integer-digits="1" number:grouping="true"/></number:currency-style>'],
    ['yyyy-mm-dd', '<number:date-style style:name="N1"><number:year number:style="long"/><number:text>-</number:text><number:month number:style="long"/><number:text>-</number:text><number:day number:style="long"/></number:date-style>'],
    ['hh:mm:ss', '<number:time-style style:name="N1"><number:hours number:style="long"/><number:text>:</number:text><number:minutes number:style="long"/><number:text>:</number:text><number:seconds number:style="long"/></number:time-style>'],
    ['mmm d', '<number:date-style style:name="N1"><number:month number:textual="true"/><number:text> </number:text><number:day/></number:date-style>'],
    ['@', '<number:text-style style:name="N1"><number:text-content/></number:text-style>'],
    ['0 "kg"', '<number:number-style style:name="N1"><number:number number:decimal-places="0" number:min-integer-digits="1"/><number:text> kg</number:text></number:number-style>'],
  ])('%s', async (code, xml) => {
    expect(dataStyle(await style(code))).toBe(xml);
  });

  it('reads m as minutes right after hours or right before seconds, and as the month otherwise', async () => {
    expect(dataStyle(await style('h:mm'))).toContain('<number:hours/><number:text>:</number:text><number:minutes number:style="long"/>');
    expect(dataStyle(await style('mm:ss'))).toContain('<number:minutes number:style="long"/><number:text>:</number:text><number:seconds number:style="long"/>');
    expect(dataStyle(await style('mm/dd'))).toContain('<number:month number:style="long"/><number:text>/</number:text><number:day number:style="long"/>');
  });

  it.each(['General', '', '0.00;-0.00', '[Red]0.00', '[>100]0', '0.00_);(0.00)', 'yyyy 0.00', 'foo', 'yyyyy', '"unterminated', '[Color3]0', '0.0.0'])('writes no data style for %j', async (code) => {
    expect(await style(code)).not.toContain('data-style-name');
  });
});

describe('FodsMapper: number formats survive export and import', () => {
  const codes: Array<[code: string, back: string]> = [
    ['0', '0'],
    ['0.00', '0.00'],
    ['#,##0', '#,##0'],
    ['#,##0.00', '#,##0.00'],
    ['00000', '00000'],
    ['0.0#', '0.0#'],
    ['#.##', '#.##'],
    ['0.0,', '0.0,'],
    ['#,##0,,', '#,##0,,'],
    ['0%', '0%'],
    ['0.0%', '0.0%'],
    ['0.00E+00', '0.00E+00'],
    ['# ?/?', '# ?/?'],
    ['?/16', '?/16'],
    ['[$$-409]#,##0.00', '[$$-409]#,##0.00'],
    ['#,##0.00[$€-407]', '#,##0.00[$€-407]'],
    ['[$kr]0', '[$kr]0'],
    ['yyyy-mm-dd', 'yyyy-mm-dd'],
    ['yyyy\\-mm\\-dd', 'yyyy-mm-dd'],
    ['d/m/yy', 'd/m/yy'],
    ['dd/mm/yyyy', 'dd/mm/yyyy'],
    ['mmm d, yyyy', 'mmm d"," yyyy'],
    ['dddd, mmmm d', 'dddd"," mmmm d'],
    ['hh:mm:ss', 'hh:mm:ss'],
    ['h:mm AM/PM', 'h:mm AM/PM'],
    ['[h]:mm:ss', '[h]:mm:ss'],
    ['mm:ss.00', 'mm:ss.00'],
    ['yyyy-mm-dd hh:mm', 'yyyy-mm-dd hh:mm'],
    ['0 "kg"', '0 "kg"'],
    ['"Total: "0.00', '"Total": 0.00'],
    ['@', '@'],
  ];
  it.each(codes)('%s comes back as %s', async (code, back) => {
    const xml = await exportFods(workbook({ cells: { '0': { '0': { v: 1, s: 'st' } } } }, { st: { numFmt: code } }));
    const r = await importFods(xml);
    expect(r.findings).toEqual([]);
    expect(styleOf(r.wb, sheet0(r.wb).cells['0']?.['0'])?.numFmt).toBe(back);
  });
});
