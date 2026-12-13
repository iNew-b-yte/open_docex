/**
 * `mapping.ts`: one `describe` per exported function (LLD Part 3 §12.2; §0.5 S-54).
 */
import { describe, expect, it } from 'vitest';
import { BooleanNumber, BorderStyleTypes, CellValueType, HorizontalAlign, UniverInstanceType, VerticalAlign, WrapStrategy } from '@univerjs/core';
import type { IStyleData, IWorkbookData, Workbook as UniverWorkbook } from '@univerjs/core';
import type { BorderStyle, Style } from '@open-docex/shared/sheet';
import {
  EDITOR_DEFAULT_TEXT_COLOUR,
  PX_PER_PT,
  canonicalJson,
  cellFromUniver,
  cellToUniver,
  formulaFromUniver,
  formulaToUniver,
  freezeToUniver,
  isEditorDefaultStyle,
  isEmptyStyle,
  isErrorValue,
  normaliseColour,
  ptToPx,
  pxToPt,
  rangeFromUniver,
  rangeToUniver,
  sameCellValue,
  styleKey,
  styleToUniver,
  univerToStyle,
  valueFromUniver,
  valueToUniver,
  workbookToUniver,
} from '../../../src/sheet/mapping.js';
import { fixtureModel, headless, plain } from './helpers.js';

/** A style that sets every field of Part 1 §9.1 `Style`. */
const FULL: Style = {
  font: { family: 'Arial', size: 14, bold: true, italic: true, underline: true, strike: true, color: '#aa0011' },
  fill: { color: '#ffff00' },
  border: {
    top: { style: 'thin', color: '#000000' },
    right: { style: 'medium', color: '#111111' },
    bottom: { style: 'thick', color: '#222222' },
    left: { style: 'dashed', color: '#333333' },
  },
  align: { h: 'justify', v: 'middle', wrap: true },
  numFmt: '#,##0.00',
};

describe('ptToPx and pxToPt (1 pt = 4/3 px, S-54)', () => {
  it('convert at 4/3 and stay exact for common values', () => {
    expect(PX_PER_PT).toBeCloseTo(4 / 3);
    expect(ptToPx(75)).toBe(100);
    expect(ptToPx(0)).toBe(0);
    expect(pxToPt(128)).toBe(96);
    expect(pxToPt(42)).toBe(31.5);
  });
  it('are inverse of each other', () => {
    for (const pt of [0, 1, 18.75, 105, 409, 2000]) expect(pxToPt(ptToPx(pt))).toBeCloseTo(pt, 9);
  });
});

describe('normaliseColour', () => {
  it('reads #rrggbb, #rgb and rgb()/rgba() as lower-case #rrggbb and drops the alpha', () => {
    expect(normaliseColour({ rgb: '#FFAA00' })).toBe('#ffaa00');
    expect(normaliseColour({ rgb: '#fa0' })).toBe('#ffaa00');
    expect(normaliseColour({ rgb: 'rgb(255, 170, 0)' })).toBe('#ffaa00');
    expect(normaliseColour({ rgb: 'rgba(255,170,0,0.5)' })).toBe('#ffaa00');
  });
  it('gives undefined for a theme colour, a named colour, hsl() or nothing', () => {
    expect(normaliseColour({ rgb: 'red' })).toBeUndefined();
    expect(normaliseColour({ rgb: 'hsl(0, 100%, 50%)' })).toBeUndefined();
    expect(normaliseColour({})).toBeUndefined();
    expect(normaliseColour(null)).toBeUndefined();
    expect(normaliseColour(undefined)).toBeUndefined();
  });
});

