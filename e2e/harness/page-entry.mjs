// The page the harness serves: the built client behind a tiny adopter shim. Bundled by
// `global-setup.mjs`. The tests drive it through `window.odx`.
import { mount } from '@open-docex/client';
import '@open-docex/client/style.css';
// V2-06: the sheet specs read Univer's state through its facade. The client does not expose its
// Univer instance, so this page takes hold of the one the sheet chunk creates (see `sheet` below).
// These are the same module instances as the client's sheet chunk, because the page is one bundle.
import { CommandService, ICommandService, Univer } from '@univerjs/core';
import { FUniver } from '@univerjs/core/facade';
import '@univerjs/sheets/facade';
import { IEditorBridgeService } from '@univerjs/sheets-ui';

// `sync` is the last `sync` event (`{ pendingCount, confirmedRev }`), for the sheet specs.
const log = { events: [], errors: [], notices: [], statuses: [], sync: null };

// Counts the sockets that are open, for the `destroy()` check.
const NativeWebSocket = window.WebSocket;
window.WebSocket = class extends NativeWebSocket {
  constructor(...args) {
    super(...args);
    window.odx.openSockets += 1;
    this.addEventListener('close', () => {
      window.odx.openSockets -= 1;
    });
  }
};

// The Univer instances created on this page, newest last. The sheet chunk calls `createUnit` on
// its instance when it shows a document, so wrapping the method on the prototype finds it. This
// changes nothing for the client: the wrapper calls the original with the same arguments.
const universes = [];
// The commands Univer was asked to run (`attempted`: every `executeCommand` and
// `syncExecuteCommand` call, before any listener can cancel it) and the ones that ran
// (`executed`: `onCommandExecuted`, which a cancelled command never reaches). A blocked command
// is in the first list and not in the second.
const commandLog = { attempted: [], executed: [] };
for (const method of ['executeCommand', 'syncExecuteCommand']) {
  const native = CommandService.prototype[method];
  CommandService.prototype[method] = function logged(id, ...rest) {
    commandLog.attempted.push(id);
    return native.call(this, id, ...rest);
  };
}
const nativeCreateUnit = Univer.prototype.createUnit;
Univer.prototype.createUnit = function createUnit(...args) {
  if (!universes.includes(this)) {
    universes.push(this);
    this.__getInjector().get(ICommandService).onCommandExecuted((info) => commandLog.executed.push(info.id));
  }
  return nativeCreateUnit.apply(this, args);
};
const apis = new WeakMap();

/** Read access to the running Univer, for the sheet specs. Everything it returns is plain data. */
const sheet = {
  /** The newest Univer instance, or throws before a sheet document is shown. */
  univer() {
    const u = universes.at(-1);
    if (u === undefined) throw new Error('no Univer instance on this page yet');
    return u;
  },
  /** A facade (`FUniver`) over the newest instance. */
  api() {
    const u = sheet.univer();
    let api = apis.get(u);
    if (api === undefined) {
      api = FUniver.newAPI(u);
      apis.set(u, api);
    }
    return api;
  },
  /** The core worksheet named `name`, or the active one. */
  worksheet(name) {
    const wb = sheet.api().getActiveWorkbook().getWorkbook();
    const ws = name === undefined ? wb.getActiveSheet() : wb.getSheetBySheetName(name);
    if (ws === null || ws === undefined) throw new Error(`no sheet ${String(name)}`);
    return ws;
  },
  /** The cell as stored (`getCellRaw`): `{ v, f, s, t }`, or null when empty. */
  raw(row, col, name) {
    return JSON.parse(JSON.stringify(sheet.worksheet(name).getCellRaw(row, col) ?? null));
  },
  /** The cell as drawn (`getCell`, after the display interceptors): the PO-30 text of a formula with no value. */
  shown(row, col, name) {
    return JSON.parse(JSON.stringify(sheet.worksheet(name).getCell(row, col) ?? null));
  },
  /**
   * The sheet names in Univer's order. Empty while no workbook is shown: before the first load, and
   * after a `destroy()` until the next mount has loaded (the newest instance is then the old one).
   */
  sheetNames() {
    if (universes.length === 0) return [];
    const wb = sheet.api().getActiveWorkbook();
    return wb === null || wb === undefined ? [] : wb.getSheets().map((s) => s.getSheetName());
  },
  /** The command log (see `commandLog`): copies of `attempted` and `executed`. */
  commands() {
    return { attempted: [...commandLog.attempted], executed: [...commandLog.executed] };
  },
  /** Empties the command log. */
  clearCommands() {
    commandLog.attempted.length = 0;
    commandLog.executed.length = 0;
  },
  /** The cell editor's cell (`{ sheetId, row, col }`), or null when it is closed. */
  editorCell() {
    const bridge = sheet.univer().__getInjector().get(IEditorBridgeService);
    if (!bridge.isVisible().visible) return null;
    const at = bridge.getEditLocation();
    return at === null || at === undefined ? null : { sheetId: at.sheetId, row: at.row, col: at.column };
  },
};

/**
 * `start({ documentId, token, editAnyway, kind, sheetItems })` mounts an editor in `#root`. The
 * token goes in the query string (`connect.auth`), which the harness's `authorize` reads.
 * `kind: 'sheet'` mounts the spreadsheet editor; `sheetItems` is `ui.toolbar.sheet.items`.
 */
function start({ documentId, token, editAnyway = true, reconnect, kind = 'text', sheetItems }) {
  const hooks = { onError: (e) => log.errors.push(e.code) };
  if (editAnyway) {
    // The adopter route: the page asks its own backend, which calls `documents.allowUnsupportedEdit`.
    hooks.onEditAnyway = async (id) => {
      const r = await fetch(`/edit-anyway?doc=${encodeURIComponent(id)}`, { method: 'POST' });
      if (!r.ok) throw new Error('edit anyway failed');
    };
  }
  const handle = mount(document.getElementById('root'), {
    url: `ws://${location.host}/open-docex`,
    documentId,
    kind,
    connect: {
      auth: { type: 'query', param: 'token', getToken: () => token },
      reconnect: reconnect ?? { baseDelayMs: 200, maxDelayMs: 1000 },
    },
    hooks,
    ui: { confirmUnload: false, ...(sheetItems === undefined ? {} : { toolbar: { sheet: { items: sheetItems } } }) },
  });
  handle.on('status', (s) => log.statuses.push(s));
  handle.on('notice', (n) => log.notices.push(n));
  handle.on('sync', (s) => (log.sync = s));
  handle.on('ready', (r) => log.events.push({ ready: r }));
  window.odx.handle = handle;
}

window.odx = { start, log, handle: null, openSockets: 0, sheet };
