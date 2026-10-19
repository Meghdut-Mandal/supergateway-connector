/**
 * Fixed screen geometry shared by the renderer and the mouse hit-tester.
 *
 * The frame is pinned to the top of the alternate screen, so a rendered line
 * maps 1:1 to a terminal row and a click can be turned into the right target
 * without measuring anything at runtime.
 */

/** Header box: 2 content lines + 2 border lines. */
export const HEADER_H = 4;
/** List box border (top + bottom). */
export const LIST_BORDER = 2;
export const FOOTER_H = 1;
export const CHROME = HEADER_H + LIST_BORDER + FOOTER_H;

/** Terminal row (1-based) of the first line inside the list. */
export const LIST_FIRST_ROW = HEADER_H + 2;

/** Terminal row (1-based) of the header's URL line. */
export const URL_ROW = 2;
/** First column (1-based) of the URL text: border + padding + "MCP URL  ". */
export const URL_START_COL = 1 + 1 + "MCP URL  ".length + 1;

/** True when a mouse click landed on the header's URL line. */
export function hitTestUrl(column: number, row: number): boolean {
  return row === URL_ROW && column >= URL_START_COL;
}