describe('styleToUniver (§12.2 table)', () => {
  it('maps every field', () => {
    expect(styleToUniver(FULL)).toEqual({
      ff: 'Arial',
      fs: 14,
      bl: BooleanNumber.TRUE,
      it: BooleanNumber.TRUE,
      ul: { s: BooleanNumber.TRUE },
      st: { s: BooleanNumber.TRUE },
      cl: { rgb: '#aa0011' },
      bg: { rgb: '#ffff00' },
      bd: {
        t: { s: BorderStyleTypes.THIN, cl: { rgb: '#000000' } },
        r: { s: BorderStyleTypes.MEDIUM, cl: { rgb: '#111111' } },
        b: { s: BorderStyleTypes.THICK, cl: { rgb: '#222222' } },
        l: { s: BorderStyleTypes.DASHED, cl: { rgb: '#333333' } },
      },
      ht: HorizontalAlign.JUSTIFIED,
      vt: VerticalAlign.MIDDLE,
      tb: WrapStrategy.WRAP,
      n: { pattern: '#,##0.00' },
    });
  });
  it('maps each border style, each alignment and both wrap settings', () => {
    const borders: Record<BorderStyle, BorderStyleTypes> = {
      thin: BorderStyleTypes.THIN,
      medium: BorderStyleTypes.MEDIUM,
      thick: BorderStyleTypes.THICK,
      dashed: BorderStyleTypes.DASHED,
      dotted: BorderStyleTypes.DOTTED,
      double: BorderStyleTypes.DOUBLE,
    };
    for (const [name, value] of Object.entries(borders)) {
      expect(styleToUniver({ border: { top: { style: name as BorderStyle, color: '#000000' } } }).bd?.t?.s).toBe(value);
    }
    expect(styleToUniver({ align: { h: 'left' } }).ht).toBe(HorizontalAlign.LEFT);
    expect(styleToUniver({ align: { h: 'center' } }).ht).toBe(HorizontalAlign.CENTER);
    expect(styleToUniver({ align: { h: 'right' } }).ht).toBe(HorizontalAlign.RIGHT);
    expect(styleToUniver({ align: { v: 'top' } }).vt).toBe(VerticalAlign.TOP);
    expect(styleToUniver({ align: { v: 'bottom' } }).vt).toBe(VerticalAlign.BOTTOM);
    expect(styleToUniver({ align: { wrap: false } }).tb).toBe(WrapStrategy.OVERFLOW);
  });
  it('leaves absent fields absent and maps false to FALSE', () => {
    expect(styleToUniver({})).toEqual({});
    expect(styleToUniver({ font: { bold: false } })).toEqual({ bl: BooleanNumber.FALSE });
  });
});

describe('univerToStyle (§12.2 table)', () => {
  it('maps every field back: the round trip of every Style field', () => {
    expect(univerToStyle(styleToUniver(FULL))).toEqual(FULL);
  });
  it('round-trips each border style, alignment and wrap value on its own', () => {
    for (const style of ['thin', 'medium', 'thick', 'dashed', 'dotted', 'double'] as const) {
      const s: Style = { border: { left: { style, color: '#123456' } } };
      expect(univerToStyle(styleToUniver(s))).toEqual(s);
    }
    for (const h of ['left', 'center', 'right', 'justify'] as const) expect(univerToStyle(styleToUniver({ align: { h } }))).toEqual({ align: { h } });
    for (const v of ['top', 'middle', 'bottom'] as const) expect(univerToStyle(styleToUniver({ align: { v } }))).toEqual({ align: { v } });
    for (const wrap of [true, false]) expect(univerToStyle(styleToUniver({ align: { wrap } }))).toEqual({ align: { wrap } });
  });
  it('drops what Style has no field for (C25): east-asian font, rotation, vertical text, padding, overline, baseline, shrink to fit, diagonals, theme colours, other border styles', () => {
    const u: IStyleData = {
      ff: 'Calibri',
      eastAsiaFontFamily: 'SimSun',
      tr: { a: 45 },
      td: 1 as never,
      pd: { l: 1 },
      ol: { s: 1 },
      bbl: { s: 1 },
      va: 1 as never,
      stf: 1 as never,
      cl: { rgb: '#000000' },
      bg: { th: 3 } as never,
      bd: { t: { s: BorderStyleTypes.HAIR, cl: { rgb: '#000000' } }, tlbr: { s: BorderStyleTypes.THIN, cl: { rgb: '#000000' } } } as never,
    };
    expect(univerToStyle(u)).toEqual({ font: { family: 'Calibri', color: '#000000' } });
  });
  it('reads a theme colour or an unparsable one as absent, and a tb of CLIP as wrap false', () => {
    expect(univerToStyle({ cl: { th: 2 } as never })).toEqual({});
    expect(univerToStyle({ tb: WrapStrategy.CLIP })).toEqual({ align: { wrap: false } });
    expect(univerToStyle({ tb: WrapStrategy.UNSPECIFIED })).toEqual({});
  });
  it('normalises colours to #rrggbb', () => {
    expect(univerToStyle({ bg: { rgb: 'rgb(255,0,0)' } })).toEqual({ fill: { color: '#ff0000' } });
  });
});

