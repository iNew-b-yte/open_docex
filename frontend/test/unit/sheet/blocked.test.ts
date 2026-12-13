/**
 * `blocked.ts`: one `describe` per exported function (LLD Part 3 §12.6; §0 L-17, PO-18, PO-30).
 * The S1 fixtures `blocked/*` and `blocked-reference/*` are the inputs: each blocked action is
 * recorded there with the mutation Univer would apply.
 */
import { describe, expect, it } from 'vitest';
import { CellValueType, CommandType } from '@univerjs/core';
import {
  ALLOWED_MUTATION_IDS,
  BLOCKED_COMMAND_IDS,
  BLOCKED_MENU_IDS,
  LOCAL_ONLY_MUTATION_IDS,
  MAPPED_MUTATION_IDS,
  UNCALCULATED_COLOUR,
  hiddenMenus,
  isBlockedCommand,
  isNotLocalEdit,
  isTopLeftFreeze,
  isUndoRedo,
  shouldCancelMutation,
  uncalculatedDisplay,
  unitIdOf,
} from '../../../src/sheet/blocked.js';
import { fixture } from './helpers.js';

const UNIT = 'wb-s1';
const mutation = (id: string, params: object = { unitId: UNIT }): { id: string; type: CommandType; params: object } => ({ id, type: CommandType.MUTATION, params });

describe('hiddenMenus (§12.6.1)', () => {
  it('hides the ids S1 found, as { hidden: true }', () => {
    const menus = hiddenMenus();
    for (const id of [
      'sheet.command.hide-row-confirm',
      'sheet.command.set-selected-rows-visible',
      'sheet.command.hide-col-confirm',
      'sheet.command.set-selected-cols-visible',
      'sheet.command.set-tab-color',
      'sheet.command.toggle-gridlines',
      'sheet.command.set-worksheet-hidden',
      'univer.command.undo',
      'univer.command.redo',
      'doc.command.set-inline-format-bold',
      'doc.command.set-inline-format-text-background-color',
      'doc.command.set-paragraph-named-style',
      'doc.command.order-list',
      'doc.command.bullet-list',
      'doc.command.check-list',
      'doc.command.align-action',
      'sheet.command.copy-sheet',
      'ui-sheet.command.show-menu-list',
      'sheet.command.set-shrink-to-fit',
      'sheet.command.set-text-rotation',
      'sheet.contextMenu.permission',
      'sheet.command.add-range-protection-from-toolbar',
      'sheet.command.add-range-protection-from-sheet-bar',
      'sheet.command.delete-worksheet-protection-from-sheet-bar',
      'sheet.command.change-sheet-protection-from-sheet-bar',
      'sheet.command.view-sheet-permission-from-sheet-bar',
    ]) {
      expect(menus[id], id).toEqual({ hidden: true });
    }
    expect(BLOCKED_MENU_IDS.length).toBe(Object.keys(menus).length);
  });
  it('adds the ids of the sheet toolbar configuration', () => {
    const menus = hiddenMenus(['sheet.command.set-range-bold']);
    expect(menus['sheet.command.set-range-bold']).toEqual({ hidden: true });
    expect(menus['univer.command.undo']).toEqual({ hidden: true });
  });
});

