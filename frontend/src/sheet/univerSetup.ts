/**
 * Boots Univer (LLD Part 3 §12.1; §0 PO-19 revised; §0.5 S-54). The plugin set:
 *
 * | Plugin | Why |
 * |---|---|
 * | render engine, UI, docs, docs-ui, sheets, sheets-ui | the grid and the cell editor |
 * | formula engine, `notExecuteFormula: true` | the sheets plugin cannot run without it (L8); nothing is recalculated |
 * | sheets-numfmt | shows `n { pattern }` (S1 F5) |
 * | sheets-formula (`NO_CALCULATION`) and sheets-formula-ui | the cell editor and the formula bar only exist with them (S1 F1); formula execution stays off |
 *
 * Not registered: numfmt-ui, conditional-formatting, data-validation, drawing, thread-comment,
 * filter, sort and hyper-link (advanced features are unsupported, PO-15). `notExecuteFormula` is
 * never passed to `UniverSheetsFormulaPlugin`: in 1.5.2 it means the engine runs in a worker and
 * needs `IRPCChannelService` (S1).
 *
 * Locale and theme (§0 L-18): the English locales of the registered plugins and Univer's default
 * theme. Univer's public APIs take no `--odx-*` variable and none of our label strings, so
 * `ui.theme` and `ui.labels` reach it no further than that.
 *
 * No `<style>` is injected by this package; the adopter imports `@open-docex/client/sheet.css`
 * (§1). Univer injects a few inline `<style>` elements of its own (S1, §15).
 *
 * @module
 */
import {
  ICommandService,
  InterceptorEffectEnum,
  LocaleType,
  LogLevel,
  Univer,
  UniverInstanceType,
  mergeLocales,
  type IWorkbookData,
  type Injector,
  type Workbook as UniverWorkbook,
} from '@univerjs/core';
import { FUniver } from '@univerjs/core/facade';
import DesignEnUS from '@univerjs/design/locale/en-US';
import { UniverDocsPlugin } from '@univerjs/docs';
import { UniverDocsUIPlugin } from '@univerjs/docs-ui';
import DocsUIEnUS from '@univerjs/docs-ui/locale/en-US';
import { UniverFormulaEnginePlugin } from '@univerjs/engine-formula';
import { UniverRenderEnginePlugin } from '@univerjs/engine-render';
import { INTERCEPTOR_POINT, InterceptCellContentPriority, SheetInterceptorService, UniverSheetsPlugin } from '@univerjs/sheets';
import '@univerjs/sheets/facade';
import SheetsEnUS from '@univerjs/sheets/locale/en-US';
import { UniverSheetsNumfmtPlugin } from '@univerjs/sheets-numfmt';
import { CalculationMode, UniverSheetsFormulaPlugin } from '@univerjs/sheets-formula';
import SheetsFormulaEnUS from '@univerjs/sheets-formula/locale/en-US';
import { UniverSheetsFormulaUIPlugin } from '@univerjs/sheets-formula-ui';
import SheetsFormulaUIEnUS from '@univerjs/sheets-formula-ui/locale/en-US';
import { IEditorBridgeService, UniverSheetsUIPlugin } from '@univerjs/sheets-ui';
import SheetsUIEnUS from '@univerjs/sheets-ui/locale/en-US';
import { UniverUIPlugin } from '@univerjs/ui';
import UIEnUS from '@univerjs/ui/locale/en-US';
import { hiddenMenus, uncalculatedDisplay } from './blocked.js';
import type { EditorProbe } from './UniverBridge.js';

/** Options of {@link createUniver}. */
export interface UniverSetupOptions {
  /** The element Univer builds its UI in. It needs a size. */
  readonly host: HTMLElement;
  /** More menu ids to hide, for the sheet toolbar configuration (§2.1). */
  readonly hiddenMenuIds?: readonly string[];
}

