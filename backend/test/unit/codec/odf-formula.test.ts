import { describe, expect, it } from 'vitest';
import { isShiftableFormula } from '@open-docex/shared/sheet';
import { a1ToOdf, COM_MICROSOFT_FUNCTIONS, odfToA1, type FormulaFindingId } from '../../../src/codec/odf-formula.js';

const conv = (odf: string, sheet = 'Data'): { f: string; findings: FormulaFindingId[] } => {
  const r = odfToA1(odf, sheet);
  return { f: r.formula, findings: r.findings };
};

describe('odfToA1', () => {
  // The rows of LLD Part 2 §14.6 "Formula conversion".
  const rows: Array<[odf: string, a1: string]> = [
    ['SUM([.A1:.B2])', 'SUM(A1:B2)'],
    ['[.$A$1]', '$A$1'],
    ['[.$A1]+[.A$1]', '$A1+A$1'],
    ['[$Sheet2.A1]', 'Sheet2!A1'],
    ["['My Sheet'.A1]", "'My Sheet'!A1"],
    ["[$'My Sheet'.A1]", "'My Sheet'!A1"],
    ['[$S.A1:$S.B2]', 'S!A1:B2'],
    ['[$S.A1:.B2]', 'S!A1:B2'],
    ['[.A:.A]', 'A:A'],
    ['[.1:.1]', '1:1'],
    ['[.$A:.$C]', '$A:$C'],
    ['[.$1:.$3]', '$1:$3'],
    ['[$Data.A:.B]', 'Data!A:B'],
    ['#REF!', '#REF!'],
    ['IF([.A1]>0;1;2)', 'IF(A1>0,1,2)'],
    ['{1;2|3;4}', '{1,2;3,4}'],
    ['SUM({1;2|3;4};5)', 'SUM({1,2;3,4},5)'],
    ['COM.MICROSOFT.STDEV.S([.B2:.B3])', 'STDEV.S(B2:B3)'],
    ['COM.MICROSOFT.IFS([.A1]>1;1;2)', 'IFS(A1>1,1,2)'],
    ['LOG10(2)+[.A1]%', 'LOG10(2)+A1%'],
    ['-[.A1]^2', '-A1^2'],
    ['[.A1]<>[.B1]', 'A1<>B1'],
  ];
  it.each(rows)('%s becomes %s', (odf, a1) => {
    expect(conv(odf)).toEqual({ f: a1, findings: [] });
  });

  it('writes a sheet name that needs quotes with the quotes doubled', () => {
    expect(conv("[$'O''Neil'.A1]+[$'a b'.B2:.C3]").f).toBe("'O''Neil'!A1+'a b'!B2:C3");
    expect(conv("[$'Q1'.A1]").f).toBe("'Q1'!A1"); // a name that looks like a cell reference needs quotes
  });

  it('turns any #REF! part into #REF! for the whole reference', () => {
    expect(conv('[$Second.#REF!]').f).toBe('#REF!');
    expect(conv('[.#REF!]+1').f).toBe('#REF!+1');
    expect(conv('SUM([.A1:.#REF!])').f).toBe('SUM(#REF!)');
    expect(conv('[#REF!]').f).toBe('#REF!');
    expect(conv('#ref!+1').f).toBe('#REF!+1'); // LibreOffice writes the literal in lower case
  });

  it('keeps every error literal in canonical case', () => {
    for (const e of ['#NULL!', '#DIV/0!', '#VALUE!', '#REF!', '#NAME?', '#NUM!', '#N/A']) {
      expect(conv(`IF([.A1];${e.toLowerCase()};1)`)).toEqual({ f: `IF(A1,${e},1)`, findings: [] });
    }
  });

  it('copies strings unchanged and never scans them', () => {
    expect(conv('"a;b|c [.A1] ~ ! COM.MICROSOFT.X("&[.A1]').f).toBe('"a;b|c [.A1] ~ ! COM.MICROSOFT.X("&A1');
    expect(conv('"say ""hi"";"&"x"').f).toBe('"say ""hi"";"&"x"');
    expect(conv('"unterminated [.A1]').f).toBe('"unterminated [.A1]');
  });

  it('does not touch numbers (the decimal separator is a dot in both syntaxes)', () => {
    expect(conv('1.5E+3+.5+2E-2+3').f).toBe('1.5E+3+.5+2E-2+3');
    expect(conv('IF([.A1]>0.5;1E5;0)').f).toBe('IF(A1>0.5,1E5,0)');
  });

  it('parses an argument separator inside a nested call', () => {
    expect(conv('IF(SUM([.A1:.A3];1)>2;MAX([.B1];[.B2]);"x;y")').f).toBe('IF(SUM(A1:A3,1)>2,MAX(B1,B2),"x;y")');
  });

  it('keeps TRUE() and NA() as written', () => {
    expect(conv('IF([.A1];TRUE();FALSE())+NA()').f).toBe('IF(A1,TRUE(),FALSE())+NA()');
  });

  describe('findings', () => {
    it('formula-3d-ref: different sheets at the two ends', () => {
      const r = conv('SUM([$Data.A1:$Second.A1])');
      expect(r.findings).toEqual(['formula-3d-ref']);
      expect(conv("SUM([$Data.A1:Second.B2])").findings).toEqual(['formula-3d-ref']);
      expect(conv('[.A1:$S.B2]').findings).toEqual(['formula-3d-ref']);
    });
    it('does not report a range whose two ends name the same sheet (any case)', () => {
      expect(conv('[$S.A1:$s.B2]')).toEqual({ f: 'S!A1:B2', findings: [] });
    });
    it('formula-operator: union and intersection', () => {
      expect(conv('SUM(([.A1:.A2]~[.B1:.B2]))').findings).toEqual(['formula-operator']);
      expect(conv('SUM([.A1:.B2]![.B1:.C2])').findings).toEqual(['formula-operator']);
    });
    it('does not mistake the ! of an error literal for the operator', () => {
      expect(conv('#DIV/0!+#REF!+#VALUE!').findings).toEqual([]);
    });
    it('formula-function: a namespaced function that is not on the known list', () => {
      expect(conv('ORG.OPENOFFICE.EASTERSUNDAY(2020)')).toEqual({ f: 'ORG.OPENOFFICE.EASTERSUNDAY(2020)', findings: ['formula-function'] });
      expect(conv('ORG.LIBREOFFICE.NOSUCH(1)').findings).toEqual(['formula-function']);
      expect(conv('COM.MICROSOFT.NOSUCH(1)').findings).toEqual(['formula-function']);
      expect(conv('COM.SUN.STAR.SHEET.ADDIN.ANALYSIS.GETWEEKNUM(1)').findings).toEqual(['formula-function']);
    });
    it('does not report a function whose name merely contains a dot', () => {
      expect(conv('STDEV.S([.A1:.A3])+LEGACY.CHIDIST(1;2)+NETWORKDAYS.INTL(1;2)').findings).toEqual([]);
    });
    it('external-link: a reference to another file', () => {
      const r = conv("['file:///C:/other.ods'#$Sheet1.A1]+1");
      expect(r.findings).toEqual(['external-link']);
    });
    it('reports each finding once, in the order first seen', () => {
      const r = conv('ORG.OPENOFFICE.X(1)+SUM([$A.A1:$B.A1])+[.A1]~[.B1]+ORG.OPENOFFICE.Y(1)');
      expect(r.findings).toEqual(['formula-function', 'formula-3d-ref', 'formula-operator']);
    });
  });

  it('passes a bracket that is not an ODF reference through unchanged, so the shifter flags it', () => {
    const r = conv('[1]sheet1!a1+1');
    expect(r).toEqual({ f: '[1]sheet1!a1+1', findings: [] });
    expect(isShiftableFormula(r.f)).toBe(false);
    expect(conv('SUM(table1[col])').f).toBe('SUM(table1[col])');
    expect(conv('[unterminated').f).toBe('[unterminated');
  });

  it('handles an unterminated quote in a reference without throwing', () => {
    expect(() => conv("[$'oops.A1]")).not.toThrow();
  });

  it('returns what it can for a formula with a mixed-kind range', () => {
    expect(conv('[.A1:.B]').f).toBe('[.A1:.B]');
  });
});

