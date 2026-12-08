/**
 * Chunking and assembly by row ranges (LLD Part 1 §9.8): 500 rows and 256 KiB per chunk, a single
 * oversize row, styles split by size, and the rejections of `assemble`.
 */
import { describe, expect, it } from 'vitest';
import { OpenDocexError } from '../../src/errors/index.js';
import type { Chunk, ChunkLimits } from '../../src/ot/index.js';
import { DEFAULT_CHUNK_LIMITS } from '../../src/ot/index.js';
import { assembleSheet, chunkSheet } from '../../src/sheet/chunk.js';
import type { SheetChunkData } from '../../src/sheet/chunk.js';
import type { Cell, Style, Workbook } from '../../src/sheet/model.js';
import { utf8Length } from '../../src/util/index.js';
import { canon, fcell, rect, sheet, tp1Base, workbook, STYLE_BOLD } from './fixtures.js';

type Data = SheetChunkData;
type RowsData = Extract<Data, { part: 'rows' }>;
type StylesData = Extract<Data, { part: 'styles' }>;

const bytes = (d: Data): number => utf8Length(JSON.stringify(d));
const rowsChunks = (cs: Chunk<Data>[]): Array<Chunk<RowsData>> => cs.filter((c) => c.data.part === 'rows') as Array<Chunk<RowsData>>;
const stylesChunks = (cs: Chunk<Data>[]): Array<Chunk<StylesData>> => cs.filter((c) => c.data.part === 'styles') as Array<Chunk<StylesData>>;

/** A sheet with `n` populated rows, `cols` cells each, with the text `pad` in every cell. */
function tall(n: number, cols = 1, pad = ''): Workbook {
  const cells: Record<string, Cell> = {};
  for (let r = 0; r < n; r++) for (let c = 0; c < cols; c++) cells[`${String(r)},${String(c)}`] = { v: pad === '' ? r * 1000 + c : `${pad}${String(r)}` };
  return workbook([sheet('s', 'S', 'a', Math.max(n, 1), Math.max(cols, 1), cells)]);
}

function invalid(chunks: unknown): void {
  try {
    assembleSheet(chunks as Chunk<Data>[]);
  } catch (e) {
    expect(OpenDocexError.is(e, 'PROTOCOL_INVALID_MESSAGE')).toBe(true);
    return;
  }
  throw new Error('expected PROTOCOL_INVALID_MESSAGE');
}

