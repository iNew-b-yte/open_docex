/** Test helpers for the FodsMapper unit tests: build small flat ODS files and run the mapper on them. */
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Cell, Sheet, Style, Workbook } from '@open-docex/shared/sheet';
import type { CodecLimits, ImportJobResult } from '../../../src/codec/codec-pool.js';
import type { MapperLo } from '../../../src/codec/codec-thread.js';
import { FodsMapper } from '../../../src/codec/fods-mapper.js';

export const FODS_NS =
  'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0" xmlns:draw="urn:oasis:names:tc:opendocument:xmlns:drawing:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0" xmlns:xlink="http://www.w3.org/1999/xlink" xmlns:svg="urn:oasis:names:tc:opendocument:xmlns:svg-compatible:1.0" xmlns:number="urn:oasis:names:tc:opendocument:xmlns:datastyle:1.0" xmlns:config="urn:oasis:names:tc:opendocument:xmlns:config:1.0" xmlns:form="urn:oasis:names:tc:opendocument:xmlns:form:1.0" xmlns:script="urn:oasis:names:tc:opendocument:xmlns:script:1.0" xmlns:ooo="http://openoffice.org/2004/office" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:of="urn:oasis:names:tc:opendocument:xmlns:of:1.2" xmlns:calcext="urn:org:documentfoundation:names:experimental:calc:xmlns:calcext:1.0" office:version="1.3"';

/** Parts of a flat ODS document. Each defaults to something minimal and valid. */
export interface Fods {
  /** Inside `office:spreadsheet`. */
  body: string;
  /** Inside `office:automatic-styles`. */
  auto?: string;
  /** Inside `office:styles`, after the default `Default` cell style. */
  styles?: string;
  /** Inside `office:settings`. */
  settings?: string;
  /** Before `office:body`, for example `office:scripts`. */
  head?: string;
  /** Extra children of the default `table-cell` style (`style:default-style`). */
  defaultCell?: string;
}

export function fods(p: Fods): string {
  return (
    `<?xml version="1.0" encoding="UTF-8"?><office:document ${FODS_NS} office:mimetype="application/vnd.oasis.opendocument.spreadsheet">` +
    (p.head ?? '') +
    (p.settings === undefined ? '' : `<office:settings>${p.settings}</office:settings>`) +
    '<office:font-face-decls><style:font-face style:name="Arial" svg:font-family="Arial"/><style:font-face style:name="DejaVu Serif" svg:font-family="\'DejaVu Serif\'"/></office:font-face-decls>' +
    `<office:styles><style:default-style style:family="table-cell"><style:text-properties style:font-name="Arial" fo:font-size="10pt"/>${p.defaultCell ?? ''}</style:default-style><style:style style:name="Default" style:family="table-cell"/>${p.styles ?? ''}</office:styles>` +
    `<office:automatic-styles>${p.auto ?? ''}</office:automatic-styles>` +
    `<office:body><office:spreadsheet>${p.body}</office:spreadsheet></office:body></office:document>`
  );
}

/** A `table:table` with the given rows (already as XML). */
export const table = (name: string, rows: string, extra = ''): string => `<table:table table:name="${name}">${extra}${rows}</table:table>`;
export const row = (cells: string, attrs = ''): string => `<table:table-row${attrs}>${cells}</table:table-row>`;
export const str = (s: string, attrs = ''): string => `<table:table-cell office:value-type="string"${attrs}><text:p>${s}</text:p></table:table-cell>`;
export const flt = (n: number | string, attrs = ''): string => `<table:table-cell office:value-type="float" office:value="${String(n)}"${attrs}><text:p>${String(n)}</text:p></table:table-cell>`;
export const formula = (f: string, n: number | string, attrs = ''): string =>
  `<table:table-cell table:formula="of:=${f}" office:value-type="float" office:value="${String(n)}"${attrs}><text:p>${String(n)}</text:p></table:table-cell>`;
export const empty = (attrs = ''): string => `<table:table-cell${attrs}/>`;

export interface RunResult extends ImportJobResult {
  dir: string;
}

const limits: CodecLimits = { soffice: 'unused', timeoutMs: 10_000, maxFlatXmlBytes: 64 * 1024 * 1024, maxFileBytes: 1024 * 1024 };

/** Imports flat ODS through the mapper (no LibreOffice). */
export async function importFods(xml: string | Fods, format: 'xlsx' | 'ods' = 'ods'): Promise<RunResult & { wb: Workbook }> {
  const dir = mkdtempSync(join(tmpdir(), 'fods-unit-'));
  const flatXmlPath = join(dir, 'in.fods');
  writeFileSync(flatXmlPath, typeof xml === 'string' ? xml : fods(xml));
  const r = await new FodsMapper().import({ format, flatXmlPath, assetDir: join(dir, 'assets'), limits, lo: {} as MapperLo });
  return { ...r, dir, wb: r.snapshot as Workbook };
}

/** Exports a workbook model through the mapper and returns the flat XML. */
export async function exportFods(model: unknown, format: 'xlsx' | 'ods' = 'ods'): Promise<string> {
  const dir = mkdtempSync(join(tmpdir(), 'fods-unit-'));
  const flatXmlPath = join(dir, 'doc.fods');
  await new FodsMapper().export({ kind: 'sheet', format, model, flatXmlPath, assetDir: join(dir, 'assets'), limits, lo: {} as MapperLo });
  return readFileSync(flatXmlPath, 'utf8');
}

/** The first sheet of a workbook (a test fails here if there is none). */
export function sheet0(wb: Workbook): Sheet {
  const s = wb.sheets[0];
  if (s === undefined) throw new Error('the workbook has no sheet');
  return s;
}

/** The cell at 0-based `r`, `c`, or `undefined`. */
export function cellAt(sheet: Sheet, r: number, c: number): Cell | undefined {
  return sheet.cells[String(r)]?.[String(c)];
}

/** The style of a cell, looked up in the workbook. */
export function styleOf(wb: Workbook, cell: Cell | undefined): Style | undefined {
  return cell?.s === undefined ? undefined : wb.styles[cell.s];
}

/** A minimal valid workbook with one sheet, ids fixed so tests can compare. */
export function workbook(over: Partial<Sheet> = {}, styles: Record<string, Style> = {}): Workbook {
  return {
    sheets: [
      {
        id: 'sheet1',
        name: 'Data',
        order: 'V',
        rowCount: 1000,
        colCount: 26,
        cells: {},
        merges: [],
        colWidths: {},
        rowHeights: {},
        frozen: { rows: 0, cols: 0 },
        ...over,
      },
    ],
    styles,
  };
}
