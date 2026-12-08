/**
 * `shiftFormulaReferences`, `isShiftableFormula` and `quoteSheetName` (LLD Part 1 §9.7). The
 * cases are tables: one row is a formula, a change, a target and the expected result.
 */
import { describe, expect, it } from 'vitest';
import { colToLetters, lettersToCol, scanFormula } from '../../src/sheet/a1.js';
import { isShiftableFormula, shiftFormulaReferences } from '../../src/sheet/shift.js';
import type { FormulaChange, FormulaTarget } from '../../src/sheet/shift.js';
import { quoteSheetName } from '../../src/sheet/a1.js';

const here: FormulaTarget = { sheetName: 'Sheet1', sameSheet: true };
const elsewhere: FormulaTarget = { sheetName: 'Sheet1', sameSheet: false };

const insRows = (at: number, count = 1): FormulaChange => ({ kind: 'insertRows', at, count });
const delRows = (at: number, count = 1): FormulaChange => ({ kind: 'deleteRows', at, count });
const insCols = (at: number, count = 1): FormulaChange => ({ kind: 'insertCols', at, count });
const delCols = (at: number, count = 1): FormulaChange => ({ kind: 'deleteCols', at, count });
const rename = (newName: string): FormulaChange => ({ kind: 'renameSheet', newName });
const remove: FormulaChange = { kind: 'removeSheet' };

type Row = [formula: string, change: FormulaChange, target: FormulaTarget, expected: string];

function table(rows: Row[]): void {
  it.each(rows.map((r) => [...r]))('%s  with %j  ->  %s', (formula, change, target, expected) => {
    expect(shiftFormulaReferences(formula, change as FormulaChange, target as FormulaTarget)).toBe(expected);
  });
}

describe('shiftFormulaReferences: tokens', () => {
  table([
    ['A1', insRows(0), here, 'A2'],
    ['$A$1', insRows(0), here, '$A$2'], // absolute references still shift
    ['A$1', insRows(0), here, 'A$2'],
    ['$A1', insRows(0), here, '$A2'],
    ['A1:B2', insRows(1), here, 'A1:B3'],
    ['A1:B2', insCols(1), here, 'A1:C2'],
    ['A:C', insCols(1), here, 'A:D'],
    ['A:C', insRows(0), here, 'A:C'], // whole columns ignore row changes
    ['$A:$C', insCols(0), here, '$B:$D'],
    ['$1:$3', insRows(1), here, '$1:$4'],
    ['1:3', insRows(0), here, '2:4'],
    ['$1:$3', insCols(0), here, '$1:$3'], // whole rows ignore column changes
    ["'My ''Q'' Sheet'!B2", insRows(0), { sheetName: "My 'Q' Sheet", sameSheet: false }, "'My ''Q'' Sheet'!B3"],
    ["'My ''Q'' Sheet'!B2", insRows(0), elsewhere, "'My ''Q'' Sheet'!B2"],
    ['Sheet1!#REF!', insRows(0), here, 'Sheet1!#REF!'],
    ['"A1"', insRows(0), here, '"A1"'], // inside a string
    ['"A1"&A1', insRows(0), here, '"A1"&A2'],
    ['"say ""A1"" now"&A1', insRows(0), here, '"say ""A1"" now"&A2'], // doubled quotes stay inside the string
    ['LOG10(2)', insRows(0), here, 'LOG10(2)'], // a function name
    ['LOG10(A1)', insRows(0), here, 'LOG10(A2)'],
    ['TRUE', insRows(0), here, 'TRUE'],
    ['R1C1', insRows(0), here, 'R1C1'],
    ['ABCD1', insRows(0), here, 'ABCD1'], // four letters: not a column
    ['XFD1048576', insCols(0), here, '#REF!'], // the column moves off the sheet
    ['XFD1048576', insRows(0), here, '#REF!'], // the row moves off the sheet
    ['XFE1', insRows(0), here, 'XFE1'], // past XFD: not a reference
    ['XFE1', insCols(0), here, 'XFE1'],
    ['A1048577', insRows(0), here, 'A1048577'], // past the last row: not a reference
    ['A0', insRows(0), here, 'A0'],
    ['A01', insRows(0), here, 'A01'], // a leading zero: not a row
    ['A1B2', insRows(0), here, 'A1B2'], // one name, not two references
    ['SUM(A1:B2)', insRows(0), here, 'SUM(A2:B3)'],
    ['IF(A1>0,B1,C1)', insRows(0), here, 'IF(A2>0,B2,C2)'],
    ['A1+B2*(C3-D4)', insRows(2), here, 'A1+B2*(C4-D5)'],
    [' A1 + B2 ', insRows(0), here, ' A2 + B3 '], // other characters are kept
    ['1.5E3+A1', insRows(0), here, '1.5E3+A2'],
    ['A1#', insRows(0), here, 'A2#'], // a spill reference keeps its #
    ['A1.5', insRows(0), here, 'A1.5'], // a name with a dot
    ['a1', insRows(0), here, 'A2'], // a rewritten reference has upper-case letters
    ['a1', insRows(9), here, 'a1'], // an unchanged one keeps its source text
    ['sheet1!a1', insRows(0), here, 'sheet1!A2'], // the prefix is matched without case
    ['Sheet1!MyName', insRows(0), here, 'Sheet1!MyName'], // a prefix with a body that is not a reference
    ['Sheet1!A1B', insRows(0), here, 'Sheet1!A1B'],
    ['Sheet1!A1+MyName1', insRows(0), here, 'Sheet1!A2+MyName1'],
    ['Données!A1', insRows(0), { sheetName: 'Données', sameSheet: false }, 'Données!A2'],
    ['Ñame1', insRows(0), here, 'Ñame1'], // a name that starts with a non-ASCII letter
    ['éA1', insRows(0), here, 'éA1'],
    ["'A1 inside'!MyName", insRows(0), here, "'A1 inside'!MyName"], // names in quotes are never scanned
    ['x_A1', insRows(0), here, 'x_A1'],
    ['_A1', insRows(0), here, '_A1'],
    ['', insRows(0), here, ''],
    ['42', insRows(0), here, '42'],
    ['"unterminated A1', insRows(0), here, '"unterminated A1'],
  ]);
});