describe('canonicalJson and styleKey', () => {
  it('sort keys and leave undefined out, so equal values give equal strings', () => {
    expect(canonicalJson({ b: 1, a: { d: undefined, c: [2, { z: 1, y: 2 }] } })).toBe('{"a":{"c":[2,{"y":2,"z":1}]},"b":1}');
    expect(canonicalJson(null)).toBe('null');
    expect(canonicalJson(undefined)).toBe('null');
  });
  it('styleKey is the same for a model style and the Univer style it maps to', () => {
    expect(styleKey(FULL)).toBe(canonicalJson(univerToStyle(styleToUniver(FULL))));
    expect(styleKey({ font: { bold: true } })).toBe(styleKey({ font: { bold: true } }));
    expect(styleKey({ font: { bold: true } })).not.toBe(styleKey({ font: { italic: true } }));
  });
});

describe('isEmptyStyle and isEditorDefaultStyle (the colour the cell editor adds, S1)', () => {
  it('isEmptyStyle is true only for a style with no property', () => {
    expect(isEmptyStyle({})).toBe(true);
    expect(isEmptyStyle({ font: {} })).toBe(false);
  });
  it('treats a style that is only the editor default colour as no style', () => {
    expect(EDITOR_DEFAULT_TEXT_COLOUR).toBe('#1b1c1f');
    expect(isEditorDefaultStyle({ font: { color: '#1b1c1f' } })).toBe(true);
    expect(isEditorDefaultStyle({ font: { color: '#1B1C1F' } })).toBe(true);
    expect(isEditorDefaultStyle({ font: { color: '#1b1c1f', bold: true } })).toBe(false);
    expect(isEditorDefaultStyle({ font: { color: '#000000' } })).toBe(false);
    expect(isEditorDefaultStyle({ font: { color: '#1b1c1f' }, fill: { color: '#ffffff' } })).toBe(false);
    expect(isEditorDefaultStyle({})).toBe(false);
  });
  it('takes the default colour from the theme when given', () => {
    expect(isEditorDefaultStyle({ font: { color: '#222222' } }, '#222222')).toBe(true);
    expect(isEditorDefaultStyle({ font: { color: '#1b1c1f' } }, '#222222')).toBe(false);
  });
});

describe('valueToUniver', () => {
  it('types each value: number, string, boolean, error as text', () => {
    expect(valueToUniver(5)).toEqual({ v: 5, t: CellValueType.NUMBER });
    expect(valueToUniver('00123')).toEqual({ v: '00123', t: CellValueType.STRING });
    expect(valueToUniver(true)).toEqual({ v: true, t: CellValueType.BOOLEAN });
    expect(valueToUniver({ e: '#REF!' })).toEqual({ v: '#REF!', t: CellValueType.STRING });
  });
});

describe('valueFromUniver', () => {
  it('reads numbers, strings, booleans (stored as 1 and 0) and numeric text', () => {
    expect(valueFromUniver({ v: 42, t: CellValueType.NUMBER })).toBe(42);
    expect(valueFromUniver({ v: '12.5', t: CellValueType.NUMBER })).toBe(12.5);
    expect(valueFromUniver({ v: '00123', t: CellValueType.STRING })).toBe('00123');
    expect(valueFromUniver({ v: 1, t: CellValueType.BOOLEAN })).toBe(true);
    expect(valueFromUniver({ v: 0, t: CellValueType.BOOLEAN })).toBe(false);
    expect(valueFromUniver({ v: true, t: CellValueType.BOOLEAN })).toBe(true);
    expect(valueFromUniver({ v: 'TRUE', t: CellValueType.BOOLEAN })).toBe(true);
    expect(valueFromUniver({ v: 'FALSE', t: CellValueType.BOOLEAN })).toBe(false);
  });
  it('gives undefined for an empty cell and for a non-finite number', () => {
    expect(valueFromUniver({})).toBeUndefined();
    expect(valueFromUniver({ v: null })).toBeUndefined();
    expect(valueFromUniver({ v: Number.NaN, t: CellValueType.NUMBER })).toBeUndefined();
  });
  it('flattens rich text to its plain text without the trailing paragraph break (L-17, OQ-10)', () => {
    expect(valueFromUniver({ p: { id: 'x', body: { dataStream: 'abc\r\n' }, documentStyle: {} } })).toBe('abc');
    expect(valueFromUniver({ p: { id: 'x', body: { dataStream: '\r\n' }, documentStyle: {} } })).toBeUndefined();
  });
  it('keeps an error the model already holds when Univer shows its code as text, and reads any other string as text', () => {
    expect(valueFromUniver({ v: '#REF!', t: CellValueType.STRING }, { e: '#REF!' })).toEqual({ e: '#REF!' });
    expect(valueFromUniver({ v: '#REF!', t: CellValueType.STRING })).toBe('#REF!');
    expect(valueFromUniver({ v: '#REF!', t: CellValueType.STRING }, 'text')).toBe('#REF!');
    expect(valueFromUniver({ v: '#N/A', t: CellValueType.STRING }, { e: '#REF!' })).toBe('#N/A');
  });
});

