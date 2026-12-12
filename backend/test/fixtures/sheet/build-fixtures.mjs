// Builds the sheet fixture corpus in backend/test/fixtures/sheet/ (V2-02):
//   node backend/test/fixtures/sheet/build-fixtures.mjs
//
// Everything is made from hand-written sources in ./src, with the local LibreOffice (no third-party
// content):
//   content.fods                 a copy of src/content.template.fods (every V2 content row of LLD §14.6)
//   content.ods, content.xlsx    LibreOffice's conversions of content.fods
//   content-excel.xlsx           a SpreadsheetML package written by hand in src/packages/content-excel, not by LibreOffice
//   detectors/<id>.fods          src/detectors/<id>.fods: one flat ODS per §14.7 sheet detector row, generated from the table below
//   detectors/<id>.ods, .xlsx    LibreOffice's conversions of each
//   detectors/formula-reference.xlsx, detectors/external-link-formula-excel.xlsx
//                                SpreadsheetML packages written by hand in src/packages (a table with structured references,
//                                a reference to another workbook)
// Set SOFFICE to the soffice executable when it is not in a default place.
import { spawn } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { pathToFileURL } from 'node:url';
import { crc32, deflateRawSync } from 'node:zlib';

const HERE = import.meta.dirname;
const SRC = join(HERE, 'src');
const DET = join(HERE, 'detectors');

// --- LibreOffice (LLD Part 2 §14.2 and §14.3: arguments as an array, a seeded profile, no shell) ----------------
function locateSoffice() {
  if (process.env.SOFFICE) return process.env.SOFFICE;
  const candidates =
    process.platform === 'win32'
      ? [join(process.env.ProgramFiles ?? 'C:\\Program Files', 'LibreOffice', 'program', 'soffice.exe')]
      : ['/usr/bin/soffice', '/usr/lib/libreoffice/program/soffice', '/Applications/LibreOffice.app/Contents/MacOS/soffice'];
  const hit = candidates.find((p) => existsSync(p));
  if (hit === undefined) throw new Error('soffice not found; set SOFFICE');
  return hit;
}

const FILTER = { fods: 'OpenDocument Spreadsheet Flat XML', xlsx: 'Calc MS Excel 2007 XML', ods: 'calc8' };
const profileDir = mkdtempSync(join(tmpdir(), 'docex-fixtures-profile-'));
process.on('exit', () => rmSync(profileDir, { recursive: true, force: true }));
{
  const items = [
    ['/org.openoffice.Office.Common/Security/Scripting', 'DisableMacrosExecution', 'true'],
    ['/org.openoffice.Office.Common/Security/Scripting', 'MacroSecurityLevel', '3'],
    ['/org.openoffice.Office.Common/Security/Scripting', 'BlockUntrustedRefererLinks', 'true'],
    ['/org.openoffice.Office.Calc/Formula/Load', 'OOXMLRecalcMode', '1'],
    ['/org.openoffice.Office.Calc/Formula/Load', 'ODFRecalcMode', '1'],
  ]
    .map(([p, n, v]) => `<item oor:path="${p}"><prop oor:name="${n}" oor:op="fuse"><value>${v}</value></prop></item>`)
    .join('\n');
  mkdirSync(join(profileDir, 'user'), { recursive: true });
  writeFileSync(
    join(profileDir, 'user', 'registrymodifications.xcu'),
    `<?xml version="1.0" encoding="UTF-8"?>\n<oor:items xmlns:oor="http://openoffice.org/2001/registry" xmlns:xs="http://www.w3.org/2001/XMLSchema" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">\n${items}\n</oor:items>\n`,
  );
}

