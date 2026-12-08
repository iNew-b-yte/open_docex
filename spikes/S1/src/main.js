// Spike S1: Univer prototype (throwaway). Boots Univer exactly as LLD P3 §12.1 says, and exposes
// window.S1 for the Playwright probes. Nothing here is product code.
import '@univerjs/design/lib/index.css';
import '@univerjs/ui/lib/index.css';
import '@univerjs/docs-ui/lib/index.css';
import '@univerjs/sheets-ui/lib/index.css';

import {
  CanceledError,
  CommandType,
  ICommandService,
  IContextService,
  IUniverInstanceService,
  LocaleType,
  LogLevel,
  Univer,
  ThemeService,
  UniverInstanceType,
  mergeLocales,
  mergeWorksheetSnapshotWithDefault,
} from '@univerjs/core';
import { FUniver } from '@univerjs/core/facade';
import DesignEnUS from '@univerjs/design/locale/en-US';
import { UniverDocsPlugin } from '@univerjs/docs';
import { IEditorService, UniverDocsUIPlugin } from '@univerjs/docs-ui';
import DocsUIEnUS from '@univerjs/docs-ui/locale/en-US';
import { UniverFormulaEnginePlugin } from '@univerjs/engine-formula';
import { IRenderManagerService, UniverRenderEnginePlugin } from '@univerjs/engine-render';
import { SheetsSelectionsService, UniverSheetsPlugin } from '@univerjs/sheets';
import { UniverSheetsNumfmtPlugin } from '@univerjs/sheets-numfmt';
import '@univerjs/sheets/facade';
import SheetsEnUS from '@univerjs/sheets/locale/en-US';
import { CalculationMode, UniverSheetsFormulaPlugin } from '@univerjs/sheets-formula';
import SheetsFormulaEnUS from '@univerjs/sheets-formula/locale/en-US';
import { UniverSheetsFormulaUIPlugin } from '@univerjs/sheets-formula-ui';
import SheetsFormulaUIEnUS from '@univerjs/sheets-formula-ui/locale/en-US';
import { UniverSheetsUIPlugin } from '@univerjs/sheets-ui';
import SheetsUIEnUS from '@univerjs/sheets-ui/locale/en-US';
import { IMenuManagerService, UniverUIPlugin } from '@univerjs/ui';
import UIEnUS from '@univerjs/ui/locale/en-US';

import React from 'react';
import { installBlocking } from './blocked.js';
import { makeWorkbook } from './fixture-data.js';
import * as mapping from './mapping.js';

/** @type {any} */
const state = { univer: null, api: null, injector: null, hostEl: null, options: null };

/**
 * Boots Univer as in LLD P3 §12.1.
 * @param {{ menu?: Record<string, { hidden?: boolean }>, workbook?: object, notExecuteFormula?: boolean,
 *   registerFormulaEngine?: boolean, header?: boolean, footer?: boolean, toolbar?: boolean }} [opts]
 */
function boot(opts = {}) {
  if (state.univer) throw new Error('already booted; call teardown() first');
  // variant 'lld' = LLD P3 §12.1 exactly. variant 'formula-ui' adds the sheets-formula and sheets-formula-ui
  // plugins (the comparison probed in tests/01-setup.spec.mjs, because the cell editor needs them).
  const withFormulaUi = (opts.variant ?? 'lld') === 'formula-ui';
  const hostEl = document.createElement('div');
  hostEl.id = 'univer-host';
  hostEl.style.cssText = 'position:absolute;inset:0';
  document.getElementById('host').appendChild(hostEl);

  const univer = new Univer({
    locale: LocaleType.EN_US,
    locales: {
      [LocaleType.EN_US]: withFormulaUi
        ? mergeLocales(DesignEnUS, UIEnUS, DocsUIEnUS, SheetsEnUS, SheetsUIEnUS, SheetsFormulaEnUS, SheetsFormulaUIEnUS)
        : mergeLocales(DesignEnUS, UIEnUS, DocsUIEnUS, SheetsEnUS, SheetsUIEnUS),
    },
    logLevel: LogLevel.WARN,
  });
  const notExecuteFormula = opts.notExecuteFormula ?? true;
  const menu = opts.menu ?? {};
  univer.registerPlugin(UniverRenderEnginePlugin);
  univer.registerPlugin(UniverFormulaEnginePlugin, { notExecuteFormula });
  univer.registerPlugin(UniverUIPlugin, {
    container: hostEl,
    header: opts.header ?? true,
    footer: opts.footer ?? true,
    toolbar: opts.toolbar ?? true,
    menu,
  });
  univer.registerPlugin(UniverDocsPlugin);
  univer.registerPlugin(UniverDocsUIPlugin);
  univer.registerPlugin(UniverSheetsPlugin, { notExecuteFormula });
  univer.registerPlugin(UniverSheetsUIPlugin, { menu });
  // `numfmt: true` adds the data/render side of number formats (no UI). LLD §12.1 names neither choice.
  if (opts.numfmt) univer.registerPlugin(UniverSheetsNumfmtPlugin);
  if (withFormulaUi) {
    // sheets-formula's own notExecuteFormula means "the engine runs in a worker" (it then needs IRPCChannelService),
    // so it is NOT passed here. The engine plugin above keeps notExecuteFormula: true.
    univer.registerPlugin(UniverSheetsFormulaPlugin, { initialFormulaComputing: CalculationMode.NO_CALCULATION });
    univer.registerPlugin(UniverSheetsFormulaUIPlugin, { menu });
  }

  const data = opts.workbook ?? makeWorkbook();
  const workbook = univer.createUnit(UniverInstanceType.UNIVER_SHEET, data);
  const api = FUniver.newAPI(univer);

  state.univer = univer;
  state.api = api;
  state.injector = univer.__getInjector();
  state.hostEl = hostEl;
  state.workbook = workbook;
  state.options = opts;
  return { unitId: workbook.getUnitId() };
}