describe('sameCellValue and isErrorValue', () => {
  it('compares values; an error equals an error of the same code', () => {
    expect(sameCellValue(undefined, undefined)).toBe(true);
    expect(sameCellValue(1, undefined)).toBe(false);
    expect(sameCellValue(1, 1)).toBe(true);
    expect(sameCellValue('1', 1)).toBe(false);
    expect(sameCellValue({ e: '#N/A' }, { e: '#N/A' })).toBe(true);
    expect(sameCellValue({ e: '#N/A' }, { e: '#REF!' })).toBe(false);
    expect(sameCellValue({ e: '#N/A' }, '#N/A')).toBe(false);
  });
  it('isErrorValue is true for { e } only', () => {
    expect(isErrorValue({ e: '#REF!' })).toBe(true);
    expect(isErrorValue('#REF!')).toBe(false);
    expect(isErrorValue(undefined)).toBe(false);
  });
});

describe('formulaToUniver and formulaFromUniver (the leading = of S1)', () => {
  it('add and strip the equals sign', () => {
    expect(formulaToUniver('A1+B1')).toBe('=A1+B1');
    expect(formulaFromUniver('=A1+B1')).toBe('A1+B1');
    expect(formulaFromUniver('A1+B1')).toBe('A1+B1');
  });
});

describe('cellFromUniver (§12.3 cellOut)', () => {
  it('reads value, formula without = and the given style id', () => {
    expect(cellFromUniver({ v: 3, t: CellValueType.NUMBER, f: '=A1+B1' }, 'st1')).toEqual({ v: 3, f: 'A1+B1', s: 'st1' });
  });
  it('reads a typed formula that has no value yet: { f }', () => {
    expect(cellFromUniver({ f: '=A1+B1' }, undefined)).toEqual({ f: 'A1+B1' });
  });
  it('gives null for an empty cell, for undefined and for a cell with no value, formula or style', () => {
    expect(cellFromUniver(undefined, undefined)).toBeNull();
    expect(cellFromUniver({}, undefined)).toBeNull();
    expect(cellFromUniver({ t: CellValueType.NUMBER }, undefined)).toBeNull();
  });
  it('keeps a style-only cell (the inherited style of an inserted row)', () => {
    expect(cellFromUniver({}, 'st1')).toEqual({ s: 'st1' });
  });
});

describe('cellToUniver (§12.4 setCells)', () => {
  it('writes the value typed and the formula with =, and clears si and p with explicit nulls', () => {
    expect(cellToUniver({ v: 3, f: 'A1+B1' }, { bl: BooleanNumber.TRUE })).toEqual({
      v: 3,
      t: CellValueType.NUMBER,
      f: '=A1+B1',
      si: null,
      p: null,
      s: { bl: BooleanNumber.TRUE },
    });
  });
  it('clears what the model lacks with nulls: no value, no formula, no style', () => {
    expect(cellToUniver({}, null)).toEqual({ v: null, f: null, si: null, p: null, s: null });
  });
  it('types a boolean explicitly, so Univer keeps it a boolean', () => {
    expect(cellToUniver({ v: false }, null).t).toBe(CellValueType.BOOLEAN);
  });
});

describe('rangeToUniver and rangeFromUniver', () => {
  it('are inverse of each other', () => {
    const r = { r0: 1, c0: 2, r1: 3, c1: 4 };
    expect(rangeToUniver(r)).toEqual({ startRow: 1, endRow: 3, startColumn: 2, endColumn: 4 });
    expect(rangeFromUniver(rangeToUniver(r))).toEqual(r);
  });
});