/** Converts `inPath` to `target` in `outDir` and returns the output path. */
function convert(inPath, outDir, target) {
  mkdirSync(outDir, { recursive: true });
  const args = [
    `-env:UserInstallation=${pathToFileURL(profileDir).href}`,
    '--headless', '--invisible', '--norestore', '--nologo', '--nodefault', '--nolockcheck',
    '--convert-to', `${target}:${FILTER[target]}`, '--outdir', outDir, inPath,
  ];
  return new Promise((resolve, reject) => {
    const child = spawn(locateSoffice(), args, { shell: false, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let stderr = '';
    child.stderr.on('data', (d) => { stderr = (stderr + d).slice(-2048); });
    child.on('error', reject);
    child.on('exit', () => {
      const base = inPath.slice(Math.max(inPath.lastIndexOf('/'), inPath.lastIndexOf('\\')) + 1).replace(/\.[^.]+$/, '');
      const out = join(outDir, `${base}.${target}`);
      if (existsSync(out) && statSync(out).size > 0) resolve(out);
      else reject(new Error(`LibreOffice produced no ${target} for ${inPath}: ${stderr}`));
    });
  });
}

// --- A minimal zip writer for the hand-written package (deflate; no dependency) ------------------------------------
function writeZip(entries) {
  const locals = [];
  const central = [];
  let offset = 0;
  for (const [name, data] of entries) {
    const nameBuf = Buffer.from(name, 'utf8');
    const body = deflateRawSync(data);
    const crc = crc32(data);
    const h = Buffer.alloc(30);
    h.writeUInt32LE(0x04034b50, 0); h.writeUInt16LE(20, 4); h.writeUInt16LE(0x0800, 6); h.writeUInt16LE(8, 8);
    h.writeUInt32LE(crc, 14); h.writeUInt32LE(body.length, 18); h.writeUInt32LE(data.length, 22); h.writeUInt16LE(nameBuf.length, 26);
    locals.push(h, nameBuf, body);
    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(20, 4); c.writeUInt16LE(20, 6); c.writeUInt16LE(0x0800, 8); c.writeUInt16LE(8, 10);
    c.writeUInt32LE(crc, 16); c.writeUInt32LE(body.length, 20); c.writeUInt32LE(data.length, 24); c.writeUInt16LE(nameBuf.length, 28);
    c.writeUInt32LE(offset, 42);
    central.push(c, nameBuf);
    offset += 30 + nameBuf.length + body.length;
  }
  const cd = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, end]);
}

function listFiles(dir) {
  const out = [];
  for (const n of readdirSync(dir)) {
    const p = join(dir, n);
    if (statSync(p).isDirectory()) out.push(...listFiles(p));
    else out.push(p);
  }
  return out;
}

// --- The §14.7 sheet detector rows ------------------------------------------------------------------------------------
const NS =
  'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0" xmlns:draw="urn:oasis:names:tc:opendocument:xmlns:drawing:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0" xmlns:xlink="http://www.w3.org/1999/xlink" xmlns:svg="urn:oasis:names:tc:opendocument:xmlns:svg-compatible:1.0" xmlns:number="urn:oasis:names:tc:opendocument:xmlns:datastyle:1.0" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:chart="urn:oasis:names:tc:opendocument:xmlns:chart:1.0" xmlns:of="urn:oasis:names:tc:opendocument:xmlns:of:1.2" xmlns:calcext="urn:org:documentfoundation:names:experimental:calc:xmlns:calcext:1.0" office:version="1.3"';

const PNG_1x1 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

const s = (t, attrs = '') => `<table:table-cell office:value-type="string"${attrs}><text:p>${t}</text:p></table:table-cell>`;
const n = (v, attrs = '') => `<table:table-cell office:value-type="float" office:value="${v}"${attrs}><text:p>${v}</text:p></table:table-cell>`;
const f = (expr, v, attrs = '') => `<table:table-cell table:formula="of:=${expr}" office:value-type="float" office:value="${v}"${attrs}><text:p>${v}</text:p></table:table-cell>`;
const row = (cells, attrs = '') => `<table:table-row${attrs}>${cells}</table:table-row>`;
/** A sheet "Data" with a header and three numbers in column B, then `extra`. */
const data = (extra = '', rows = row(s('Name') + s('Qty')) + row(s('a') + n(1)) + row(s('b') + n(2)) + row(s('c') + n(3))) =>
  `<table:table table:name="Data">${rows}${extra}</table:table>`;