describe('a1ToOdf', () => {
  const rows: Array<[a1: string, odf: string]> = [
    ['SUM(A1:B2)', 'SUM([.A1:.B2])'],
    ['$A$1', '[.$A$1]'],
    ['$A1+A$1', '[.$A1]+[.A$1]'],
    ['Sheet2!A1', '[$Sheet2.A1]'],
    ["'My Sheet'!A1", "[$'My Sheet'.A1]"],
    ['S!A1:B2', '[$S.A1:.B2]'],
    ['A:A', '[.A:.A]'],
    ['1:1', '[.1:.1]'],
    ['$A:$C', '[.$A:.$C]'],
    ['$1:$3', '[.$1:.$3]'],
    ['Data!A:B', '[$Data.A:.B]'],
    ['#REF!', '#REF!'],
    ['IF(A1>0,1,2)', 'IF([.A1]>0;1;2)'],
    ['{1,2;3,4}', '{1;2|3;4}'],
    ['SUM({1,2;3,4},5)', 'SUM({1;2|3;4};5)'],
    ['STDEV.S(B2:B3)', 'COM.MICROSOFT.STDEV.S([.B2:.B3])'],
    ['IFS(A1>1,1,2)', 'COM.MICROSOFT.IFS([.A1]>1;1;2)'],
    ['LOG10(2)+A1%', 'LOG10(2)+[.A1]%'],
    ['-A1^2', '-[.A1]^2'],
    ['A1<>B1', '[.A1]<>[.B1]'],
  ];
  it.each(rows)('%s becomes %s', (a1, odf) => {
    expect(a1ToOdf(a1, 'Data')).toBe(odf);
  });

  it('writes sheet names with the quotes doubled, and absolute for another sheet', () => {
    expect(a1ToOdf("'O''Neil'!A1+'a b'!B2:C3", 'Data')).toBe("[$'O''Neil'.A1]+[$'a b'.B2:.C3]");
    expect(a1ToOdf("'Q1'!A1", 'Data')).toBe("[$'Q1'.A1]");
    expect(a1ToOdf('Data!A1', 'Data')).toBe('[$Data.A1]'); // a qualified reference to the host sheet stays qualified
  });

  it('quotes a sheet name the way LibreOffice does: a plain identifier bare, anything else in quotes', () => {
    const cases: Array<[name: string, a1: string, odf: string]> = [
      ['Sheet1', 'Sheet1!A1', '[$Sheet1.A1]'],
      ['A_B', 'A_B!A1', '[$A_B.A1]'],
      ['Äb', 'Äb!A1', '[$Äb.A1]'],
      ['Q1', "'Q1'!A1", "[$'Q1'.A1]"], // looks like a cell
      ['a1', "'a1'!A1", "[$'a1'.A1]"],
      ['R1C1', 'R1C1!A1', "[$'R1C1'.A1]"], // looks like an R1C1 address: quoted in ODF only
      ['TRUE', "'TRUE'!A1", "[$'TRUE'.A1]"],
      ['2024', "'2024'!A1", "[$'2024'.A1]"],
      ['Sheet.1', 'Sheet.1!A1', "[$'Sheet.1'.A1]"], // a dot: quoted in ODF only
      ['My-Sheet', "'My-Sheet'!A1", "[$'My-Sheet'.A1]"],
      ['Data 2', "'Data 2'!A1", "[$'Data 2'.A1]"],
      ["It's", "'It''s'!A1", "[$'It''s'.A1]"],
    ];
    for (const [name, a1, odf] of cases) {
      expect(a1ToOdf(a1, 'Data'), name).toBe(odf);
      expect(odfToA1(odf, 'Data').formula, name).toBe(a1);
    }
  });

  it('turns a #REF! reference into #REF!', () => {
    expect(a1ToOdf('Sheet2!#REF!', 'Data')).toBe('#REF!');
    expect(a1ToOdf('SUM(#REF!)+1', 'Data')).toBe('SUM(#REF!)+1');
  });

  it('copies strings unchanged and never scans them', () => {
    expect(a1ToOdf('"A1, B2; Sheet1!A1 STDEV.S("&A1', 'Data')).toBe('"A1, B2; Sheet1!A1 STDEV.S("&[.A1]');
    expect(a1ToOdf('"say ""hi"",1"&A1', 'Data')).toBe('"say ""hi"",1"&[.A1]');
  });

  it('does not read a function name or a number as a reference', () => {
    expect(a1ToOdf('LOG10(2)+ATAN2(1,2)+SUM1(A1)', 'Data')).toBe('LOG10(2)+ATAN2(1;2)+SUM1([.A1])');
    expect(a1ToOdf('1.5E+3+2E-2+ABCD1+XFE1+A0', 'Data')).toBe('1.5E+3+2E-2+ABCD1+XFE1+A0');
    expect(a1ToOdf('XFD1048576+XFD1', 'Data')).toBe('[.XFD1048576]+[.XFD1]');
  });

  it('writes a comma inside parentheses that are not a call as the union operator', () => {
    expect(a1ToOdf('SUM((A1:A2,B1:B2))', 'Data')).toBe('SUM(([.A1:.A2]~[.B1:.B2]))');
    expect(a1ToOdf('SUM((A1+1),2)', 'Data')).toBe('SUM(([.A1]+1);2)');
  });

  it('leaves a formula with a 3-D prefix or a bracket for the caller to refuse', () => {
    expect(isShiftableFormula('SUM(Sheet1:Sheet3!A1)')).toBe(false);
    expect(() => a1ToOdf('SUM(Sheet1:Sheet3!A1)', 'Data')).not.toThrow();
    expect(() => a1ToOdf('Table1[Col]', 'Data')).not.toThrow();
  });

  it('keeps TRUE, FALSE and names as written', () => {
    expect(a1ToOdf('IF(A1,TRUE,FALSE())+MyName', 'Data')).toBe('IF([.A1];TRUE;FALSE())+MyName');
  });
});