describe('shiftFormulaReferences: shift rules, a cell', () => {
  // A5 is row index 4.
  describe('insert rows (at, count)', () => {
    table([
      ['A5', insRows(3, 2), here, 'A7'], // before the cell
      ['A5', insRows(4, 2), here, 'A7'], // at the cell
      ['A5', insRows(5, 2), here, 'A5'], // after the cell
      ['A5', insRows(0, 1), here, 'A6'],
      ['B5', insCols(1, 2), here, 'D5'], // a column insert at the cell's column
      ['B5', insCols(2, 2), here, 'B5'],
      ['B5', insCols(0, 1), here, 'C5'],
    ]);
  });

  describe('delete rows (at, count)', () => {
    table([
      ['A5', delRows(0, 2), here, 'A3'], // before the cell
      ['A5', delRows(3, 1), here, 'A4'],
      ['A5', delRows(4, 1), here, '#REF!'], // the cell
      ['A5', delRows(3, 3), here, '#REF!'], // around the cell
      ['A5', delRows(5, 1), here, 'A5'], // after the cell
      ['B5', delCols(0, 1), here, 'A5'],
      ['B5', delCols(1, 1), here, '#REF!'],
      ['B5', delCols(2, 1), here, 'B5'],
    ]);
  });
});

describe('shiftFormulaReferences: shift rules, a range (A3:A6 is rows 2..5)', () => {
  describe('insert rows (at, count)', () => {
    table([
      ['A3:A6', insRows(0, 2), here, 'A5:A8'], // before the range
      ['A3:A6', insRows(2, 2), here, 'A5:A8'], // at its first row
      ['A3:A6', insRows(3, 2), here, 'A3:A8'], // inside: the range grows
      ['A3:A6', insRows(5, 2), here, 'A3:A8'], // at its last row: the range grows
      ['A3:A6', insRows(6, 2), here, 'A3:A6'], // just after the range
      ['A3:A6', insRows(9, 2), here, 'A3:A6'],
      ['C1:D1', insRows(0, 1), here, 'C2:D2'],
      ['C1:D1', insCols(3, 1), here, 'C1:E1'], // inside columns C..D
      ['A1:A1048576', insRows(0, 1), here, 'A2:A1048576'], // the end is cut to the last row
      ['A1048576:A1048576', insRows(0, 1), here, '#REF!'],
      ['A1:XFD1', insCols(0, 1), here, 'B1:XFD1'],
    ]);
  });

  describe('delete rows (at, count)', () => {
    table([
      ['A3:A6', delRows(0, 2), here, 'A1:A4'], // before
      ['A3:A6', delRows(2, 2), here, 'A3:A4'], // the start is deleted
      ['A3:A6', delRows(3, 1), here, 'A3:A5'], // inside
      ['A3:A6', delRows(4, 5), here, 'A3:A4'], // the end is deleted
      ['A3:A6', delRows(3, 4), here, 'A3:A3'], // the end and more: one row left
      ['A3:A6', delRows(2, 4), here, '#REF!'], // all of it
      ['A3:A6', delRows(0, 9), here, '#REF!'],
      ['A3:A6', delRows(6, 2), here, 'A3:A6'], // after
      ['B1:C1', delCols(1, 1), here, 'B1:B1'],
      ['B1:C1', delCols(1, 2), here, '#REF!'],
      ['A:C', delCols(1, 1), here, 'A:B'],
      ['A:C', delCols(0, 3), here, '#REF!'],
      ['2:4', delRows(0, 1), here, '1:3'],
      ['2:4', delRows(1, 3), here, '#REF!'],
    ]);
  });

  describe('a reversed range is normalized only when its values change', () => {
    table([
      ['A5:A1', insRows(9, 1), here, 'A5:A1'],
      ['A5:A1', insRows(2, 1), here, 'A1:A6'],
      ['B2:A1', insCols(5, 1), here, 'B2:A1'],
      ['A5:A1', delRows(0, 1), here, 'A1:A4'],
    ]);
  });

  describe('the $ flags stay with their reference', () => {
    table([
      ['$A$3:$A$6', insRows(3, 1), here, '$A$3:$A$7'],
      ['A$3:$A6', insRows(0, 1), here, 'A$4:$A7'],
      ['$B$2:C3', insCols(0, 1), here, '$C$2:D3'],
      ['$A:C', insCols(0, 1), here, '$B:D'],
      ['$2:3', insRows(0, 1), here, '$3:4'],
    ]);
  });
});

