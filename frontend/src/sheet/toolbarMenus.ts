/**
 * `toolbar.sheet.items` → Univer menu ids (LLD Part 3 §2.1, §0.5 S-59). The ids are the
 * `data-u-command` values of the ribbon in Univer 1.5.2 with the S-54 plugin set. An item that
 * is not in `items` has its menu ids hidden through `hiddenMenus()`.
 *
 * @module
 */
import { SHEET_TOOLBAR_ITEMS, type SheetToolbarItemId } from '../options.js';

/** The Univer menu ids of each sheet toolbar item. */
export const SHEET_TOOLBAR_MENU_IDS: Readonly<Record<SheetToolbarItemId, readonly string[]>> = Object.freeze({
  paste: ['sheet.menu.paste'],
  formatPainter: ['ui.operation.activate-format-painter'],
  clearFormat: ['ui.command.clear-formatting'],
  fontFamily: ['sheet.command.set-range-font-family'],
  fontSize: ['sheet.command.set-range-fontsize'],
  fontSizeIncrease: ['sheet.command.set-range-font-increase'],
  fontSizeDecrease: ['sheet.command.set-range-font-decrease'],
  bold: ['sheet.command.set-range-bold'],
  italic: ['sheet.command.set-range-italic'],
  underline: ['sheet.command.set-range-underline'],
  strike: ['sheet.command.set-range-stroke'],
  textColor: ['sheet.command.set-range-text-color'],
  fillColor: ['sheet.command.set-background-color'],
  border: ['sheet.command.set-border-basic'],
  alignHorizontal: ['sheet.command.set-horizontal-text-align'],
  alignVertical: ['sheet.command.set-vertical-text-align'],
  wrap: ['sheet.command.set-text-wrap'],
  merge: ['sheet.command.add-worksheet-merge'],
  freeze: ['sheet.toolbar.sheet-frozen'],
  zoom: ['sheet.menu.zoom-ratio'],
});

/** The menu ids to hide for the items that are not in `items`. */
export function hiddenToolbarMenuIds(items: readonly SheetToolbarItemId[]): string[] {
  const keep = new Set<SheetToolbarItemId>(items);
  return SHEET_TOOLBAR_ITEMS.filter((id) => !keep.has(id)).flatMap((id) => [...SHEET_TOOLBAR_MENU_IDS[id]]);
}