describe('chunkSheet: the layout', () => {
  it('chunk 0 is the workbook part, with every sheet and no cells', () => {
    const wb = tp1Base();
    const chunks = chunkSheet(wb, DEFAULT_CHUNK_LIMITS);
    const head = chunks[0] as Chunk<Data>;
    expect(head.seq).toBe(0);
    expect(head.data.kind).toBe('sheet');
    expect(head.data.part).toBe('workbook');
    const sheets = (head.data as Extract<Data, { part: 'workbook' }>).sheets;
    expect(sheets.map((s) => s.id)).toEqual(['sa', 'sb']);
    for (const s of sheets) expect('cells' in s).toBe(false);
    expect(sheets[0]).toMatchObject({ name: 'Alpha', order: 'a', rowCount: 5, colCount: 5, frozen: { rows: 1, cols: 1 }, merges: [rect(0, 0, 1, 1)] });
    expect(sheets[0]?.colWidths).toEqual({ '1': 80 });
    expect(sheets[1]?.rowHeights).toEqual({ '1': 25 });
  });

  it('then the styles, then the populated rows of each sheet in order, with seq 0…n-1', () => {
    const chunks = chunkSheet(tp1Base(), DEFAULT_CHUNK_LIMITS);
    expect(chunks.map((c) => c.seq)).toEqual(chunks.map((_, i) => i));
    expect(chunks.map((c) => c.data.part)).toEqual(['workbook', 'styles', 'rows', 'rows']);
    expect(stylesChunks(chunks)[0]?.data.styles).toEqual({ st1: STYLE_BOLD, st2: { fill: { color: '#ffcc00' } } });
    const [a, b] = rowsChunks(chunks) as [Chunk<RowsData>, Chunk<RowsData>];
    expect([a.data.sheetId, b.data.sheetId]).toEqual(['sa', 'sb']);
    expect(a.data.rows.map((r) => r[0])).toEqual([0, 1, 2, 3, 4]);
    expect(a.data.rows[0]).toEqual([0, [[0, { v: 1 }], [1, { v: 2, s: 'st1' }]]]);
    expect(a.data.rows[4]?.[1].map((c) => c[0])).toEqual([0, 4]);
  });

  it('skips empty rows, and gives no rows chunk to a sheet with no cells', () => {
    const wb = workbook([sheet('a', 'A', 'a', 1048576, 3, { '0,0': { v: 1 }, '1000000,2': { v: 2 } }), sheet('b', 'B', 'b', 9, 9)]);
    const chunks = chunkSheet(wb, DEFAULT_CHUNK_LIMITS);
    expect(chunks.map((c) => c.data.part)).toEqual(['workbook', 'rows']);
    expect(rowsChunks(chunks)[0]?.data.rows.map((r) => r[0])).toEqual([0, 1000000]);
  });

  it('has no styles chunk when there are no styles', () => {
    const chunks = chunkSheet(workbook([sheet('a', 'A', 'a', 1, 1, { '0,0': { v: 1 } })]), DEFAULT_CHUNK_LIMITS);
    expect(chunks.map((c) => c.data.part)).toEqual(['workbook', 'rows']);
  });

  it('writes rows and columns in ascending order, whatever order the maps were built in', () => {
    const wb = workbook([sheet('a', 'A', 'a', 20, 20, { '10,5': { v: 1 }, '2,15': { v: 2 }, '2,3': { v: 3 }, '9,0': { v: 4 } })]);
    const rows = rowsChunks(chunkSheet(wb, DEFAULT_CHUNK_LIMITS))[0]?.data.rows;
    expect(rows?.map((r) => r[0])).toEqual([2, 9, 10]);
    expect(rows?.[0]?.[1].map((c) => c[0])).toEqual([3, 15]);
  });

  it('a workbook with a single empty sheet is one chunk', () => {
    expect(chunkSheet(workbook([sheet('a', 'A', 'a', 1, 1)]), DEFAULT_CHUNK_LIMITS)).toHaveLength(1);
  });

  it('does not change the workbook', () => {
    const wb = tp1Base();
    const before = canon(wb);
    chunkSheet(wb, DEFAULT_CHUNK_LIMITS);
    expect(canon(wb)).toBe(before);
  });
});