describe('isBlockedCommand (§12.6.2)', () => {
  it('blocks the L-17 features: hide rows and columns, move rows and columns, tab colour, gridlines, hidden sheets, row and column styles', () => {
    for (const id of [
      'sheet.command.hide-row-confirm',
      'sheet.command.hide-col-confirm',
      'sheet.command.set-rows-hidden',
      'sheet.command.set-col-hidden',
      'sheet.command.set-selected-rows-visible',
      'sheet.command.set-selected-cols-visible',
      'sheet.command.move-rows',
      'sheet.command.move-cols',
      'sheet.command.set-tab-color',
      'sheet.command.toggle-gridlines',
      'sheet.command.set-worksheet-hidden',
      'sheet.command.set-worksheet-show',
      'sheet.command.set-row-data',
      'sheet.command.set-col-data',
    ]) {
      expect(isBlockedCommand(id), id).toBe(true);
      expect(BLOCKED_COMMAND_IDS.has(id), id).toBe(true);
    }
  });
  it('blocks rich text in a cell: every doc.command.set-inline-format-*, lists, alignment and paragraph styles', () => {
    for (const id of [
      'doc.command.set-inline-format-bold',
      'doc.command.set-inline-format-italic',
      'doc.command.set-inline-format-font-family',
      'doc.command.set-inline-format-anything-else',
      'doc.command.order-list',
      'doc.command.bullet-list',
      'doc.command.check-list',
      'doc.command.align-action',
      'doc.command.set-paragraph-named-style',
    ]) {
      expect(isBlockedCommand(id), id).toBe(true);
    }
  });
  it('blocks the style properties the model has no field for: shrink to fit, text rotation, subscript, superscript (S-59)', () => {
    for (const id of ['sheet.command.set-shrink-to-fit', 'sheet.command.set-text-rotation', 'sheet.command.set-range-subscript', 'sheet.command.set-range-superscript']) {
      expect(isBlockedCommand(id), id).toBe(true);
    }
  });
  it('lets the supported commands through', () => {
    for (const id of [
      'sheet.command.set-range-values',
      'sheet.command.set-style',
      'sheet.command.set-range-bold',
      'sheet.command.insert-row',
      'sheet.command.add-worksheet-merge',
      'sheet.command.set-frozen',
      'sheet.command.set-worksheet-name',
      'sheet.command.insert-sheet',
      'doc.command.insert-text',
    ]) {
      expect(isBlockedCommand(id), id).toBe(false);
    }
  });
  it('blocks every blocked action S1 recorded (the Before has no After), and the S1 reference run shows the mutation it would have applied', () => {
    for (const name of ['hide-row', 'hide-column', 'unhide-rows', 'move-columns', 'tab-colour', 'toggle-gridlines', 'hide-sheet']) {
      const ref = fixture('blocked-reference', name);
      const commands = ref.events.filter((e) => e.phase === 'before' && e.type === 'COMMAND');
      expect(
        commands.some((e) => isBlockedCommand(e.id)),
        `${name}: some command in ${commands.map((e) => e.id).join(', ')}`,
      ).toBe(true);
    }
  });
});

