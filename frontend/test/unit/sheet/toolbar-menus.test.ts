/**
 * `toolbarMenus.ts` (LLD Part 3 §2.1, §0.5 S-59): `toolbar.sheet.items` → Univer menu ids.
 */
import { describe, expect, it } from 'vitest';
import { SHEET_TOOLBAR_ITEMS } from '../../../src/options.js';
import { hiddenMenus } from '../../../src/sheet/blocked.js';
import { SHEET_TOOLBAR_MENU_IDS, hiddenToolbarMenuIds } from '../../../src/sheet/toolbarMenus.js';

describe('SHEET_TOOLBAR_MENU_IDS', () => {
  it('has menu ids for every item, and no id is shared or already hidden as a blocked feature', () => {
    const seen = new Set<string>();
    const blocked = hiddenMenus();
    for (const item of SHEET_TOOLBAR_ITEMS) {
      const ids = SHEET_TOOLBAR_MENU_IDS[item];
      expect(ids.length, item).toBeGreaterThan(0);
      for (const id of ids) {
        expect(seen.has(id), id).toBe(false);
        expect(blocked[id], id).toBeUndefined();
        seen.add(id);
      }
    }
  });
});

describe('hiddenToolbarMenuIds', () => {
  it('hides nothing when every item is listed', () => {
    expect(hiddenToolbarMenuIds(SHEET_TOOLBAR_ITEMS)).toEqual([]);
  });
  it('hides the menu ids of the items that are left out', () => {
    const hidden = hiddenToolbarMenuIds(['bold', 'italic']);
    expect(hidden).toContain('sheet.command.set-range-underline');
    expect(hidden).toContain('sheet.toolbar.sheet-frozen');
    expect(hidden).not.toContain('sheet.command.set-range-bold');
    expect(hidden).toHaveLength(18);
  });
  it('hides all 20 when the list is empty, and feeds hiddenMenus()', () => {
    const hidden = hiddenToolbarMenuIds([]);
    expect(hidden).toHaveLength(20);
    expect(hiddenMenus(hidden)['sheet.menu.paste']).toEqual({ hidden: true });
  });
});
