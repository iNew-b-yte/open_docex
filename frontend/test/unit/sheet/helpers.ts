/**
 * Test helpers for the sheet editor: a model like the S1 fixture workbook, a headless Univer
 * (core + formula engine + sheets, no UI) that runs under Vitest, and a harness that plays the
 * sync client's part for the bridge. The full UI plugin set cannot run in jsdom (no canvas
 * context: `Error: context is not support`, probed in V2-05), so the UI-only parts (menus, the
 * cell editor, rendering) are not covered here.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { CommandType, LocaleType, Univer, UniverInstanceType } from '@univerjs/core';
import type { IWorkbookData, Workbook as UniverWorkbook } from '@univerjs/core';
import { FUniver } from '@univerjs/core/facade';
import { UniverFormulaEnginePlugin } from '@univerjs/engine-formula';
import { UniverSheetsPlugin } from '@univerjs/sheets';
import '@univerjs/sheets/facade';
import { SheetOtType } from '@open-docex/shared/sheet';
import type { SheetOp, Workbook } from '@open-docex/shared/sheet';
import { workbookToUniver } from '../../../src/sheet/mapping.js';
import { UniverBridge, type UniverBridgeDeps } from '../../../src/sheet/UniverBridge.js';
import { workbookReader, type WorkbookReader } from '../../../src/sheet/univerPorts.js';

export const CLIENT_ID = 'AAAAAAAAAAAAAAAAAAAAAA';

/**
 * The model of the S1 fixture workbook (`spikes/S1/src/fixture-data.js`), with sizes in pt:
 *   Sheet1 (sh1, 30 × 12): A1 = 1, B1 = 2, C1 = { v: 3, f: A1+B1 }, D1 = 'hello', A2 = { v: 99, f: SUM(A1:B1) },
 *   B2 = 'styled' (bold, yellow), A3 = { f: 1+1 }, A5 = 'row5', B5 = { v: 5, f: A5 }, A6 = 'row6', E1:F2 merged,
 *   column G 105 pt (140 px). Sheet2 (sh2, 20 × 8): A1 = { v: 3, f: Sheet1!C1 }. Sheet3 (sh3, 20 × 8): empty.
 */
export function fixtureModel(): Workbook {
  return SheetOtType.deserializeSnapshot({
    sheets: [
      {
        id: 'sh1',
        name: 'Sheet1',
        order: 'a',
        rowCount: 30,
        colCount: 12,
        cells: {
          '0': { '0': { v: 1 }, '1': { v: 2 }, '2': { v: 3, f: 'A1+B1' }, '3': { v: 'hello' } },
          '1': { '0': { v: 99, f: 'SUM(A1:B1)' }, '1': { v: 'styled', s: 'st1' } },
          '2': { '0': { f: '1+1' } },
          '4': { '0': { v: 'row5' }, '1': { v: 5, f: 'A5' } },
          '5': { '0': { v: 'row6' } },
        },
        merges: [{ r0: 0, c0: 4, r1: 1, c1: 5 }],
        colWidths: { '6': 105 },
        rowHeights: {},
        frozen: { rows: 0, cols: 0 },
      },
      {
        id: 'sh2',
        name: 'Sheet2',
        order: 'b',
        rowCount: 20,
        colCount: 8,
        cells: { '0': { '0': { v: 3, f: 'Sheet1!C1' } } },
        merges: [],
        colWidths: {},
        rowHeights: {},
        frozen: { rows: 0, cols: 0 },
      },
      { id: 'sh3', name: 'Sheet3', order: 'c', rowCount: 20, colCount: 8, cells: {}, merges: [], colWidths: {}, rowHeights: {}, frozen: { rows: 0, cols: 0 } },
    ],
    styles: {
      st1: { font: { bold: true }, fill: { color: '#ffff00' } },
      st2: { font: { family: 'Arial', size: 14, italic: true, color: '#ff0000' } },
    },
  });
}

/** A Univer with the core, formula engine and sheets plugins only: no UI, so it runs in jsdom. */
export interface Headless {
  readonly univer: Univer;
  readonly api: FUniver;
  readonly unitId: string;
  readonly workbook: UniverWorkbook;
  readonly reader: WorkbookReader;
  dispose(): void;
}