/** Disposes Univer and reports what is left of its DOM (LLD P3 §12.1 "Destroy"). */
function teardown() {
  const univer = state.univer;
  const hostEl = state.hostEl;
  const before = hostEl ? hostEl.querySelectorAll('*').length : 0;
  blocking?.dispose();
  blocking = null;
  stopRecorder();
  univer.dispose();
  const after = hostEl ? hostEl.querySelectorAll('*').length : 0;
  const result = { elementsBefore: before, elementsAfter: after, hostConnected: hostEl?.isConnected ?? false };
  state.univer = null;
  state.api = null;
  state.injector = null;
  state.workbook = null;
  hostEl?.remove();
  state.hostEl = null;
  return result;
}

/** All registered command ids with their type, read from the command registry. */
function listCommands() {
  const cs = state.injector.get(ICommandService);
  const out = {};
  for (const [id, cmd] of cs._commandRegistry._commands) {
    out[id] = { type: CommandType[cmd.type], multi: Boolean(cmd.multi) };
  }
  return out;
}

/** Menu schema (ids) at the given position keys, from IMenuManagerService. */
function listMenus() {
  const mm = state.injector.get(IMenuManagerService);
  const positions = [
    'ribbon.start',
    'ribbon.insert',
    'ribbon.formulas',
    'ribbon.data',
    'ribbon.view',
    'contextMenu.mainArea',
    'contextMenu.rowHeader',
    'contextMenu.colHeader',
    'contextMenu.footerTabs',
    'contextMenu.footerMenu',
    'contextMenu.mobile',
    'toolbar.start',
  ];
  const out = {};
  const walk = (nodes) =>
    (nodes ?? []).map((n) => ({
      key: n.key,
      order: n.order,
      commandId: n.item?.commandId ?? n.item?.id ?? null,
      itemId: n.item?.id ?? null,
      type: n.item?.type ?? null,
      title: n.item?.title ?? n.title ?? null,
      children: walk(n.children),
    }));
  for (const p of positions) {
    try {
      out[p] = walk(mm.getMenuByPositionKey(p));
    } catch (e) {
      out[p] = { error: String(e) };
    }
  }
  return out;
}

/** Recorder: ordered Before/After events as the facade reports them, with stack depth. */
const recorder = {
  on: false,
  seq: 0,
  events: [],
  disposables: [],
};

/**
 * JSON-safe deep copy. Some Univer operation params carry live objects (RxJS subscribers, DOM nodes), so cycles,
 * functions and class instances are replaced by markers instead of throwing.
 * @param {unknown} value
 * @param {number} [depth]
 * @param {WeakSet<object>} [seen]
 * @returns {unknown}
 */
