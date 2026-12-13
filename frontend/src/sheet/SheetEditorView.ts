/**
 * `SheetEditorView`: the sheet editor (LLD Part 3 §12). It owns the Univer instance in one host
 * element and the {@link UniverBridge}. The first {@link SheetEditorView.load} boots Univer
 * (§12.1); every later one disposes the old unit and creates a new one (§3: a reload).
 *
 * It also holds the sheet binding ({@link createSheetBinding}, §3, §8): the `DocumentBinding` that puts the row-chunk
 * assembler, the `SheetSyncClient` (with the injected `workbook()` and `mapSelection`, §0.5 S-56) and this view
 * together. This module is the lazy chunk: `mount` loads it with `import('./sheet/SheetEditorView.js')`
 * only when `kind === 'sheet'`, so a text-only page never downloads Univer (§1).
 *
 * @module
 */
import type { ErrorCode } from '@open-docex/shared/errors';
import { SheetOtType } from '@open-docex/shared/sheet';
import type { SheetOp, Workbook } from '@open-docex/shared/sheet';
import type { MountContext } from '../mount.js';
import type { BindingContext, DocumentBinding } from '../session/ports.js';
import { SheetSyncClient } from '../sync/SheetSyncClient.js';
import { workbookToUniver } from './mapping.js';
import { mapSelection, type SheetSelection } from './selectionMap.js';
import { SHEET_TOOLBAR_ITEMS } from '../options.js';
import { hiddenToolbarMenuIds } from './toolbarMenus.js';
import { createUniver, type UniverHandle, type UniverSetupOptions } from './univerSetup.js';
import { UniverBridge } from './UniverBridge.js';

/** What {@link SheetEditorView} needs. */
export interface SheetEditorDeps {
  /** The mount's `clientId`, for new style ids. */
  readonly clientId: string;
  /** The sync client's shadow: the model, which Univer shows. */
  readonly shadow: () => Workbook;
  /** `SheetSyncClient.onLocalOps`. */
  readonly onLocalOps: (ops: readonly SheetOp[]) => void;
  /** More menu ids to hide (the sheet toolbar configuration, §2.1). */
  readonly hiddenMenuIds?: readonly string[];
  /** Replaces {@link createUniver}. For tests. */
  readonly createUniver?: (options: UniverSetupOptions) => UniverHandle;
}

/** The sheet editor view (LLD Part 3 §12). One per mount; it survives reloads. */
export class SheetEditorView {
  readonly #host: HTMLElement;
  readonly #deps: SheetEditorDeps;
  #handle: UniverHandle | null = null;
  #bridge: UniverBridge | null = null;
  #unitId: string | null = null;
  #seq = 0;
  #readOnly = false;
  #destroyed = false;

  constructor(host: HTMLElement, deps: SheetEditorDeps) {
    this.#host = host;
    this.#deps = deps;
  }

  /** The bridge. It exists after the first {@link load}; the sync client reads it only after `start`. */
  get bridge(): UniverBridge {
    if (this.#bridge === null) throw new Error('SheetEditorView: no document is loaded yet.');
    return this.#bridge;
  }

  /** The Univer unit shown now, or null before the first load. */
  get unitId(): string | null {
    return this.#unitId;
  }

  /**
   * Shows `wb`: boots Univer on the first call, and on later ones replaces the unit (§3). Called
   * at `load-done`, before the sync client starts, which then locks or unlocks editing.
   */
  load(wb: Workbook): void {
    if (this.#destroyed) return;
    const unitId = `odx-wb-${String(++this.#seq)}`;
    if (this.#handle === null || this.#bridge === null) {
      const handle = (this.#deps.createUniver ?? createUniver)({
        host: this.#host,
        ...(this.#deps.hiddenMenuIds !== undefined ? { hiddenMenuIds: this.#deps.hiddenMenuIds } : {}),
      });
      handle.createUnit(workbookToUniver(wb, unitId));
      this.#handle = handle;
      this.#bridge = new UniverBridge({
        univer: handle.univer,
        api: handle.api,
        clientId: this.#deps.clientId,
        shadow: this.#deps.shadow,
        onLocalOps: this.#deps.onLocalOps,
        editor: handle.editor,
      });
    } else {
      const old = this.#unitId;
      this.#bridge.detach();
      if (old !== null) this.#handle.disposeUnit(old);
      this.#handle.createUnit(workbookToUniver(wb, unitId));
    }
    this.#unitId = unitId;
    this.#bridge.attach(unitId, wb);
    this.#bridge.setReadOnly(this.#readOnly);
  }