describe('odfToA1 and a1ToOdf round trip', () => {
  // Formulas as LibreOffice writes them (from the sheet fixtures and from LibreOffice's own xlsx import).
  const odfFormulas = [
    '[.B2]*[.C2]',
    'SUM([.B2:.B3])',
    'SUM([.$B$2:.$B$3])',
    '[$Second.A1]*2',
    "[$'My Sheet'.A1]+[$'O''Neil'.A1]",
    'SUM([$Second.A1:.B2])',
    'IF([.B2]>1;"big; ok";"small")&" x"',
    'SUM([.A:.A])',
    'SUM([.1:.1])',
    'COM.MICROSOFT.STDEV.S([.B2:.B3])',
    'COM.MICROSOFT.IFS([.B2]>100;1;[.B2]>0;2)',
    'COM.MICROSOFT.CONCAT("a";"b")',
    'IFERROR(1/0;"x")',
    'SUM({1;2|3;4})',
    'IF([.A1];TRUE();FALSE())',
    'SUM([.A1];[.A2])+LOG10(2)',
    '[.$A$1:.$C$3]',
    'NETWORKDAYS(1;2)+COM.MICROSOFT.NETWORKDAYS.INTL(1;2)',
    'SUM([$Data.A:.B])',
    '#REF!+1',
  ];
  it.each(odfFormulas)('a1ToOdf(odfToA1(%s)) is the same formula', (odf) => {
    const r = odfToA1(odf, 'Data');
    expect(r.findings).toEqual([]);
    expect(a1ToOdf(r.formula, 'Data')).toBe(odf);
  });

  it.each(['SUM(A1:B2)', "'My Sheet'!$A$1+Second!B2:C3", 'IFS(A1>1,1,2)+STDEV.S(A:A)', '{1,2;3,4}', 'A1&"x,y;z"'])(
    'odfToA1(a1ToOdf(%s)) is the same formula',
    (a1) => {
      expect(odfToA1(a1ToOdf(a1, 'Data'), 'Data').formula).toBe(a1);
    },
  );
});

describe('COM_MICROSOFT_FUNCTIONS', () => {
  it('holds the names LibreOffice 26.8.3.1 wrote with the namespace, and no native ODF function', () => {
    expect(COM_MICROSOFT_FUNCTIONS.size).toBe(99);
    for (const n of ['IFS', 'STDEV.S', 'CONCAT', 'XLOOKUP', 'CEILING', 'FLOOR', 'NETWORKDAYS.INTL', 'ERF.PRECISE']) expect(COM_MICROSOFT_FUNCTIONS.has(n), n).toBe(true);
    for (const n of ['SUM', 'IFNA', 'XOR', 'DAYS', 'CONCATENATE', 'STDEV', 'SORT', 'FILTER']) expect(COM_MICROSOFT_FUNCTIONS.has(n), n).toBe(false);
  });
  it('is in upper case', () => {
    for (const n of COM_MICROSOFT_FUNCTIONS) expect(n).toBe(n.toUpperCase());
  });
});