/** Boots a headless Univer on `model`. */
export function headless(model: Workbook, unitId = 'wb-s1'): Headless {
  const univer = new Univer({ locale: LocaleType.EN_US, locales: {} });
  univer.registerPlugin(UniverFormulaEnginePlugin, { notExecuteFormula: true });
  univer.registerPlugin(UniverSheetsPlugin, { notExecuteFormula: true });
  const data: IWorkbookData = workbookToUniver(model, unitId);
  const workbook = univer.createUnit<IWorkbookData, UniverWorkbook>(UniverInstanceType.UNIVER_SHEET, data);
  const api = FUniver.newAPI(univer);
  return { univer, api, unitId, workbook, reader: workbookReader(workbook), dispose: () => univer.dispose() };
}

/** The part of a sync client the bridge sees: a shadow that follows the local ops, and the ops the bridge sent. */
export interface Harness extends Headless {
  readonly bridge: UniverBridge;
  /** Every batch the bridge passed to `onLocalOps`. */
  readonly local: SheetOp[][];
  /** The shadow: `SheetOtType.apply` of every local batch and every `remote` call. */
  shadow(): Workbook;
  /** Plays a remote batch: the shadow takes it first (as the client does), then the bridge shows it. */
  remote(ops: SheetOp[]): void;
  /** Runs the functions the command tracker deferred (a microtask in production), so stray mutations close as a group. */
  flush(): void;
}

/** A bridge on a headless Univer, with the sync client's part played by this harness. */
export function harness(model: Workbook = fixtureModel(), extra: Partial<UniverBridgeDeps> = {}): Harness {
  const h = headless(model);
  let shadow = model;
  const local: SheetOp[][] = [];
  const deferred: Array<() => void> = [];
  const bridge = new UniverBridge({
    univer: h.univer,
    api: h.api,
    clientId: CLIENT_ID,
    shadow: () => shadow,
    onLocalOps: (ops) => {
      local.push([...ops]);
      shadow = SheetOtType.apply(shadow, [...ops]).snapshot;
    },
    tracker: { defer: (fn) => deferred.push(fn) },
    ...extra,
  });
  bridge.attach(h.unitId, model);
  return {
    ...h,
    bridge,
    local,
    shadow: () => shadow,
    remote: (ops) => {
      shadow = SheetOtType.apply(shadow, ops).snapshot;
      bridge.applyRemote(ops);
    },
    flush: () => {
      for (const fn of deferred.splice(0)) fn();
    },
    dispose: () => {
      bridge.dispose();
      h.dispose();
    },
  };
}

// --- S1 fixtures ---------------------------------------------------------------------------------

/** One recorded event of `spikes/S1/results/fixtures`. */
export interface FixtureEvent {
  seq: number;
  phase: 'before' | 'after';
  id: string;
  type: 'COMMAND' | 'OPERATION' | 'MUTATION';
  options?: Record<string, unknown>;
  stack: string[];
  params?: Record<string, unknown>;
}

/** A recorded user action. */
export interface Fixture {
  action: string;
  description: string;
  mutationIds: string[];
  events: FixtureEvent[];
}

/** Reads `spikes/S1/results/fixtures/<set>/<name>.json`. */
export function fixture(set: 'lld' | 'formula-ui' | 'blocked' | 'blocked-reference', name: string): Fixture {
  const file = resolve(import.meta.dirname, '../../../../spikes/S1/results/fixtures', set, `${name}.json`);
  return JSON.parse(readFileSync(file, 'utf8')) as Fixture;
}

/** Univer's command type of a recorded event. */
export const COMMAND_TYPE: Record<FixtureEvent['type'], CommandType> = {
  COMMAND: CommandType.COMMAND,
  OPERATION: CommandType.OPERATION,
  MUTATION: CommandType.MUTATION,
};

/** The sheet ops of a plain object, for readable assertions: model dictionaries have a null prototype. */
export function plain<T>(x: T): T {
  return JSON.parse(JSON.stringify(x)) as T;
}