/** `id`: the §14.7 id. `before`, `after`: inside office:spreadsheet around the tables. `tables`: the tables. */
const DETECTORS = [
  {
    id: 'conditional-formatting',
    styles: '<style:style style:name="Cond1" style:family="table-cell" style:parent-style-name="Default"><style:text-properties fo:font-weight="bold" fo:color="#cc0000"/></style:style>',
    tables: data('<calcext:conditional-formats><calcext:conditional-format calcext:target-range-address="Data.B2:Data.B4"><calcext:condition calcext:apply-style-name="Cond1" calcext:value="&gt;1" calcext:base-cell-address="Data.B2"/></calcext:conditional-format></calcext:conditional-formats>'),
  },
  {
    id: 'data-validation',
    before: '<table:content-validations><table:content-validation table:name="val1" table:condition="of:cell-content-is-whole-number() and cell-content()&gt;0" table:allow-empty-cell="true" table:base-cell-address="Data.B2"><table:error-message table:display="true" table:message-type="stop" table:title="Number"/></table:content-validation></table:content-validations>',
    tables: data('', row(s('Name') + s('Qty')) + row(s('a') + n(1, ' table:content-validation-name="val1"')) + row(s('b') + n(2, ' table:content-validation-name="val1"')) + row(s('c') + n(3))),
  },
  {
    id: 'pivot',
    after:
      '<table:data-pilot-tables><table:data-pilot-table table:name="Pivot1" table:application-data="" table:grand-total="both" table:identify-categories="false" table:target-range-address="Pivot.A1:Pivot.B5" table:buttons="Pivot.A1">' +
      '<table:database-source-cell-range table:cell-range-address="Data.A1:Data.B4"/>' +
      '<table:data-pilot-field table:source-field-name="Name" table:orientation="row" table:used-hierarchy="-1" table:function="auto"><table:data-pilot-level table:show-empty="false"><table:data-pilot-members/></table:data-pilot-level></table:data-pilot-field>' +
      '<table:data-pilot-field table:source-field-name="Qty" table:orientation="data" table:function="sum" table:used-hierarchy="-1"><table:data-pilot-level table:show-empty="false"/></table:data-pilot-field>' +
      '</table:data-pilot-table></table:data-pilot-tables>',
    tables: data() + '<table:table table:name="Pivot"><table:table-row><table:table-cell/></table:table-row></table:table>',
  },
  {
    id: 'named-ranges',
    after: '<table:named-expressions><table:named-range table:name="Quantities" table:base-cell-address="$Data.$B$2" table:cell-range-address="$Data.$B$2:.$B$4"/></table:named-expressions>',
    tables: data(),
  },
  {
    id: 'autofilter',
    after: '<table:database-ranges><table:database-range table:name="__Anonymous_Sheet_DB__0" table:target-range-address="Data.A1:Data.B4" table:display-filter-buttons="true" table:contains-header="true"><table:filter><table:filter-condition table:field-number="1" table:value="1" table:operator="&gt;"/></table:filter></table:database-range></table:database-ranges>',
    tables: data(),
  },
  {
    id: 'array-formula',
    tables: data('', row(s('x') + s('y')) + row(f('MMULT([.A3:.B3];[.A3:.A3])', 1, ' table:number-matrix-columns-spanned="1" table:number-matrix-rows-spanned="1"') + s('z')) + row(n(1) + n(2))),
  },
  { id: 'protection', tables: '<table:table table:name="Data" table:protected="true">' + row(s('a') + n(1)) + '</table:table>' },
  {
    id: 'hidden-rows-cols',
    tables: '<table:table table:name="Data"><table:table-column/><table:table-column table:visibility="collapse"/><table:table-column/>' + row(s('a') + n(1) + n(2)) + row(s('b') + n(3) + n(4), ' table:visibility="collapse"') + row(s('c') + n(5) + n(6)) + '</table:table>',
  },
  {
    id: 'hidden-sheet',
    auto: '<style:style style:name="ta_hidden" style:family="table" style:master-page-name="Default"><style:table-properties table:display="false" style:writing-mode="lr-tb"/></style:style>',
    tables: data() + '<table:table table:name="Secret" table:style-name="ta_hidden">' + row(s('hidden') + n(9)) + '</table:table>',
  },
  {
    id: 'external-link',
    tables: '<table:table table:name="Data"><table:table-source xlink:type="simple" xlink:href="file:///nonexistent/other.ods" table:table-name="Sheet1" table:filter-name="calc8" table:mode="copy-results-only"/>' + row(s('a') + n(1)) + '</table:table>',
  },
  {
    id: 'rich-text-cell',
    auto: '<style:style style:name="T1" style:family="text"><style:text-properties fo:font-weight="bold" fo:color="#cc0000"/></style:style>',
    tables: data('', row(s('Name') + s('Qty')) + row('<table:table-cell office:value-type="string"><text:p>plain <text:span text:style-name="T1">bold red</text:span> plain</text:p></table:table-cell>' + n(1))),
  },
  {
    id: 'number-format',
    auto: '<number:number-style style:name="N9"><style:text-properties fo:color="#ff0000"/><number:number number:decimal-places="2" number:min-integer-digits="1"/></number:number-style><style:style style:name="ceRed" style:family="table-cell" style:parent-style-name="Default" style:data-style-name="N9"/>',
    tables: data('', row(s('Name') + s('Qty')) + row(s('a') + n(1, ' table:style-name="ceRed"'))),
  },
  { id: 'formula-function', tables: data('', row(s('Color') + f('ORG.LIBREOFFICE.COLOR(255;0;0)', 16711680))) },
  { id: 'external-link-formula', tables: data('', row(s('linked') + f("['file:///nonexistent/other.ods'#$Sheet1.A1]+1", 8))) },
  { id: 'formula-operator', tables: data('', row(n(1) + n(2)) + row(n(3) + f('SUM(([.A1:.A2]~[.B1:.B2]))', 6))) },
  { id: 'formula-3d-ref', tables: data('', row(n(1) + f('SUM([$Data.A1:$Second.A1])', 6))) + '<table:table table:name="Second">' + row(n(5)) + '</table:table>' },
  {
    id: 'sheet-images',
    tables: `<table:table table:name="Data"><table:shapes><draw:frame draw:name="Image1" text:anchor-type="paragraph" svg:x="1cm" svg:y="1cm" svg:width="2cm" svg:height="2cm"><draw:image><office:binary-data>${PNG_1x1}</office:binary-data></draw:image></draw:frame></table:shapes>` + row(s('a') + n(1)) + '</table:table>',
  },
  {
    id: 'comments',
    tables: data('', row(s('Name') + s('Qty')) + row(`<table:table-cell office:value-type="string"><office:annotation draw:style-name="gr1" svg:width="3cm" svg:height="1cm" svg:x="2cm" svg:y="0cm"><dc:creator>tester</dc:creator><dc:date>2024-01-01T00:00:00</dc:date><text:p>a note</text:p></office:annotation><text:p>a</text:p></table:table-cell>` + n(1))),
  },
  {
    id: 'charts',
    tables: `<table:table table:name="Data"><table:shapes><draw:frame draw:name="Chart1" svg:width="8cm" svg:height="6cm" svg:x="1cm" svg:y="3cm"><draw:object><office:document office:version="1.3" office:mimetype="application/vnd.oasis.opendocument.chart"><office:body><office:chart><chart:chart chart:class="chart:bar" svg:width="8cm" svg:height="6cm"><chart:plot-area chart:data-source-has-labels="both"><chart:series chart:values-cell-range-address="Data.B2:Data.B4" chart:class="chart:bar"/></chart:plot-area></chart:chart></office:chart></office:body></office:document></draw:object></draw:frame></table:shapes>` + row(s('Name') + s('Qty')) + row(s('a') + n(1)) + row(s('b') + n(2)) + row(s('c') + n(3)) + '</table:table>',
  },
];

