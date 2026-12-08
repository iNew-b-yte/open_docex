// Deterministic workbook for the probes. Shaped like LLD P3 §12.2 `workbookToUniver` output.
//
// Sheet1 layout (A1 notation):
//   A1 = 1, B1 = 2, C1 = { v: 3, f: 'A1+B1' }, D1 = text 'hello'
//   A2 = { v: 99, f: 'SUM(A1:B1)' }  <- the cached 99 is deliberately stale (SUM is 3), so a recalculation shows
//   B2 = bold, yellow fill, 'styled'
//   E1:F2 merged
//   A5 = 'row5', A6 = 'row6' ; A3 = { f: '1+1' } (formula without a cached value)
//   B5 = { v: 5, f: 'A5' }
//   Sheet2 has a reference to Sheet1: A1 = { v: 3, f: 'Sheet1!C1' }

/** @returns {object} IWorkbookData */
export function makeWorkbook(overrides = {}) {
  return {
    id: 'wb-s1',
    name: 'S1 workbook',
    appVersion: '1.5.2',
    locale: 'enUS',
    styles: {
      st1: { bl: 1, bg: { rgb: '#ffff00' } },
      st2: { ff: 'Arial', fs: 14, it: 1, cl: { rgb: '#ff0000' } },
    },
    sheetOrder: ['sh1', 'sh2', 'sh3'],
    sheets: {
      sh1: {
        id: 'sh1',
        name: 'Sheet1',
        rowCount: 30,
        columnCount: 12,
        defaultColumnWidth: 80,
        defaultRowHeight: 24,
        cellData: {
          0: {
            0: { v: 1, t: 2 },
            1: { v: 2, t: 2 },
            2: { v: 3, t: 2, f: '=A1+B1' },
            3: { v: 'hello', t: 1 },
          },
          1: {
            0: { v: 99, t: 2, f: '=SUM(A1:B1)' },
            1: { v: 'styled', t: 1, s: 'st1' },
          },
          2: { 0: { f: '=1+1' } },
          4: { 0: { v: 'row5', t: 1 }, 1: { v: 5, t: 2, f: '=A5' } },
          5: { 0: { v: 'row6', t: 1 } },
        },
        mergeData: [{ startRow: 0, endRow: 1, startColumn: 4, endColumn: 5 }],
        rowData: {},
        columnData: { 6: { w: 140 } },
        freeze: { xSplit: 0, ySplit: 0, startRow: -1, startColumn: -1 },
      },
      sh2: {
        id: 'sh2',
        name: 'Sheet2',
        rowCount: 20,
        columnCount: 8,
        cellData: { 0: { 0: { v: 3, t: 2, f: '=Sheet1!C1' } } },
      },
      sh3: { id: 'sh3', name: 'Sheet3', rowCount: 20, columnCount: 8, cellData: {} },
    },
    ...overrides,
  };
}