describe('shiftFormulaReferences: which references belong to the target', () => {
  table([
    ['A1', insRows(0), here, 'A2'], // unqualified on the same sheet
    ['A1', insRows(0), elsewhere, 'A1'], // unqualified on another sheet
    ['Sheet1!A1', insRows(0), elsewhere, 'Sheet1!A2'],
    ['Sheet2!A1', insRows(0), here, 'Sheet2!A1'], // another sheet by name
    ["'Sheet1'!A1", insRows(0), elsewhere, "'Sheet1'!A2"], // quoted when it need not be
    ['SHEET1!A1', insRows(0), elsewhere, 'SHEET1!A2'], // names compare in upper case
    ['Sheet1!A1+A1', insRows(0), here, 'Sheet1!A2+A2'],
    ['Sheet1!A1+A1', insRows(0), elsewhere, 'Sheet1!A2+A1'],
    ['Sheet1!A1+Sheet2!A1', insRows(0), here, 'Sheet1!A2+Sheet2!A1'],
    ['Sheet1!A1:B2', delRows(0, 5), here, 'Sheet1!#REF!'], // the prefix stays on a deleted reference
    ['Sheet2!A1', delRows(0, 5), here, 'Sheet2!A1'],
    ['A1+Sheet1!A1', delRows(0, 1), here, '#REF!+Sheet1!#REF!'],
    ["'Sheet 1'!A1", insRows(0), { sheetName: 'Sheet 1', sameSheet: false }, "'Sheet 1'!A2"],
  ]);
});