function detectorFods(d) {
  return (
    `<?xml version="1.0" encoding="UTF-8"?>\n<!-- Sheet detector fixture "${d.id}" (V2-02, LLD Part 2 §14.7). Generated by build-fixtures.mjs; hand-written for open_docex (MIT). -->\n` +
    `<office:document ${NS} office:mimetype="application/vnd.oasis.opendocument.spreadsheet">\n` +
    '<office:font-face-decls><style:font-face style:name="Liberation Sans" svg:font-family="\'Liberation Sans\'"/></office:font-face-decls>\n' +
    `<office:styles><style:default-style style:family="table-cell"><style:text-properties style:font-name="Liberation Sans" fo:font-size="10pt"/></style:default-style><style:style style:name="Default" style:family="table-cell"/>${d.styles ?? ''}</office:styles>\n` +
    `<office:automatic-styles>${d.auto ?? ''}</office:automatic-styles>\n` +
    `<office:body><office:spreadsheet>${d.before ?? ''}${d.tables}${d.after ?? ''}</office:spreadsheet></office:body></office:document>\n`
  );
}

/** Hand-written SpreadsheetML packages: the folder in src/packages, the output, and whether to also convert it to ods. */
const PACKAGES = [
  { dir: 'content-excel', out: 'content-excel.xlsx', ods: false },
  { dir: 'formula-reference', out: 'detectors/formula-reference.xlsx', ods: false },
  { dir: 'external-link-formula-excel', out: 'detectors/external-link-formula-excel.xlsx', ods: false },
];