describe('freezeToUniver (S1 F7)', () => {
  it('writes -1 for a split of 0, as Univer does', () => {
    expect(freezeToUniver(0, 0)).toEqual({ xSplit: 0, ySplit: 0, startRow: -1, startColumn: -1 });
    expect(freezeToUniver(1, 0)).toEqual({ xSplit: 0, ySplit: 1, startRow: 1, startColumn: -1 });
    expect(freezeToUniver(3, 2)).toEqual({ xSplit: 2, ySplit: 3, startRow: 3, startColumn: 2 });
  });
});

describe('workbookToUniver (§12.2 load mapping)', () => {
  const data: IWorkbookData = workbookToUniver(fixtureModel(), 'unit-1');

  it('keeps the sheet order, ids, names and counts', () => {
    expect(data.id).toBe('unit-1');
    expect(data.sheetOrder).toEqual(['sh1', 'sh2', 'sh3']);
    const s1 = data.sheets.sh1;
    expect(s1).toMatchObject({ id: 'sh1', name: 'Sheet1', rowCount: 30, columnCount: 12 });
    expect(data.sheets.sh2).toMatchObject({ name: 'Sheet2', rowCount: 20, columnCount: 8 });
  });
  it('puts each model style in the styles table under its own id and the cell points to it', () => {
    expect(data.styles.st1).toEqual({ bl: BooleanNumber.TRUE, bg: { rgb: '#ffff00' } });
    expect(data.sheets.sh1?.cellData?.[1]?.[1]).toEqual({ v: 'styled', t: CellValueType.STRING, s: 'st1' });
  });
  it('writes values typed, formulas with =, and a formula with no value as { f }', () => {
    const cells = data.sheets.sh1?.cellData;
    expect(cells?.[0]?.[0]).toEqual({ v: 1, t: CellValueType.NUMBER });
    expect(cells?.[0]?.[2]).toEqual({ v: 3, t: CellValueType.NUMBER, f: '=A1+B1' });
    expect(cells?.[2]?.[0]).toEqual({ f: '=1+1' });
  });
  it('converts the column width from pt to px, and writes merges and the freeze', () => {
    expect(data.sheets.sh1?.columnData?.[6]).toEqual({ w: 140 });
    expect(data.sheets.sh1?.mergeData).toEqual([{ startRow: 0, endRow: 1, startColumn: 4, endColumn: 5 }]);
    expect(data.sheets.sh1?.freeze).toEqual({ xSplit: 0, ySplit: 0, startRow: -1, startColumn: -1 });
  });
  it('converts a row height from pt to px and writes a frozen pane', () => {
    const wb = fixtureModel();
    const sh = wb.sheets[0];
    if (sh === undefined) throw new Error('fixture');
    sh.rowHeights['2'] = 30;
    sh.frozen = { rows: 2, cols: 1 };
    const d = workbookToUniver(wb, 'u');
    expect(d.sheets.sh1?.rowData?.[2]).toEqual({ h: 40 });
    expect(d.sheets.sh1?.freeze).toEqual({ xSplit: 1, ySplit: 2, startRow: 2, startColumn: 1 });
  });
  it('gives sheets Univer defaults (a sheet without freeze makes insert-sheet throw, S1 F4)', () => {
    expect(data.sheets.sh3?.freeze).toBeDefined();
    expect(data.sheets.sh3?.defaultColumnWidth).toBeGreaterThan(0);
  });
  it('is what createUnit accepts: a headless Univer shows the model cells and sizes', () => {
    const h = headless(fixtureModel());
    const wb: UniverWorkbook = h.workbook;
    expect(wb.getUnitId()).toBe('wb-s1');
    const ws = wb.getSheetBySheetId('sh1');
    expect(plain(ws?.getCellRaw(0, 2))).toEqual({ v: 3, t: CellValueType.NUMBER, f: '=A1+B1' });
    expect(ws?.getColumnWidth(6)).toBe(140);
    expect(wb.getSheets().map((s) => s.getSheetId())).toEqual(['sh1', 'sh2', 'sh3']);
    expect(UniverInstanceType.UNIVER_SHEET).toBeDefined();
    h.dispose();
  });
});
