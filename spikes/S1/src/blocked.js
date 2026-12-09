// Prototype of LLD P3 §12.6 blocking (throwaway). Three layers, each switchable so the probes can show what each one does.
import { CanceledError, CommandType, ICommandService } from '@univerjs/core';

/** LLD §12.3: mutations the bridge maps, plus the two auto-height mutations that stay local. */
export const ALLOWED_MUTATIONS = new Set([
  'sheet.mutation.set-range-values',
  'sheet.mutation.insert-row',
  'sheet.mutation.remove-rows',
  'sheet.mutation.insert-col',
  'sheet.mutation.remove-col',
  'sheet.mutation.add-worksheet-merge',
  'sheet.mutation.remove-worksheet-merge',
  'sheet.mutation.set-worksheet-col-width',
  'sheet.mutation.set-worksheet-row-height',
  'sheet.mutation.set-frozen',
  'sheet.mutation.insert-sheet',
  'sheet.mutation.remove-sheet',
  'sheet.mutation.set-worksheet-name',
  'sheet.mutation.set-worksheet-order',
  'sheet.mutation.move-range',
  'sheet.mutation.set-worksheet-row-count',
  'sheet.mutation.set-worksheet-column-count',
  'sheet.mutation.set.numfmt',
  'sheet.mutation.remove.numfmt',
  'sheet.mutation.set-worksheet-row-auto-height',
  'sheet.mutation.set-worksheet-row-is-auto-height',
]);

/** Commands cancelled in BeforeCommandExecute (layer 2), for the L-17 features. */
export const BLOCKED_COMMANDS = new Set([
  // hide / unhide rows and columns
  'sheet.command.hide-row-confirm',
  'sheet.command.hide-col-confirm',
  'sheet.command.set-rows-hidden',
  'sheet.command.set-col-hidden',
  'sheet.command.set-selected-rows-visible',
  'sheet.command.set-selected-cols-visible',
  'sheet.command.set-specific-rows-visible',
  'sheet.command.set-col-visible-on-cols',
  // move rows and columns
  'sheet.command.move-rows',
  'sheet.command.move-cols',
  // tab colour, gridlines, hidden sheets
  'sheet.command.set-tab-color',
  'sheet.command.toggle-gridlines',
  'sheet.command.set-gridlines-color',
  'sheet.command.set-worksheet-hidden',
  'sheet.command.set-worksheet-show',
  // row and column styles
  'sheet.command.set-row-data',
  'sheet.command.set-col-data',
]);

const isSheetMutationOfUnit = (info, unitId) =>
  info.type === CommandType.MUTATION && info.params && typeof info.params === 'object' && info.params.unitId === unitId;

/**
 * @param {{ api: any, injector: any, unitId: string }} ctx
 * @param {{ cancelCommands?: boolean, backstop?: 'off' | 'literal' | 'scoped', readOnly?: boolean, undoRedo?: boolean | 'facade' | 'service' }} opts
 *   backstop 'literal' = the LLD text: every non-collab MUTATION outside the allowlist is cancelled.
 *   backstop 'scoped'  = the same, but only for mutations whose params.unitId is the workbook's unit id.
 */
export function installBlocking({ api, injector, unitId }, opts = {}) {
  const cs = injector.get(ICommandService);
  const cancelled = [];
  const disposables = [];
  const { cancelCommands = true, backstop = 'scoped', readOnly = false, undoRedo = true } = opts;

  if (cancelCommands) {
    disposables.push(
      api.addEvent(api.Event.BeforeCommandExecute, (e) => {
        if (BLOCKED_COMMANDS.has(e.id)) {
          cancelled.push({ layer: 'facade-before', id: e.id });
          e.cancel = true;
        }
      }),
    );
  }
  if (undoRedo === true || undoRedo === 'facade') {
    disposables.push(
      api.addEvent(api.Event.BeforeUndo, (e) => {
        cancelled.push({ layer: 'facade-before-undo', id: e.id });
        e.cancel = true;
      }),
      api.addEvent(api.Event.BeforeRedo, (e) => {
        cancelled.push({ layer: 'facade-before-redo', id: e.id });
        e.cancel = true;
      }),
    );
  }
  const serviceUndo = undoRedo === true || undoRedo === 'service';
  if (backstop !== 'off' || serviceUndo) {
    disposables.push(
      cs.beforeCommandExecuted((info, options) => {
        if (info.id === 'univer.command.undo' || info.id === 'univer.command.redo') {
          if (serviceUndo) {
            cancelled.push({ layer: 'service-before-undo-redo', id: info.id });
            throw new CanceledError();
          }
          return;
        }
        if (info.type !== CommandType.MUTATION) return;
        if (options?.fromCollab || options?.onlyLocal || options?.fromChangeset) return;
        if (backstop === 'off') return;
        if (backstop === 'scoped' && !isSheetMutationOfUnit(info, unitId)) return;
        if (readOnly || !ALLOWED_MUTATIONS.has(info.id)) {
          cancelled.push({ layer: `service-backstop-${backstop}`, id: info.id, unitId: info.params?.unitId ?? null });
          throw new CanceledError();
        }
      }),
    );
  }
  return {
    cancelled,
    dispose() {
      for (const d of disposables) d.dispose();
    },
  };
}
