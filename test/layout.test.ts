import { expect, test } from "bun:test";
import { CHROME, FOOTER_H, HEADER_H, LIST_BORDER, LIST_FIRST_ROW, URL_ROW, URL_START_COL, hitTestUrl } from "../src/ui/layout";

test("screen geometry is consistent", () => {
  expect(HEADER_H).toBe(4);
  expect(LIST_BORDER).toBe(2);
  expect(FOOTER_H).toBe(1);
  expect(CHROME).toBe(HEADER_H + LIST_BORDER + FOOTER_H);
  // Header (4) + list top border (1) => first list row is terminal line 6.
  expect(LIST_FIRST_ROW).toBe(6);
});

test("the URL starts after the border, padding and 'MCP URL  ' label", () => {
  // border(1) + padding(1) + "MCP URL  " (9) => URL starts at column 12.
  expect(URL_START_COL).toBe(12);
  expect(URL_ROW).toBe(2);
});

test("hitTestUrl accepts clicks on the URL line only", () => {
  expect(hitTestUrl(URL_START_COL, URL_ROW)).toBe(true);
  expect(hitTestUrl(60, URL_ROW)).toBe(true);
  // Left of the URL (the "MCP URL" label / border) is not a hit.
  expect(hitTestUrl(URL_START_COL - 1, URL_ROW)).toBe(false);
  expect(hitTestUrl(1, URL_ROW)).toBe(false);
  // Other rows (header borders, list rows, footer) are not hits.
  expect(hitTestUrl(60, 1)).toBe(false);
  expect(hitTestUrl(60, 3)).toBe(false);
  expect(hitTestUrl(60, LIST_FIRST_ROW)).toBe(false);
});