describe('shouldCancelMutation (§12.6.3 backstop)', () => {
  it('never cancels a command or an operation', () => {
    expect(shouldCancelMutation({ id: 'sheet.command.hide-row-confirm', type: CommandType.COMMAND, params: { unitId: UNIT } }, {}, UNIT, false)).toBe(false);
    expect(shouldCancelMutation({ id: 'sheet.operation.set-selections', type: CommandType.OPERATION, params: { unitId: UNIT } }, {}, UNIT, true)).toBe(false);
  });
  it('cancels a local mutation on the unit that is not on the allowlist', () => {
    for (const id of ['sheet.mutation.set-tab-color', 'sheet.mutation.set-row-hidden', 'sheet.mutation.set-col-hidden', 'sheet.mutation.move-rows', 'sheet.mutation.move-columns', 'sheet.mutation.toggle-gridlines', 'sheet.mutation.set-worksheet-hide', 'sheet.mutation.set-row-data', 'sheet.mutation.set-col-data']) {
      expect(shouldCancelMutation(mutation(id), {}, UNIT, false), id).toBe(true);
    }
  });
  it('lets every mapped mutation and the two auto-height mutations through', () => {
    const topLeft = { unitId: UNIT, startRow: 1, startColumn: -1, xSplit: 0, ySplit: 1 };
    for (const id of ALLOWED_MUTATION_IDS) {
      const params = id === 'sheet.mutation.set-frozen' ? topLeft : { unitId: UNIT };
      expect(shouldCancelMutation(mutation(id, params), {}, UNIT, false), id).toBe(false);
    }
    expect(MAPPED_MUTATION_IDS.size).toBe(19);
    expect([...LOCAL_ONLY_MUTATION_IDS]).toEqual(['sheet.mutation.set-worksheet-row-auto-height', 'sheet.mutation.set-worksheet-row-is-auto-height']);
  });
  it('never cancels fromCollab, onlyLocal or fromChangeset mutations', () => {
    for (const options of [{ fromCollab: true }, { onlyLocal: true }, { fromChangeset: true }]) {
      expect(shouldCancelMutation(mutation('sheet.mutation.set-tab-color'), options, UNIT, true), JSON.stringify(options)).toBe(false);
    }
  });
  it('never cancels a mutation on another unit: the cell editor’s doc.mutation.rich-text-editing runs on its own units (S1 F2)', () => {
    expect(shouldCancelMutation(mutation('doc.mutation.rich-text-editing', { unitId: '__INTERNAL_EDITOR__DOCS_NORMAL' }), {}, UNIT, false)).toBe(false);
    expect(shouldCancelMutation(mutation('doc.mutation.rich-text-editing', { unitId: '__INTERNAL_EDITOR__DOCS_FORMULA_BAR' }), {}, UNIT, true)).toBe(false);
    expect(shouldCancelMutation(mutation('sheet.mutation.set-range-values', { subUnitId: 's' }), {}, UNIT, true)).toBe(false);
  });
  it('while read-only cancels every local mutation on the unit, except the display-only auto-height ones', () => {
    expect(shouldCancelMutation(mutation('sheet.mutation.set-range-values'), {}, UNIT, true)).toBe(true);
    expect(shouldCancelMutation(mutation('sheet.mutation.insert-row'), {}, UNIT, true)).toBe(true);
    expect(shouldCancelMutation(mutation('sheet.mutation.set-worksheet-row-auto-height'), {}, UNIT, true)).toBe(false);
    expect(shouldCancelMutation(mutation('sheet.mutation.set-worksheet-row-is-auto-height'), {}, UNIT, true)).toBe(false);
  });
  it('cancels a frozen pane that is not top-left, and lets a top-left one through', () => {
    const scrolled = { unitId: UNIT, startRow: 19, startColumn: -1, xSplit: 0, ySplit: 9 };
    expect(shouldCancelMutation(mutation('sheet.mutation.set-frozen', scrolled), {}, UNIT, false)).toBe(true);
    expect(shouldCancelMutation(mutation('sheet.mutation.set-frozen', { unitId: UNIT, startRow: 1, startColumn: -1, xSplit: 0, ySplit: 1 }), {}, UNIT, false)).toBe(false);
  });
  it('on the S1 fixtures: every row, column and tab mutation of the blocked actions is cancelled, and the supported ones are not', () => {
    for (const name of ['hide-row', 'hide-column', 'unhide-rows', 'move-columns', 'tab-colour', 'toggle-gridlines', 'hide-sheet', 'column-style-whole-column-bold', 'row-style-whole-row-fill']) {
      const ref = fixture('blocked-reference', name);
      const muts = ref.events.filter((e) => e.phase === 'before' && e.type === 'MUTATION' && e.id.startsWith('sheet.mutation.'));
      const blockedMutations = muts.filter((e) => shouldCancelMutation({ id: e.id, type: CommandType.MUTATION, params: e.params }, e.options ?? {}, UNIT, false));
      const mapped = muts.filter((e) => ALLOWED_MUTATION_IDS.has(e.id));
      // Whole-column bold and whole-row fill are plain set-range-values (S1): allowed, and mapped as cell writes.
      if (name.startsWith('column-style') || name.startsWith('row-style')) {
        expect(mapped.length, name).toBeGreaterThan(0);
        expect(blockedMutations.length, name).toBe(0);
      } else {
        expect(blockedMutations.length, name).toBeGreaterThan(0);
      }
    }
  });
});

describe('isTopLeftFreeze (S1 F7)', () => {
  it('is true when the first scrolled row and column equal the split, or the split is 0', () => {
    expect(isTopLeftFreeze({ startRow: 1, startColumn: -1, xSplit: 0, ySplit: 1 })).toBe(true);
    expect(isTopLeftFreeze({ startRow: 3, startColumn: 2, xSplit: 2, ySplit: 3 })).toBe(true);
    expect(isTopLeftFreeze({ startRow: -1, startColumn: -1, xSplit: 0, ySplit: 0 })).toBe(true);
  });
  it('is false for a freeze made with a scrolled viewport (startRow − ySplit > 0)', () => {
    expect(isTopLeftFreeze({ startRow: 19, startColumn: -1, xSplit: 0, ySplit: 9 })).toBe(false);
    expect(isTopLeftFreeze({ startRow: 1, startColumn: 7, xSplit: 2, ySplit: 1 })).toBe(false);
  });
  it('is false for params it cannot read', () => {
    expect(isTopLeftFreeze(null)).toBe(false);
    expect(isTopLeftFreeze({})).toBe(false);
    expect(isTopLeftFreeze({ startRow: '1', startColumn: 0, xSplit: 0, ySplit: 1 })).toBe(false);
  });
  it('holds for the four recorded freeze fixtures', () => {
    for (const name of ['freeze-first-row', 'freeze-first-column', 'freeze-to-selection', 'freeze-cancel']) {
      const e = fixture('lld', name).events.find((x) => x.phase === 'before' && x.id === 'sheet.mutation.set-frozen');
      expect(isTopLeftFreeze(e?.params), name).toBe(true);
    }
  });
});

