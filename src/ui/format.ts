/** Formatting helpers shared by the TUI components. */
import sliceAnsi from "slice-ansi";
import stringWidth from "string-width";
import wrapAnsi from "wrap-ansi";
import type { Statuses } from "../types";

export function missingTunnelUrlMessage(state: Statuses["tunnel"]["state"]): string {
  switch (state) {
    case "up":
      return "Named tunnel needs tunnel.url";
    case "error":
      return "Tunnel failed. See the tunnel error below.";
    case "stopped":
      return "Tunnel stopped";
    default:
      return "Waiting for tunnel…";
  }
}

/** Visible width of a string, ignoring ANSI escapes. */
export function visibleWidth(text: string): number {
  return stringWidth(text);
}

/** Hard clip a single line to `width` visible columns (ANSI-aware). */
export function clip(text: string, width: number): string {
  if (width <= 0) return "";
  const single = text.replace(/\r?\n/g, " ");
  return stringWidth(single) <= width ? single : sliceAnsi(single, 0, width);
}

/** Pad with spaces to exactly `width` visible columns. */
export function pad(text: string, width: number): string {
  const clipped = clip(text, width);
  const diff = width - stringWidth(clipped);
  return diff > 0 ? clipped + " ".repeat(diff) : clipped;
}

/** Pad to `width`, then hard-clip so nothing ever wraps the terminal. */
export function exact(text: string, width: number): string {
  return pad(text, width);
}

/** Wrap plain text to `width`, hard-breaking long words. */
export function wrapLines(text: string, width: number): string[] {
  if (width <= 1) return [text];
  return wrapAnsi(text, width, { hard: true, trim: false }).split("\n");
}

export function formatClock(ts: number): string {
  const date = new Date(ts);
  const pad2 = (n: number) => String(n).padStart(2, "0");
  return `${pad2(date.getHours())}:${pad2(date.getMinutes())}:${pad2(date.getSeconds())}`;
}

export function formatDuration(ms: number | undefined): string {
  if (ms === undefined) return "";
  if (ms < 1000) return `${Math.round(ms)}ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(ms < 10_000 ? 2 : 1)}s`;
  const minutes = Math.floor(ms / 60_000);
  const seconds = Math.round((ms % 60_000) / 1000);
  return `${minutes}m${String(seconds).padStart(2, "0")}s`;
}

function shortValue(value: unknown, max = 48): string {
  if (value === null) return "null";
  if (typeof value === "string") {
    const oneLine = value.replace(/\s+/g, " ");
    return `"${oneLine.length > max ? oneLine.slice(0, max - 1) + "…" : oneLine}"`;
  }
  if (typeof value === "object") {
    const json = JSON.stringify(value);
    return json.length > max ? json.slice(0, max - 1) + "…" : json;
  }
  return String(value);
}

/** A one-line preview of tool-call arguments for the summary row. */
export function summarizeArgs(args: Record<string, unknown> | undefined): string {
  if (!args) return "";
  const entries = Object.entries(args).filter(([, v]) => v !== undefined);
  if (entries.length === 0) return "";
  return entries
    .slice(0, 3)
    .map(([k, v]) => `${k}=${shortValue(v)}`)
    .join("  ");
}

export function prettyJson(value: unknown, maxLines = 200): string {
  if (value === undefined) return "";
  let text: string;
  try {
    text = typeof value === "string" ? value : JSON.stringify(value, null, 2);
  } catch {
    text = String(value);
  }
  const lines = text.split("\n");
  if (lines.length <= maxLines) return text;
  return [...lines.slice(0, maxLines), `… (${lines.length - maxLines} more lines)`].join("\n");
}

/** Prefer the client's declared name, fall back to something readable. */
export function clientLabel(name: string | undefined, key: string): string {
  if (name && !name.startsWith("ua:") && !name.startsWith("sid:")) return name;
  const ua = key.startsWith("ua:") ? key.slice(3).split("|")[0] : undefined;
  if (ua && ua !== "unknown-agent") return ua;
  if (key.startsWith("sid:")) return key.slice(4, 12);
  return "unknown client";
}
