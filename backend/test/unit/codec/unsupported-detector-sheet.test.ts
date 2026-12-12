// The sheet mode of the UnsupportedDetector (LLD Part 2 §14.7 "V2 sheet features"; §0 PO-15, PO-28, R-18, S-43, S-55).
import { describe, expect, it } from 'vitest';
import type { UnsupportedFeature, UnsupportedFinding } from '@open-docex/shared/protocol';
import { UnsupportedDetector, type FindingId } from '../../../src/codec/unsupported-detector.js';
import { flt, formula, importFods, row, str, table, type Fods } from './fods-helpers.js';
import { PNG_1x1 } from './fodt-helpers.js';

const other = (detail: string, count = 1): UnsupportedFinding => ({ feature: 'other', count, detail });
const known = (feature: UnsupportedFeature, detail: string, count = 1): UnsupportedFinding => ({ feature, count, detail });

const png = Buffer.from(PNG_1x1).toString('base64');
/** A sheet whose `table:table` has `extra` children after one plain row. */
const withExtra = (extra: string, over: Partial<Fods> = {}): Fods => ({ body: `<table:table table:name="Data">${row(str('x'))}${extra}</table:table>`, ...over });

interface Case {
  name: string;
  doc: Fods;
  expected: UnsupportedFinding[];
}