/** A running Univer. */
export interface UniverHandle {
  readonly univer: Univer;
  readonly api: FUniver;
  /** The cell editor, for closing it when a remote op deletes its cell (§12.5). */
  readonly editor: EditorProbe;
  /** Creates the workbook unit. The first call also installs the formula-text display (PO-30). */
  createUnit(data: IWorkbookData): UniverWorkbook;
  /** Disposes a unit created by {@link createUnit}. */
  disposeUnit(unitId: string): void;
  /** `univer.dispose()`: empties the host and removes Univer's `body`-level containers (S1). */
  dispose(): void;
}

/** Sends `sheet.operation.set-cell-edit-visible` with Escape: close without committing (S1 C19). */
const KEY_ESCAPE = 27;
const DEVICE_INPUT_KEYBOARD = 4;

/** Boots Univer with the S-54 plugin set (§12.1). */
export function createUniver(options: UniverSetupOptions): UniverHandle {
  const menu = hiddenMenus(options.hiddenMenuIds);
  const univer = new Univer({
    locale: LocaleType.EN_US,
    locales: {
      [LocaleType.EN_US]: mergeLocales(DesignEnUS, UIEnUS, DocsUIEnUS, SheetsEnUS, SheetsUIEnUS, SheetsFormulaEnUS, SheetsFormulaUIEnUS),
    },
    logLevel: LogLevel.WARN,
  });
  univer.registerPlugin(UniverRenderEnginePlugin);
  univer.registerPlugin(UniverFormulaEnginePlugin, { notExecuteFormula: true }); // L8: a hard dependency of sheets
  univer.registerPlugin(UniverUIPlugin, { container: options.host, header: true, footer: true, menu });
  univer.registerPlugin(UniverDocsPlugin);
  univer.registerPlugin(UniverDocsUIPlugin); // the cell editor
  univer.registerPlugin(UniverSheetsPlugin, { notExecuteFormula: true });
  univer.registerPlugin(UniverSheetsUIPlugin, { menu });
  univer.registerPlugin(UniverSheetsNumfmtPlugin); // displays n { pattern }
  univer.registerPlugin(UniverSheetsFormulaPlugin, { initialFormulaComputing: CalculationMode.NO_CALCULATION });
  univer.registerPlugin(UniverSheetsFormulaUIPlugin, { menu }); // the cell editor component (S1 F1, PO-19)
  const api = FUniver.newAPI(univer);
  let displayInstalled = false;

  const injector = (): Injector => univer.__getInjector();
  const editor: EditorProbe = {
    openCell: () => {
      const bridge = injector().get(IEditorBridgeService);
      if (!bridge.isVisible().visible) return null;
      const at = bridge.getEditLocation();
      return at === null || at === undefined ? null : { sheetId: at.sheetId, row: at.row, col: at.column };
    },
    close: () => {
      const bridge = injector().get(IEditorBridgeService);
      const unitId = bridge.getEditLocation()?.unitId;
      if (unitId === undefined) return;
      injector()
        .get(ICommandService)
        .syncExecuteCommand('sheet.operation.set-cell-edit-visible', { visible: false, eventType: DEVICE_INPUT_KEYBOARD, keycode: KEY_ESCAPE, unitId });
    },
  };

  return {
    univer,
    api,
    editor,
    createUnit: (data) => {
      const wb = univer.createUnit<IWorkbookData, UniverWorkbook>(UniverInstanceType.UNIVER_SHEET, data);
      if (!displayInstalled) {
        displayInstalled = true;
        // PO-30: a formula with no cached value shows its text, as "not calculated". Display only.
        injector().get(SheetInterceptorService).intercept(INTERCEPTOR_POINT.CELL_CONTENT, {
          effect: InterceptorEffectEnum.Value | InterceptorEffectEnum.Style,
          priority: InterceptCellContentPriority.TABLE_STYLE + 1,
          handler: (cell, location, next) => next(uncalculatedDisplay(cell, location.rawData)),
        });
      }
      return wb;
    },
    disposeUnit: (unitId) => {
      api.disposeUnit(unitId);
    },
    dispose: () => {
      univer.dispose();
    },
  };
}