describe('isUndoRedo (PO-18)', () => {
  it('is true for Univer’s undo and redo commands only', () => {
    expect(isUndoRedo('univer.command.undo')).toBe(true);
    expect(isUndoRedo('univer.command.redo')).toBe(true);
    expect(isUndoRedo('sheet.command.set-range-values')).toBe(false);
  });
});

describe('isNotLocalEdit and unitIdOf', () => {
  it('isNotLocalEdit is true for fromCollab, onlyLocal and fromChangeset, false for {} and undefined', () => {
    expect(isNotLocalEdit({ fromCollab: true })).toBe(true);
    expect(isNotLocalEdit({ onlyLocal: true })).toBe(true);
    expect(isNotLocalEdit({ fromChangeset: true })).toBe(true);
    expect(isNotLocalEdit({})).toBe(false);
    expect(isNotLocalEdit(undefined)).toBe(false);
    expect(isNotLocalEdit(null)).toBe(false);
  });
  it('unitIdOf reads params.unitId when it is a string', () => {
    expect(unitIdOf({ unitId: 'a' })).toBe('a');
    expect(unitIdOf({ unitId: 1 })).toBeUndefined();
    expect(unitIdOf(null)).toBeUndefined();
    expect(unitIdOf('x')).toBeUndefined();
  });
});

describe('uncalculatedDisplay (PO-30, CL-16)', () => {
  it('shows the formula text in italics and grey for a formula with no cached value', () => {
    const raw = { f: '=A1+B1' };
    const shown = uncalculatedDisplay(raw, raw);
    expect(shown).toMatchObject({ v: '=A1+B1', t: CellValueType.STRING, f: '=A1+B1' });
    expect(shown?.interceptorStyle).toEqual({ it: 1, cl: { rgb: UNCALCULATED_COLOUR } });
  });
  it('does not touch the stored data: the input cell is unchanged and no value is added to it', () => {
    const raw = { f: '=1+1' };
    uncalculatedDisplay(raw, raw);
    expect(raw).toEqual({ f: '=1+1' });
  });
  it('keeps an interceptor style the chain already set', () => {
    const raw = { f: '=A1' };
    expect(uncalculatedDisplay({ ...raw, interceptorStyle: { bl: 1 } }, raw)?.interceptorStyle).toMatchObject({ bl: 1, it: 1 });
  });
  it('leaves a formula with a cached value alone: { v, f } shows v (verified in S1)', () => {
    const raw = { v: 99, t: CellValueType.NUMBER, f: '=SUM(A1:B1)' };
    expect(uncalculatedDisplay(raw, raw)).toBe(raw);
    expect(uncalculatedDisplay({ ...raw, v: 0 }, { ...raw, v: 0 })).toMatchObject({ v: 0 });
  });
  it('leaves cells with no formula, an empty formula, a rich-text body or no data alone', () => {
    const a = { v: 'x' };
    expect(uncalculatedDisplay(a, a)).toBe(a);
    const b = { f: '' };
    expect(uncalculatedDisplay(b, b)).toBe(b);
    const c = { f: '=A1', p: { id: 'p', body: { dataStream: 'x\r\n' }, documentStyle: {} } };
    expect(uncalculatedDisplay(c, c)).toBe(c);
    expect(uncalculatedDisplay(null, null)).toBeNull();
    expect(uncalculatedDisplay(undefined, undefined)).toBeUndefined();
  });
});