const cases: Case[] = [
  {
    name: 'conditional formatting (calcext:conditional-formats)',
    doc: withExtra('<calcext:conditional-formats><calcext:conditional-format calcext:target-range-address="Data.A1:Data.A3"><calcext:condition calcext:apply-style-name="ce1" calcext:value="&gt;1" calcext:base-cell-address="Data.A1"/></calcext:conditional-format></calcext:conditional-formats>'),
    expected: [known('conditional-formatting', 'calcext:conditional-formats')],
  },
  {
    name: 'conditional formatting (style:map in a cell style that a cell uses)',
    doc: {
      body: table('Data', row(str('x', ' table:style-name="ce1"'))),
      auto: '<style:style style:name="ce1" style:family="table-cell" style:parent-style-name="Default"><style:map style:condition="cell-content()&gt;1" style:apply-style-name="ce2"/></style:style>',
    },
    expected: [known('conditional-formatting', 'style:map')],
  },
  {
    name: 'a style:map in a cell style that no cell uses is not a finding',
    doc: {
      body: table('Data', row(str('x'))),
      auto: '<style:style style:name="ce1" style:family="table-cell" style:parent-style-name="Default"><style:map style:condition="cell-content()&gt;1" style:apply-style-name="ce2"/></style:style>',
    },
    expected: [],
  },
  {
    name: 'data validation',
    doc: withExtra('<table:content-validations><table:content-validation table:name="val1" table:condition="of:cell-content-is-whole-number()"><table:error-message table:display="true"/></table:content-validation></table:content-validations>'),
    expected: [known('data-validation', 'table:content-validation')],
  },
  { name: 'an empty list of validations is not a finding', doc: withExtra('<table:content-validations/>'), expected: [] },
  {
    name: 'a pivot table',
    doc: withExtra('<table:data-pilot-tables><table:data-pilot-table table:name="p" table:application-data="x"><table:source-cell-range table:cell-range-address="Data.A1:Data.B3"/></table:data-pilot-table></table:data-pilot-tables>'),
    expected: [known('pivot-tables', 'table:data-pilot-table')],
  },
  {
    name: 'named ranges and named expressions',
    doc: withExtra('<table:named-expressions><table:named-range table:name="R" table:cell-range-address="$Data.$A$1:.$A$3"/><table:named-expression table:name="E" table:expression="of:=1+1"/></table:named-expressions>'),
    expected: [other('named-ranges', 2)],
  },
  { name: 'an empty list of named expressions is not a finding', doc: withExtra('<table:named-expressions/>'), expected: [] },
  {
    name: 'an autofilter (a database range with a filter)',
    doc: withExtra('<table:database-ranges><table:database-range table:name="db" table:target-range-address="Data.A1:Data.C3" table:display-filter-buttons="true"><table:filter><table:filter-condition table:condition-source="self" table:field-number="0" table:value="1" table:operator="="/></table:filter></table:database-range></table:database-ranges>'),
    expected: [other('autofilter')],
  },
  {
    name: 'a database range without a filter is not a finding',
    doc: withExtra('<table:database-ranges><table:database-range table:name="db" table:target-range-address="Data.A1:Data.C3"/></table:database-ranges>'),
    expected: [],
  },
  {
    name: 'an array formula (table:number-matrix-*-spanned)',
    doc: { body: table('Data', row(formula('MMULT([.A1:.B2];[.A1:.B2])', 1, ' table:number-matrix-columns-spanned="2" table:number-matrix-rows-spanned="2"'))) },
    expected: [other('array-formula')],
  },
  { name: 'sheet protection', doc: { body: `<table:table table:name="Data" table:protected="true" table:protection-key="abc">${row(str('x'))}</table:table>` }, expected: [other('protection')] },
  { name: 'a sheet that is not protected', doc: { body: `<table:table table:name="Data" table:protected="false">${row(str('x'))}</table:table>` }, expected: [] },
  {
    name: 'hidden rows and columns (table:visibility other than visible)',
    doc: { body: `<table:table table:name="Data"><table:table-column table:visibility="collapse"/><table:table-column table:visibility="visible"/>${row(str('x'), ' table:visibility="collapse"')}${row(str('y'), ' table:visibility="filter"')}${row(str('z'), ' table:visibility="visible"')}</table:table>` },
    expected: [other('hidden-rows-cols', 3)],
  },
  {
    name: 'a hidden sheet (table:display="false" in the sheet style)',
    doc: {
      body: `<table:table table:name="Data" table:style-name="ta1">${row(str('x'))}</table:table><table:table table:name="Shown" table:style-name="ta2">${row(str('y'))}</table:table>`,
      auto: '<style:style style:name="ta1" style:family="table" style:master-page-name="Default"><style:table-properties table:display="false"/></style:style><style:style style:name="ta2" style:family="table"><style:table-properties table:display="true"/></style:style>',
    },
    expected: [other('hidden-sheet')],
  },
  { name: 'a linked sheet (table:table-source)', doc: withExtra('<table:table-source xlink:href="file:///C:/other.ods" table:filter-name="calc8" table:mode="copy-results-only"/>'), expected: [other('external-link')] },
  { name: 'a formula with a file reference', doc: { body: table('Data', row(formula("['file:///C:/other.ods'#$Sheet1.A1]+1", 3))) }, expected: [other('external-link')] },
  {
    name: 'rich text in a cell (a span inside the text)',
    doc: { body: table('Data', row('<table:table-cell office:value-type="string"><text:p>plain <text:span text:style-name="T1">bold</text:span> plain</text:p></table:table-cell>')) },
    expected: [other('rich-text-cell')],
  },
  {
    name: 'a number format that cannot be mapped',
    doc: {
      body: table('Data', row(flt(1, ' table:style-name="ce1"'))),
      auto: '<number:date-style style:name="N1"><number:week-of-year/></number:date-style><style:style style:name="ce1" style:family="table-cell" style:parent-style-name="Default" style:data-style-name="N1"/>',
    },
    expected: [other('number-format')],
  },
  { name: 'a function in a namespace', doc: { body: table('Data', row(formula('ORG.OPENOFFICE.EASTERSUNDAY(2020)', 1))) }, expected: [other('formula-function')] },
  { name: 'the union operator', doc: { body: table('Data', row(formula('SUM(([.A1:.A2]~[.B1:.B2]))', 1))) }, expected: [other('formula-operator')] },
  { name: 'a 3-D reference', doc: { body: table('Data', row(formula('SUM([$Data.A1:$Second.A1])', 1))) }, expected: [other('formula-3d-ref')] },
  { name: 'a structured reference (a formula the shifter cannot adjust)', doc: { body: table('Data', row(formula('SUM(table1[col])', 1))) }, expected: [other('formula-reference')] },
  {
    name: 'an image in table:shapes',
    doc: withExtra(`<table:shapes><draw:frame draw:name="img" svg:width="1cm" svg:height="1cm"><draw:image><office:binary-data>${png}</office:binary-data></draw:image></draw:frame></table:shapes>`),
    expected: [known('sheet-images', 'draw:frame')],
  },
  {
    name: 'an image anchored in a cell, and its alt text is not the cell value',
    doc: { body: table('Data', row(`<table:table-cell office:value-type="string"><text:p>cell</text:p><draw:frame draw:name="img"><draw:image><office:binary-data>${png}</office:binary-data></draw:image><svg:desc>alt</svg:desc></draw:frame></table:table-cell>`)) },
    expected: [known('sheet-images', 'draw:frame')],
  },
  {
    name: 'a linked image',
    doc: withExtra('<table:shapes><draw:frame draw:name="img"><draw:image xlink:href="http://127.0.0.1:9/never-fetched.png" xlink:type="simple"/></draw:frame></table:shapes>'),
    expected: [known('sheet-images', 'draw:frame')],
  },
  {
    name: 'a chart is a chart, not an image, even when the frame has a fallback image',
    doc: withExtra(`<table:shapes><draw:frame><draw:object><office:document office:mimetype="application/vnd.oasis.opendocument.chart"><chart/></office:document></draw:object><draw:image><office:binary-data>${png}</office:binary-data></draw:image></draw:frame></table:shapes>`),
    expected: [known('charts', 'draw:object')],
  },
  {
    name: 'a chart whose draw:object starts with an empty loext:p, as LibreOffice writes it',
    doc: withExtra('<table:shapes><draw:frame><draw:object><loext:p/><office:document office:mimetype="application/vnd.oasis.opendocument.chart"><chart/></office:document></draw:object></draw:frame></table:shapes>'),
    expected: [known('charts', 'draw:object')],
  },
  {
    name: 'a conditional format written as calcext:conditional-formats and as a conditional style counts once',
    doc: {
      body: table('Data', row(str('x', ' table:style-name="ce1"')), '<calcext:conditional-formats><calcext:conditional-format calcext:target-range-address="Data.A1:Data.A3"/></calcext:conditional-formats>'),
      auto: '<style:style style:name="ce1" style:family="table-cell" style:parent-style-name="Default"><style:map style:condition="cell-content()&gt;1" style:apply-style-name="ce2"/></style:style>',
    },
    expected: [known('conditional-formatting', 'calcext:conditional-formats')],
  },
  {
    name: 'a shape',
    doc: withExtra('<table:shapes><draw:custom-shape draw:name="s"><text:p>in a shape</text:p></draw:custom-shape></table:shapes>'),
    expected: [known('text-boxes', 'draw:custom-shape')],
  },
  {
    name: 'a comment (office:annotation) in a cell',
    doc: { body: table('Data', row('<table:table-cell office:value-type="string"><text:p>v</text:p><office:annotation><dc:creator>me</dc:creator><text:p>a note</text:p></office:annotation></table:table-cell>')) },
    expected: [known('comments', 'office:annotation')],
  },
  {
    name: 'form controls',
    doc: { body: `<office:forms><form:form form:name="f"><form:button form:name="b"/></form:form></office:forms>${table('Data', row(str('x')))}` },
    expected: [other('form-controls')],
  },
  {
    name: 'macros in office:scripts',
    doc: { head: '<office:scripts><office:script script:language="ooo:Basic"><ooo:libraries><ooo:library-embedded ooo:name="Standard"/></ooo:libraries></office:script></office:scripts>', body: table('Data', row(str('x'))) },
    expected: [other('macros')],
  },
  { name: 'an element that is neither mapped nor ignorable', doc: withExtra('<table:tracked-changes/>'), expected: [other('unknown-element')] },
  {
    name: 'a plain sheet, with the empty elements LibreOffice always writes, has no findings',
    doc: {
      head: '<office:scripts><office:script script:language="ooo:Basic"><ooo:libraries/></office:script></office:scripts>',
      body: `<table:calculation-settings table:case-sensitive="false"/>${table('Data', '<office:forms form:automatic-focus="false"/>' + row(str('x') + flt(1)))}<table:named-expressions/>`,
    },
    expected: [],
  },
  {
    name: 'findings of one kind are counted together',
    doc: withExtra('<table:content-validations><table:content-validation table:name="a"/><table:content-validation table:name="b"/></table:content-validations><table:data-pilot-tables><table:data-pilot-table table:name="p"/></table:data-pilot-tables>'),
    expected: [known('data-validation', 'table:content-validation', 2), known('pivot-tables', 'table:data-pilot-table')],
  },
];