// --- Build ------------------------------------------------------------------------------------------------------------
const only = process.argv.slice(2);
const wanted = (name) => only.length === 0 || only.includes(name);

async function main() {
  mkdirSync(DET, { recursive: true });
  mkdirSync(join(SRC, 'detectors'), { recursive: true });
  const rel = (p) => relative(HERE, p).replaceAll('\\', '/');

  if (wanted('content')) {
    console.log('content');
    copyFileSync(join(SRC, 'content.template.fods'), join(HERE, 'content.fods'));
    for (const t of ['ods', 'xlsx']) console.log(`  ${rel(await convert(join(HERE, 'content.fods'), HERE, t))}`);
  }

  if (wanted('excel')) {
    console.log('hand-written SpreadsheetML');
    for (const pkg of PACKAGES) {
      const root = join(SRC, 'packages', pkg.dir);
      const parts = listFiles(root)
        .map((p) => [relative(root, p).replaceAll('\\', '/'), readFileSync(p)])
        .sort((a, b) => (a[0] === '[Content_Types].xml' ? -1 : b[0] === '[Content_Types].xml' ? 1 : a[0].localeCompare(b[0])));
      const out = join(HERE, pkg.out);
      writeFileSync(out, writeZip(parts));
      console.log(`  ${pkg.out} (hand-written)`);
      if (pkg.ods) console.log(`  ${rel(await convert(out, join(out, '..'), 'ods'))}`);
    }
  }

  if (wanted('detectors')) {
    console.log('detectors');
    for (const d of DETECTORS) {
      const fods = join(SRC, 'detectors', `${d.id}.fods`);
      writeFileSync(fods, detectorFods(d));
      for (const t of ['ods', 'xlsx']) {
        try {
          console.log(`  ${rel(await convert(fods, DET, t))}`);
        } catch (e) {
          console.log(`  ${d.id}.${t}: ${e.message}`);
        }
      }
    }
  }
}

await main();