function safeClone(value, depth = 0, seen = new WeakSet()) {
  if (value === undefined) return undefined;
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return value;
  if (typeof value === 'number') return Number.isFinite(value) ? value : String(value);
  if (typeof value === 'function') return '[Function]';
  if (typeof value !== 'object') return String(value);
  if (seen.has(value)) return '[Circular]';
  if (depth > 14) return '[Depth]';
  const proto = Object.getPrototypeOf(value);
  if (Array.isArray(value)) {
    seen.add(value);
    const out = value.map((x) => safeClone(x, depth + 1, seen));
    seen.delete(value);
    return out;
  }
  if (proto !== Object.prototype && proto !== null) return `[${value.constructor?.name ?? 'Object'}]`;
  seen.add(value);
  const out = {};
  for (const k of Object.keys(value)) {
    const c = safeClone(value[k], depth + 1, seen);
    if (c !== undefined) out[k] = c;
  }
  seen.delete(value);
  return out;
}
const clone = safeClone;

function startRecorder() {
  stopRecorder();
  recorder.events = [];
  recorder.seq = 0;
  recorder.on = true;
  const api = state.api;
  const cs = state.injector.get(ICommandService);
  const depth = () => cs._commandExecutionStack.length - 1;
  // ids of the executions that are active when the event fires, bottom to top, the current one last
  // (C = COMMAND, O = OPERATION, M = MUTATION).
  const stack = () => cs._commandExecutionStack.map((x) => `${'COM'[x.type] ?? '?'}:${x.id}`);
  recorder.disposables.push(
    api.addEvent(api.Event.BeforeCommandExecute, (e) => {
      if (!recorder.on) return;
      recorder.events.push({
        seq: recorder.seq++,
        phase: 'before',
        id: e.id,
        type: CommandType[e.type] ?? e.type,
        params: clone(e.params),
        options: clone(e.options),
        depth: depth(),
        stack: stack(),
        t: performance.now(),
      });
    }),
    api.addEvent(api.Event.CommandExecuted, (e) => {
      if (!recorder.on) return;
      recorder.events.push({
        seq: recorder.seq++,
        phase: 'after',
        id: e.id,
        type: CommandType[e.type] ?? e.type,
        params: clone(e.params),
        options: clone(e.options),
        depth: depth(),
        stack: stack(),
        t: performance.now(),
      });
    }),
  );
}

function stopRecorder() {
  recorder.on = false;
  for (const d of recorder.disposables) d.dispose();
  recorder.disposables = [];
  return recorder.events;
}

function takeEvents() {
  const ev = recorder.events;
  recorder.events = [];
  return ev;
}

/** Plain JSON view of one worksheet. */
function sheetState(sheetId) {
  const wb = state.api.getActiveWorkbook().getWorkbook();
  const ws = sheetId ? wb.getSheetBySheetId(sheetId) : wb.getActiveSheet();
  const snap = clone(ws.getSnapshot());
  return {
    id: snap.id,
    name: snap.name,
    rowCount: snap.rowCount,
    columnCount: snap.columnCount,
    cellData: snap.cellData,
    mergeData: snap.mergeData,
    rowData: snap.rowData,
    columnData: snap.columnData,
    freeze: snap.freeze,
    hidden: snap.hidden,
    tabColor: snap.tabColor,
    showGridlines: snap.showGridlines,
  };
}

function workbookState() {
  const wb = state.api.getActiveWorkbook().getWorkbook();
  const snap = clone(wb.getSnapshot());
  return { styles: snap.styles, sheetOrder: snap.sheetOrder, sheets: Object.keys(snap.sheets) };
}

/** @type {any} */
let blocking = null;
/** Installs the §12.6 blocking prototype; see blocked.js for the options. */
function setBlocking(opts) {
  blocking?.dispose();
  blocking = null;
  if (opts === null) return null;
  blocking = installBlocking({ api: state.api, injector: state.injector, unitId: state.workbook.getUnitId() }, opts);
  return true;
}
const blockingLog = () => (blocking ? blocking.cancelled.slice() : []);

window.S1 = {
  reactVersion: React.version,
  mapping,
  ThemeService,
  mergeWorksheetSnapshotWithDefault,
  state,
  setBlocking,
  blockingLog,
  boot,
  teardown,
  listCommands,
  listMenus,
  startRecorder,
  stopRecorder,
  takeEvents,
  sheetState,
  workbookState,
  makeWorkbook,
  CanceledError,
  CommandType,
  ICommandService,
  IContextService,
  IUniverInstanceService,
  IEditorService,
  SheetsSelectionsService,
  IRenderManagerService,
  IMenuManagerService,
  UniverInstanceType,
  FUniver,
};
window.S1.ready = true;