describe('chunkSheet: the limits, 500 rows and 256 KiB', () => {
  it('splits 1200 rows into chunks of 500, 500 and 200', () => {
    const chunks = chunkSheet(tall(1200), DEFAULT_CHUNK_LIMITS);
    expect(rowsChunks(chunks).map((c) => c.data.rows.length)).toEqual([500, 500, 200]);
    for (const c of chunks) expect(bytes(c.data)).toBeLessThanOrEqual(DEFAULT_CHUNK_LIMITS.maxBytes);
  });

  it('exactly 500 rows is one chunk, and 501 is two', () => {
    expect(rowsChunks(chunkSheet(tall(500), DEFAULT_CHUNK_LIMITS))).toHaveLength(1);
    expect(rowsChunks(chunkSheet(tall(501), DEFAULT_CHUNK_LIMITS)).map((c) => c.data.rows.length)).toEqual([500, 1]);
  });

  it('closes a chunk before it passes 256 KiB, before the row count is reached', () => {
    // About 1 KiB a row: far fewer than 500 rows fit.
    const wb = tall(1000, 1, 'x'.repeat(1000));
    const chunks = rowsChunks(chunkSheet(wb, DEFAULT_CHUNK_LIMITS));
    expect(chunks.length).toBeGreaterThan(3);
    for (const c of chunks) {
      expect(bytes(c.data)).toBeLessThanOrEqual(262144);
      expect(c.data.rows.length).toBeLessThan(500);
    }
    expect(chunks.reduce((n, c) => n + c.data.rows.length, 0)).toBe(1000);
  });

  it('is exact at the byte limit: a chunk of k rows fits maxBytes == its size, and not maxBytes - 1', () => {
    const wb = tall(10, 2);
    const whole = chunkSheet(wb, { ...DEFAULT_CHUNK_LIMITS, sheetRows: 4 });
    const four = rowsChunks(whole)[0] as Chunk<RowsData>;
    expect(four.data.rows).toHaveLength(4);
    const size = bytes(four.data);
    const fits = rowsChunks(chunkSheet(wb, { textBlocks: 1, sheetRows: 500, maxBytes: size }));
    expect(fits[0]?.data.rows).toHaveLength(4);
    expect(bytes((fits[0] as Chunk<RowsData>).data)).toBe(size);
    const tighter = rowsChunks(chunkSheet(wb, { textBlocks: 1, sheetRows: 500, maxBytes: size - 1 }));
    expect(tighter[0]?.data.rows).toHaveLength(3);
    for (const c of tighter) expect(bytes(c.data)).toBeLessThanOrEqual(size - 1);
  });

  it('a single oversize row has a chunk of its own, and the rows around it do not', () => {
    const cells: Record<string, Cell> = { '0,0': { v: 1 }, '2,0': { v: 3 } };
    for (let c = 0; c < 400; c++) cells[`1,${String(c)}`] = { v: 'y'.repeat(1000) }; // about 400 KB
    const wb = workbook([sheet('s', 'S', 'a', 3, 400, cells)]);
    const chunks = rowsChunks(chunkSheet(wb, DEFAULT_CHUNK_LIMITS));
    expect(chunks.map((c) => c.data.rows.map((r) => r[0]))).toEqual([[0], [1], [2]]);
    expect(bytes((chunks[1] as Chunk<RowsData>).data)).toBeGreaterThan(262144);
    for (const i of [0, 2]) expect(bytes((chunks[i] as Chunk<RowsData>).data)).toBeLessThanOrEqual(262144);
    // The big row alone, then more rows: still one row per oversize chunk.
    const two = chunkSheet(workbook([sheet('s', 'S', 'a', 2, 400, { ...cells, '1,0': { v: 'z'.repeat(32767) } })]), { ...DEFAULT_CHUNK_LIMITS, maxBytes: 100 });
    expect(rowsChunks(two).every((c) => c.data.rows.length === 1)).toBe(true);
  });

  it('a row count of 1 gives a chunk for each row, and a count below 1 is treated as 1', () => {
    expect(rowsChunks(chunkSheet(tall(5), { ...DEFAULT_CHUNK_LIMITS, sheetRows: 1 }))).toHaveLength(5);
    expect(rowsChunks(chunkSheet(tall(5), { ...DEFAULT_CHUNK_LIMITS, sheetRows: 0 }))).toHaveLength(5);
  });

  it('a chunk never spans two sheets', () => {
    const wb = workbook([sheet('a', 'A', 'a', 3, 1, { '0,0': { v: 1 } }), sheet('b', 'B', 'b', 3, 1, { '0,0': { v: 2 } })]);
    const chunks = rowsChunks(chunkSheet(wb, DEFAULT_CHUNK_LIMITS));
    expect(chunks.map((c) => c.data.sheetId)).toEqual(['a', 'b']);
  });

  it('splits the styles by size, and a style that is larger than the limit is alone', () => {
    const styles: Record<string, Style> = {};
    for (let i = 0; i < 200; i++) styles[`style${String(i)}`] = { font: { family: 'Arial', size: 10 + (i % 5), bold: i % 2 === 0, color: '#112233' }, numFmt: `0.${'0'.repeat(i % 20)}` };
    const wb = workbook([sheet('a', 'A', 'a', 1, 1)], styles);
    const l: ChunkLimits = { ...DEFAULT_CHUNK_LIMITS, maxBytes: 2000 };
    const chunks = stylesChunks(chunkSheet(wb, l));
    expect(chunks.length).toBeGreaterThan(5);
    for (const c of chunks) expect(bytes(c.data)).toBeLessThanOrEqual(2000);
    expect(chunks.reduce((n, c) => n + Object.keys(c.data.styles).length, 0)).toBe(200);
    // One style bigger than the limit still goes out, alone.
    const tiny = stylesChunks(chunkSheet(wb, { ...DEFAULT_CHUNK_LIMITS, maxBytes: 50 }));
    expect(tiny.every((c) => Object.keys(c.data.styles).length === 1)).toBe(true);
    expect(tiny).toHaveLength(200);
  });

  it('keeps every chunk within the limit for a mix of rows, styles and sheets at several limits', () => {
    const wb = tp1Base();
    for (const maxBytes of [100, 300, 1000, 5000, 262144]) {
      for (const sheetRows of [1, 2, 500]) {
        const chunks = chunkSheet(wb, { textBlocks: 200, sheetRows, maxBytes });
        chunks.forEach((c, i) => {
          expect(c.seq).toBe(i);
          if (bytes(c.data) > maxBytes) {
            // Only a unit that is alone may pass the limit: the workbook part, one style or one row.
            const d = c.data;
            expect(d.part === 'workbook' || (d.part === 'styles' && Object.keys(d.styles).length === 1) || (d.part === 'rows' && d.rows.length === 1)).toBe(true);
          }
        });
      }
    }
  });
});