describe('shiftFormulaReferences: renameSheet', () => {
  table([
    ['Sheet1!A1', rename('Data'), elsewhere, 'Data!A1'],
    ['Sheet1!A1:B2', rename('New Name'), elsewhere, "'New Name'!A1:B2"],
    ['SHEET1!$A$1', rename('Data'), here, 'Data!$A$1'],
    ["'Sheet1'!A1", rename('Data'), here, 'Data!A1'], // a quote that is no longer needed goes
    ['A1', rename('Data'), here, 'A1'], // unqualified references do not change
    ['Sheet2!A1', rename('Data'), here, 'Sheet2!A1'],
    ['Sheet1!A:C+Sheet1!1:3', rename('Data'), here, 'Data!A:C+Data!1:3'],
    ['Sheet1!#REF!', rename('Data'), here, 'Data!#REF!'],
    ['Sheet1!A1+Sheet1!B2', rename("It's"), here, "'It''s'!A1+'It''s'!B2"],
    ['Sheet1!A1', rename('A1'), here, "'A1'!A1"], // looks like a cell
    ['Sheet1!A1', rename('XFD1048576'), here, "'XFD1048576'!A1"],
    ['Sheet1!A1', rename('XFE1'), here, 'XFE1!A1'], // not a cell reference, so no quotes
    ['Sheet1!A1', rename('TRUE'), here, "'TRUE'!A1"],
    ['Sheet1!A1', rename('false'), here, "'false'!A1"],
    ['Sheet1!A1', rename('2024'), here, "'2024'!A1"],
    ['Sheet1!A1', rename('Q-1'), here, "'Q-1'!A1"],
    ['Sheet1!A1', rename('Q.1'), here, 'Q.1!A1'],
    ['Sheet1!A1', rename('_x'), here, '_x!A1'],
    ['Sheet1!A1', rename('Über'), here, 'Über!A1'],
    ['Sheet1!A1', rename('Sheet1'), here, 'Sheet1!A1'],
    ['Sheet1!A1', rename('sheet1'), here, 'sheet1!A1'], // only the case changes
    ['Sheet1!MyName', rename('Data'), here, 'Sheet1!MyName'], // not a reference
  ]);
});

describe('shiftFormulaReferences: removeSheet', () => {
  table([
    ['Sheet1!A1', remove, here, '#REF!'],
    ['Sheet1!A1:B2+1', remove, here, '#REF!+1'],
    ['SUM(Sheet1!A1:B2,Sheet2!A1)', remove, here, 'SUM(#REF!,Sheet2!A1)'],
    ['A1+Sheet1!A1', remove, here, 'A1+#REF!'], // unqualified references stay
    ["'Sheet1'!A1", remove, here, '#REF!'],
    ['Sheet1!#REF!', remove, here, '#REF!'],
    ['Sheet2!A1', remove, here, 'Sheet2!A1'],
    ['Sheet1!A:A', remove, elsewhere, '#REF!'],
  ]);
});

describe('shiftFormulaReferences: #REF! is stable', () => {
  const changes: FormulaChange[] = [insRows(0), delRows(0), insCols(2, 3), delCols(1, 2), rename('X'), remove];

  it('a #REF! is the same after any structural change, and a second shift changes nothing', () => {
    for (const f of ['#REF!', '#REF!+1', 'SUM(#REF!,"A1")']) {
      for (const c of [insRows(0), delRows(0), insCols(2, 3), delCols(1, 2)]) {
        expect(shiftFormulaReferences(f, c, here)).toBe(f);
      }
    }
  });

  it('a reference deleted twice stays #REF!, with or without a prefix', () => {
    const once = shiftFormulaReferences('A1+Sheet1!B2', delRows(0, 5), here);
    expect(once).toBe('#REF!+Sheet1!#REF!');
    expect(shiftFormulaReferences(once, delRows(0, 5), here)).toBe(once);
    for (const c of changes.slice(0, 4)) expect(shiftFormulaReferences(once, c, here)).toBe(once);
  });

  it('a prefixed #REF! follows a rename, and goes away with a removed sheet', () => {
    expect(shiftFormulaReferences('Sheet1!#REF!', rename('New'), here)).toBe('New!#REF!');
    expect(shiftFormulaReferences('Sheet1!#REF!', remove, here)).toBe('#REF!');
    expect(shiftFormulaReferences('#REF!', rename('New'), here)).toBe('#REF!');
    expect(shiftFormulaReferences('#REF!', remove, here)).toBe('#REF!');
  });

  it('the other error literals are copied as they are', () => {
    for (const lit of ['#NULL!', '#DIV/0!', '#VALUE!', '#NAME?', '#NUM!', '#N/A', '#SPILL!', '#CALC!']) {
      expect(shiftFormulaReferences(`${lit}+A1`, insRows(0), here)).toBe(`${lit}+A2`);
    }
  });
});