describe('UnsupportedDetector (sheet mode): every sheet row of §14.7', () => {
  it.each(cases)('$name', async ({ doc, expected }) => {
    const r = await importFods(doc);
    expect(sorted(r.findings)).toEqual(sorted(expected));
  });
});

function sorted(list: UnsupportedFinding[]): UnsupportedFinding[] {
  return [...list].sort((a, b) => `${a.feature}|${a.detail ?? ''}`.localeCompare(`${b.feature}|${b.detail ?? ''}`));
}

describe('UnsupportedDetector.report: the S-43 mapping to the shared union', () => {
  // An id with a union member uses it; every other id is `other` with `detail` set to the id.
  const withMember: Array<[FindingId, UnsupportedFeature]> = [
    ['conditional-formatting', 'conditional-formatting'],
    ['data-validation', 'data-validation'],
    ['pivot', 'pivot-tables'],
    ['sheet-images', 'sheet-images'],
    ['comments', 'comments'],
    ['chart', 'charts'],
    ['equation-object', 'equations'],
    ['text-box-shape', 'text-boxes'],
  ];
  it.each(withMember)('%s is reported as the union member %s', (id, feature) => {
    const d = new UnsupportedDetector({ mode: 'sheet' });
    d.report(id, 2, 'element:name');
    expect(d.finish()).toEqual([{ feature, count: 2, detail: 'element:name' }]);
  });

  const withoutMember: FindingId[] = [
    'named-ranges',
    'autofilter',
    'array-formula',
    'protection',
    'hidden-rows-cols',
    'hidden-sheet',
    'external-link',
    'rich-text-cell',
    'number-format',
    'formula-function',
    'formula-operator',
    'formula-3d-ref',
    'formula-reference',
    'formula-syntax',
  ];
  it.each(withoutMember)('%s is reported as other, with the id as the detail', (id) => {
    const d = new UnsupportedDetector({ mode: 'sheet' });
    d.report(id);
    d.report(id, 2, 'ignored:sample');
    expect(d.finish()).toEqual([{ feature: 'other', count: 3, detail: id }]);
  });

  it('never puts document text in a detail', async () => {
    const r = await importFods({ body: table('Data', row('<table:table-cell office:value-type="string"><text:p>SECRET TEXT</text:p><office:annotation><text:p>SECRET NOTE</text:p></office:annotation></table:table-cell>')) });
    expect(JSON.stringify(r.findings)).not.toContain('SECRET');
  });
});