  /** Locks or unlocks editing (§12.1 "Read-only and view mode"). */
  setReadOnly(readOnly: boolean): void {
    this.#readOnly = readOnly;
    this.#bridge?.setReadOnly(readOnly);
  }

  /** `univer.dispose()` (§12.1 "Destroy"). Idempotent. */
  destroy(): void {
    if (this.#destroyed) return;
    this.#destroyed = true;
    this.#bridge?.dispose();
    this.#bridge = null;
    this.#handle?.dispose();
    this.#handle = null;
    this.#unitId = null;
  }
}

// --- the binding ----------------------------------------------------------------------------

/** Options of {@link createSheetBinding}. */
export interface SheetBindingOptions {
  /** More Univer menu ids to hide (the sheet toolbar configuration, §2.1). */
  hiddenMenuIds?: readonly string[];
  /** Replaces {@link createUniver}. For tests. */
  createUniver?: SheetEditorDeps['createUniver'];
}

/**
 * Builds the sheet binding for one mount. The Univer instance is created at the first `show`,
 * inside a holder element this binding owns; `attach` moves the holder into the element
 * `EditorHost` renders, so the editor survives the shell swapping `EditorHost` for the error screen.
 */
export function createSheetBinding(ctx: MountContext, b: BindingContext, options: SheetBindingOptions = {}): DocumentBinding<Workbook> {
  const holder = ctx.container.ownerDocument.createElement('div');
  holder.className = 'odx-sheet-surface';
  // `toolbar.sheet.items` (§2.1): the ribbon items left out of it are hidden. A test may pass its own list.
  const toolbar = ctx.options.toolbar;
  const hiddenMenuIds = options.hiddenMenuIds ?? (toolbar === false ? undefined : hiddenToolbarMenuIds(toolbar.sheet?.items ?? SHEET_TOOLBAR_ITEMS));
  /** The workbook shown at `load-done`; `SheetSyncClient.start` makes it the shadow. */
  let shown: Workbook | null = null;
  // The editor and the sync client use each other only after `show`, so they can be built in either order.
  const view: SheetEditorView = new SheetEditorView(holder, {
    clientId: b.clientId,
    shadow: () => client.shadow,
    onLocalOps: (ops) => client.onLocalOps(ops),
    ...(hiddenMenuIds !== undefined ? { hiddenMenuIds } : {}),
    ...(options.createUniver !== undefined ? { createUniver: options.createUniver } : {}),
  });
  const client: SheetSyncClient<SheetSelection> = new SheetSyncClient<SheetSelection>({
    bridge: () => view.bridge,
    workbook: () => {
      if (shown === null) throw new Error('sheet binding: start before show.');
      return shown;
    },
    mapSelection,
    send: (m) => b.send(m),
    clientId: b.clientId,
    emit: (e) => b.emitSync(e),
    reload: (reason, discard) => b.reload(reason, discard),
    notify: (n) => b.notify(n),
    onError: (code: ErrorCode) => b.reportError(code),
    activity: (a) => b.activity(a),
  });
  return {
    assembler: SheetOtType,
    sync: client,
    show: (snapshot) => {
      shown = snapshot;
      view.load(snapshot);
    },
    attach: (el) => {
      if (el === null) holder.remove();
      else el.append(holder);
    },
    destroy: () => {
      shown = null;
      view.destroy();
      holder.remove();
    },
  };
}