describe('isShiftableFormula and opaque formulas (PO-28)', () => {
  const opaque = [
    'Table1[Col]',
    'Table1[[#This Row],[Col]]',
    '[1]Sheet1!A1',
    "'[Book1.xlsx]Sheet1'!A1",
    '[Book1]Sheet1!A1',
    'Sheet1:Sheet3!A1',
    "'Sheet 1:Sheet 3'!A1",
    "Sheet1:'Sheet 3'!A1",
    "'Sheet 1':Sheet3!A1",
    'SUM(Sheet1:Sheet3!A1:B2)',
    'A1+Table1[Col]',
    '1+Sheet1:Sheet3!A1',
  ];
  const ordinary = [
    'A1',
    'SUM(A1:B2)',
    '"[not a reference]"',
    '"Sheet1:Sheet3!A1"',
    'Sheet1!A1:Sheet2!B2',
    '#REF!',
    'A1:B2',
    "'My Sheet'!A1",
    '',
    'IF(A1>0,"x[1]",B1)',
  ];

  it.each(opaque)('is opaque: %s', (f) => {
    expect(isShiftableFormula(f)).toBe(false);
  });

  it.each(ordinary)('is shiftable: %s', (f) => {
    expect(isShiftableFormula(f)).toBe(true);
  });

  it.each(opaque)('an opaque formula comes back unchanged for every change: %s', (f) => {
    for (const c of [insRows(0), delRows(0, 100), insCols(0), delCols(0, 100), rename('New'), remove]) {
      for (const t of [here, elsewhere]) expect(shiftFormulaReferences(f, c, t)).toBe(f);
    }
  });

  it('a string that holds [ does not make a formula opaque, and shifts as usual', () => {
    expect(shiftFormulaReferences('"[x]"&A1', insRows(0), here)).toBe('"[x]"&A2');
  });
});

describe('quoteSheetName', () => {
  it.each([
    ['Sheet1', 'Sheet1'],
    ['Data', 'Data'],
    ['_x1', '_x1'],
    ['Q.1', 'Q.1'],
    ['Über', 'Über'],
    ['数据', '数据'],
    ['Sheet 1', "'Sheet 1'"],
    ['Q-1', "'Q-1'"],
    ["It's", "'It''s'"],
    ["a''b", "'a''''b'"],
    ['2024', "'2024'"],
    ['1abc', "'1abc'"],
    ['A1', "'A1'"],
    ['a1', "'a1'"],
    ['XFD1048576', "'XFD1048576'"],
    ['XFE1', 'XFE1'],
    ['ABCD1', 'ABCD1'],
    ['A0', 'A0'],
    ['A1048577', 'A1048577'],
    ['TRUE', "'TRUE'"],
    ['false', "'false'"],
    ['True', "'True'"],
    ['TRUEX', 'TRUEX'],
    ['a!b', "'a!b'"],
    ['a,b', "'a,b'"],
    ['', "''"],
  ])('%j -> %s', (name, expected) => {
    expect(quoteSheetName(name)).toBe(expected);
  });

  it('a quoted name reads back as the same name', () => {
    for (const name of ['Sheet 1', "It's", "a''b", 'A1', 'TRUE', 'x y z']) {
      const refs = scanFormula(`${quoteSheetName(name)}!B2`).refs;
      expect(refs).toHaveLength(1);
      expect(refs[0]?.sheet).toBe(name);
    }
  });
});

describe('A1 helpers', () => {
  it('colToLetters and lettersToCol are inverse over the sheet', () => {
    expect(colToLetters(0)).toBe('A');
    expect(colToLetters(25)).toBe('Z');
    expect(colToLetters(26)).toBe('AA');
    expect(colToLetters(701)).toBe('ZZ');
    expect(colToLetters(702)).toBe('AAA');
    expect(colToLetters(16383)).toBe('XFD');
    for (let c = 0; c < 16384; c++) expect(lettersToCol(colToLetters(c))).toBe(c);
    expect(lettersToCol('xfd')).toBe(16383);
    expect(lettersToCol('XFE')).toBe(-1);
    expect(lettersToCol('')).toBe(-1);
    expect(lettersToCol('ABCD')).toBe(-1);
    expect(lettersToCol('A1')).toBe(-1);
  });

  it('scanFormula reports the positions and parts of each reference', () => {
    const f = "SUM(A1:B2)+'My Sheet'!$C$3";
    const { refs, opaque } = scanFormula(f);
    expect(opaque).toBe(false);
    expect(refs.map((r) => [f.slice(r.start, r.end), r.sheet])).toEqual([
      ['A1:B2', null],
      ["'My Sheet'!$C$3", 'My Sheet'],
    ]);
    expect(refs[1]?.body).toEqual({ kind: 'cell', a: { colAbs: true, col: 2, rowAbs: true, row: 2 }, b: null });
    expect(f.slice(refs[1]?.bodyStart, refs[1]?.end)).toBe('$C$3');
  });
});