describe('UnsupportedDetector.has', () => {
  it('tells whether an id was reported, for a union member and for an other id', () => {
    const d = new UnsupportedDetector({ mode: 'sheet' });
    expect(d.has('pivot')).toBe(false);
    d.report('pivot');
    d.report('autofilter');
    expect(d.has('pivot')).toBe(true);
    expect(d.has('autofilter')).toBe(true);
    expect(d.has('protection')).toBe(false);
  });
});

describe('UnsupportedDetector.onElement: modes', () => {
  it('a detector built without options is a text detector', () => {
    const d = new UnsupportedDetector();
    d.onElement('text:note', {}, { depth: 3, region: 'body' });
    d.onElement('table:filter', {}, { depth: 3, region: 'body' });
    expect(sorted(d.finish())).toEqual(sorted([known('footnotes', 'text:note'), other('unknown-element')]));
  });

  it('a sheet detector does not know text-only elements, and skips the content of a flagged element', () => {
    const d = new UnsupportedDetector({ mode: 'sheet' });
    d.onElement('text:note', {}, { depth: 3, region: 'body' });
    d.onElement('table:content-validation', {}, { depth: 4, region: 'body' });
    d.onElement('table:error-message', {}, { depth: 5, region: 'body' });
    d.onElement('table:cell-content-validation', {}, { depth: 5, region: 'body' });
    expect(sorted(d.finish())).toEqual(sorted([other('unknown-element'), known('data-validation', 'table:content-validation')]));
  });
});