describe('assembleSheet', () => {
  it('rebuilds the workbook from its chunks, for several limits', () => {
    const wbs = [tp1Base(), tall(1200), tall(7, 3, 'abc'), workbook([sheet('a', 'A', 'a', 1, 1)]), workbook([sheet('b', 'B', 'b', 2, 2), sheet('a', 'A', 'z', 2, 2, { '1,1': fcell('A1', 1) })])];
    for (const wb of wbs) {
      for (const l of [DEFAULT_CHUNK_LIMITS, { textBlocks: 200, sheetRows: 1, maxBytes: 100 }, { textBlocks: 200, sheetRows: 3, maxBytes: 600 }]) {
        expect(canon(assembleSheet(chunkSheet(wb, l)))).toBe(canon(wb));
      }
    }
  });

  it('works through a JSON round trip, as chunks that came over the wire', () => {
    const wb = tp1Base();
    const wire = JSON.parse(JSON.stringify(chunkSheet(wb, { textBlocks: 200, sheetRows: 2, maxBytes: 262144 }))) as Chunk<Data>[];
    const got = assembleSheet(wire);
    expect(canon(got)).toBe(canon(wb));
    expect(Object.getPrototypeOf(got.sheets[0]?.cells)).toBe(null);
    expect(Object.getPrototypeOf(got.styles)).toBe(null);
  });

  it('does not change the chunks it is given', () => {
    const chunks = chunkSheet(tp1Base(), { textBlocks: 200, sheetRows: 2, maxBytes: 262144 });
    const before = JSON.stringify(chunks);
    assembleSheet(chunks);
    expect(JSON.stringify(chunks)).toBe(before);
  });


  describe('rejects with PROTOCOL_INVALID_MESSAGE', () => {
    type Raw = Array<{ seq: unknown; data: Record<string, unknown> }>;
    type RowList = Array<[unknown, Array<[unknown, unknown]>]>;
    const good = (): Raw =>
      JSON.parse(JSON.stringify(chunkSheet(tp1Base(), { textBlocks: 200, sheetRows: 2, maxBytes: 262144 }))) as Raw;
    /** Changes a copy of the good chunks in place, and expects `assemble` to reject the result. */
    const mut = (f: (c: Raw) => void): void => {
      const c = good();
      f(c);
      invalid(c);
    };
    /** Builds a different list of chunks from the good ones, and expects `assemble` to reject it. */
    const swap = (f: (c: Raw) => unknown): void => {
      invalid(f(good()));
    };
    const rows = (c: Raw, i: number): RowList => (c[i] as unknown as { data: { rows: RowList } }).data.rows;
    const sheets = (c: Raw): Array<Record<string, unknown>> => (c[0] as unknown as { data: { sheets: Array<Record<string, unknown>> } }).data.sheets;
    const head = (c: Raw, i: number): Record<string, unknown> => (c[i] as { data: Record<string, unknown> }).data;

    it('no chunks, or not an array', () => {
      invalid([]);
      invalid(undefined);
      invalid(null);
      invalid('x');
      invalid({});
      invalid(5);
    });

    it('a chunk that is not an object with seq and a sheet data object', () => {
      invalid([null]);
      invalid([5]);
      invalid([{}]);
      invalid([{ seq: 0 }]);
      invalid([{ seq: 0, data: null }]);
      invalid([{ seq: 0, data: [] }]);
      invalid([{ seq: 0, data: { kind: 'text', part: 'workbook', sheets: [] } }]);
    });

    it('a gap in seq, a repeated seq, a seq that does not start at 0, a seq that is not a number', () => {
      mut((c) => {
        (c[1] as { seq: unknown }).seq = 5;
      });
      mut((c) => {
        (c[2] as { seq: unknown }).seq = 1;
      });
      swap((c) => c.slice(1));
      swap((c) => c.map((x) => ({ ...x, seq: (x.seq as number) + 1 })));
      mut((c) => {
        (c[0] as { seq: unknown }).seq = '0';
      });
    });

    it('part 0 that is not the workbook, or has no sheets list', () => {
      mut((c) => {
        head(c, 0).part = 'styles';
      });
      mut((c) => {
        head(c, 0).part = 'rows';
      });
      mut((c) => {
        head(c, 0).sheets = 'x';
      });
      mut((c) => {
        delete head(c, 0).sheets;
      });
      swap((c) => [c[2], c[0], c[1]]);
    });

    it('an unknown part, or a second workbook part', () => {
      mut((c) => {
        head(c, 2).part = 'cells';
      });
      mut((c) => {
        head(c, 1).part = 'workbook';
      });
    });

    it('a rows chunk for a sheet that is not in the workbook, or with a bad sheetId or rows', () => {
      mut((c) => {
        head(c, 2).sheetId = 'nope';
      });
      mut((c) => {
        head(c, 2).sheetId = 5;
      });
      mut((c) => {
        delete head(c, 2).sheetId;
      });
      mut((c) => {
        head(c, 2).rows = 'x';
      });
      mut((c) => {
        delete head(c, 2).rows;
      });
    });

    it('rows that are not ascending, or repeat a row', () => {
      mut((c) => {
        rows(c, 2).reverse();
      });
      mut((c) => {
        // The first row of the next chunk of the same sheet repeats the last row of this one.
        (rows(c, 3)[0] as [unknown, unknown])[0] = (rows(c, 2)[1] as [unknown, unknown])[0];
      });
      swap((c) => {
        c.splice(3, 0, JSON.parse(JSON.stringify(c[2])) as Raw[number]);
        return c;
      });
      mut((c) => {
        (rows(c, 2)[1] as [unknown, unknown])[0] = (rows(c, 2)[0] as [unknown, unknown])[0];
      });
    });

    it('a row index or column index that is not a safe integer of at least 0', () => {
      for (const bad of [-1, 1.5, '1', null, 2 ** 53]) {
        mut((c) => {
          (rows(c, 2)[0] as [unknown, unknown])[0] = bad;
        });
        mut((c) => {
          ((rows(c, 2)[0] as [unknown, Array<[unknown, unknown]>])[1][0] as [unknown, unknown])[0] = bad;
        });
      }
    });

    it('columns that are not ascending, or repeat', () => {
      mut((c) => {
        (rows(c, 2)[0] as [unknown, unknown[]])[1].reverse();
      });
      mut((c) => {
        const cells = (rows(c, 2)[0] as [unknown, Array<[unknown, unknown]>])[1];
        (cells[1] as [unknown, unknown])[0] = (cells[0] as [unknown, unknown])[0];
      });
    });

    it('a row or a cell with the wrong shape', () => {
      const bad = (value: unknown): void =>
        mut((c) => {
          (rows(c, 2) as unknown[])[0] = value;
        });
      bad(5);
      bad([1]);
      bad([1, 'x', 3]);
      bad([1, 'x']);
      bad(null);
      const badCell = (value: unknown): void =>
        mut((c) => {
          ((rows(c, 2)[0] as [unknown, unknown[]])[1])[0] = value;
        });
      badCell(5);
      badCell([1]);
      badCell([1, {}, 3]);
      badCell(null);
    });

    it('a style table that is not an object, or repeats a style id', () => {
      mut((c) => {
        head(c, 1).styles = [];
      });
      mut((c) => {
        head(c, 1).styles = 'x';
      });
      swap((c) => {
        c.splice(2, 0, JSON.parse(JSON.stringify(c[1])) as Raw[number]);
        return c.map((x, i) => ({ ...x, seq: i }));
      });
    });

    it('a workbook that does not validate: the same checks as validateWorkbook', () => {
      const set = (i: number, key: string, value: unknown): void =>
        mut((c) => {
          (sheets(c)[i] as Record<string, unknown>)[key] = value;
        });
      set(0, 'rowCount', 0);
      set(0, 'rowCount', 2); // a cell is outside the sheet
      set(0, 'name', 'a:b');
      set(1, 'id', 'sa'); // a duplicate id
      set(0, 'merges', [rect(0, 0, 9, 9)]);
      set(0, 'frozen', null);
      mut((c) => {
        head(c, 0).sheets = [];
      });
      mut((c) => {
        head(c, 0).sheets = [null];
      });
      mut((c) => {
        head(c, 0).sheets = ['x'];
      });
      const setCell = (cell: unknown): void =>
        mut((c) => {
          ((rows(c, 2)[0] as [unknown, Array<[unknown, unknown]>])[1][0] as [unknown, unknown])[1] = cell;
        });
      setCell({ v: 'x'.repeat(32768) });
      setCell({ s: 'no-such-style' });
      setCell({ f: '=A1' });
      setCell('x');
      mut((c) => {
        (head(c, 1).styles as Record<string, unknown>).st1 = { fill: { color: 'red' } };
      });
    });
  });
});
