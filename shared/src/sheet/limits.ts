/**
 * Format limits of the sheet model (LLD Part 1 §9.3). They come from the xlsx and ODF
 * limits. They are format-validity limits, not per-user change limits.
 *
 * @module
 */

/** Most rows in a sheet (xlsx). */
export const MAX_ROWS = 1_048_576;
/** Most columns in a sheet (xlsx, column `XFD`). */
export const MAX_COLS = 16_384;
/** Most characters in a sheet name. */
export const MAX_SHEET_NAME_LENGTH = 31;
/** Most characters in a formula `f`, which has no leading `=`. */
export const MAX_FORMULA_LENGTH = 8192;
/** Most characters in a string cell value. */
export const MAX_STRING_LENGTH = 32_767;
/** Most characters in a number format code. */
export const MAX_NUM_FMT_LENGTH = 255;
/** Largest column width, in pt. */
export const MAX_COL_WIDTH = 2000;
/** Largest row height, in pt. */
export const MAX_ROW_HEIGHT = 409;
/** Smallest font size, in pt. */
export const MIN_FONT_SIZE = 1;
/** Largest font size, in pt. */
export const MAX_FONT_SIZE = 409;
