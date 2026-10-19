/** Colors and glyphs, kept in one place. */

export const colors = {
  bg: "black",
  border: "gray",
  borderActive: "cyan",
  title: "cyanBright",
  url: "greenBright",
  dim: "gray",
  text: "white",
  good: "green",
  bad: "red",
  warn: "yellow",
  pending: "yellow",
  tool: "magentaBright",
  request: "blue",
  system: "gray",
  selectedBg: "cyan",
  selectedFg: "black",
  accent: "cyanBright",
};

export const glyph = {
  up: "●",
  down: "○",
  starting: "◌",
  stopped: "◍",
  error: "✕",
  ok: "✓",
  pending: "⟳",
  warn: "!",
  tool: "⚙",
  request: "→",
  info: "•",
  arrow: "↳",
  selected: "▸",
  pointer: "❯",
};

export function stateGlyph(state: string): string {
  switch (state) {
    case "up":
      return glyph.up;
    case "down":
    case "error":
      return glyph.error;
    case "stopped":
      return glyph.stopped;
    default:
      return glyph.starting;
  }
}

export function stateColor(state: string): string {
  switch (state) {
    case "up":
      return colors.good;
    case "down":
    case "error":
      return colors.bad;
    case "stopped":
      return colors.dim;
    default:
      return colors.pending;
  }
}

export function statusGlyph(status: string): string {
  switch (status) {
    case "ok":
      return glyph.ok;
    case "error":
      return glyph.error;
    case "pending":
      return glyph.pending;
    default:
      return glyph.info;
  }
}

export function statusColor(status: string): string {
  switch (status) {
    case "ok":
      return colors.good;
    case "error":
      return colors.bad;
    case "pending":
      return colors.pending;
    default:
      return colors.dim;
  }
}
