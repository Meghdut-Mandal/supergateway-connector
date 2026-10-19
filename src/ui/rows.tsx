/**
 * Turns the filtered event list into renderable, single-line rows plus a
 * parallel `layout` map (row -> event index) used for mouse hit-testing.
 *
 * Every row occupies exactly one terminal line, and every line is clipped
 * to the content width so Ink never wraps and the click math stays exact.
 */
import { Box, Text } from "ink";
import type { ReactNode } from "react";
import type { ClientRef, UiEvent } from "../types";
import { clientLabel, clip, exact, formatClock, formatDuration, prettyJson, summarizeArgs, wrapLines } from "./format";
import { colors, glyph, statusColor, statusGlyph } from "./theme";

export interface DetailLine {
  text: string;
  color?: string;
  dim?: boolean;
  bold?: boolean;
}

export interface RowList {
  rows: { key: string; node: ReactNode }[];
  /** row index -> index into the events array, or -1 for padding rows. */
  layout: number[];
  /** event index -> first row index. */
  startRow: number[];
  totalRows: number;
}

function detailFor(event: UiEvent, client: ClientRef | undefined, width: number): DetailLine[] {
  const lines: DetailLine[] = [];
  const inner = Math.max(10, width - 6);
  const pushBlock = (label: string, body: string, color: string) => {
    if (!body) return;
    lines.push({ text: `↳ ${label}`, color, bold: true });
    for (const raw of body.split("\n")) {
      for (const wrapped of wrapLines(raw.length ? raw : " ", inner)) {
        lines.push({ text: `    ${wrapped}`, color: colors.text, dim: true });
      }
    }
  };

  if (event.kind === "tool_call") {
    const who = clientLabel(client?.name, event.clientKey);
    lines.push({
      text: `↳ client   ${who}${client?.version ? ` ${client.version}` : ""}${client?.userAgent ? `  ·  ua: ${client.userAgent}` : ""}`,
      color: colors.accent,
    });
    lines.push({
      text: `↳ request  id ${String(event.requestId)}  ·  tools/call${event.sessionId ? `  ·  session ${event.sessionId}` : ""}`,
      color: colors.dim,
    });
    lines.push({
      text: `↳ status   ${statusGlyph(event.status)} ${event.status}${
        event.durationMs !== undefined ? `  ·  ${formatDuration(event.durationMs)}` : ""
      }`,
      color: statusColor(event.status),
    });
    if (event.args && Object.keys(event.args).length > 0) {
      pushBlock("arguments", prettyJson(event.args, 60), colors.tool);
    } else {
      lines.push({ text: "↳ arguments (none)", color: colors.dim });
    }
    if (event.error) pushBlock("error", event.error, colors.bad);
    if (event.resultText) pushBlock("result", event.resultText, colors.good);
    else if (event.result !== undefined) pushBlock("result", prettyJson(event.result, 60), colors.good);
  } else if (event.kind === "request") {
    const who = clientLabel(client?.name, event.clientKey);
    lines.push({ text: `↳ client   ${who}`, color: colors.accent });
    lines.push({
      text: `↳ method   ${event.method}  ·  id ${String(event.requestId)}${
        event.durationMs !== undefined ? `  ·  ${formatDuration(event.durationMs)}` : ""
      }`,
      color: colors.dim,
    });
    if (event.params && Object.keys(event.params as object).length) {
      pushBlock("params", prettyJson(event.params, 40), colors.request);
    }
    if (event.error) pushBlock("error", event.error, colors.bad);
    else if (event.result !== undefined) pushBlock("result", prettyJson(event.result, 40), colors.good);
  } else {
    lines.push({ text: `↳ source   ${event.source}  ·  ${event.level}`, color: colors.dim });
    lines.push({ text: `↳ message  ${event.message}`, color: colors.text });
    if (event.detail) pushBlock("detail", event.detail, colors.dim);
  }
  return lines;
}

export function buildRows(
  events: UiEvent[],
  expanded: Set<string>,
  selectedId: string | undefined,
  clients: Map<string, ClientRef>,
  width: number,
): RowList {
  const rows: { key: string; node: ReactNode }[] = [];
  const layout: number[] = [];
  const startRow: number[] = [];

  for (let index = 0; index < events.length; index++) {
    const event = events[index]!;
    startRow.push(rows.length);
    layout.push(index);
    rows.push({ key: event.id, node: renderSummary(event, clients, width, event.id === selectedId, expanded.has(event.id)) });

    if (expanded.has(event.id)) {
      const clientKey = event.kind === "system" ? undefined : event.clientKey;
      for (const [i, line] of detailFor(event, clientKey ? clients.get(clientKey) : undefined, width).entries()) {
        layout.push(index);
        rows.push({
          key: `${event.id}:d${i}`,
          node: (
            <Text color={line.color} dimColor={line.dim} bold={line.bold}>
              {clip(line.text, width)}
            </Text>
          ),
        });
      }
    }
  }
  return { rows, layout, startRow, totalRows: rows.length };
}

function renderSummary(
  event: UiEvent,
  clients: Map<string, ClientRef>,
  width: number,
  selected: boolean,
  isExpanded: boolean,
): ReactNode {
  const pointer = selected ? glyph.pointer : " ";
  const caret = isExpanded ? "▾" : "▸";

  if (event.kind === "system") {
    const color = event.level === "error" ? colors.bad : event.level === "warn" ? colors.warn : event.level === "success" ? colors.good : colors.dim;
    return (
      <Box overflow="hidden">
        <Col width={2}>
          <Text color={colors.accent}>{pointer}</Text>
        </Col>
        <Col width={2}>
          <Text color={color}>{glyph.info} </Text>
        </Col>
        <Col width={9}>
          <Text color={colors.dim}>{formatClock(event.ts)} </Text>
        </Col>
        <Col width={10}>
          <Text color={colors.dim}>[{event.source}] </Text>
        </Col>
        <Box flexGrow={1} overflow="hidden">
          <Text color={color} dimColor={event.level === "info"}>
            {clip(event.message, Math.max(4, width - 23))}
          </Text>
        </Box>
      </Box>
    );
  }

  const isTool = event.kind === "tool_call";
  const client = clients.get(event.clientKey);
  const who = clientLabel(client?.name, event.clientKey);
  const toolWidth = Math.max(16, Math.min(34, Math.round(width * 0.26)));
  const clientWidth = Math.max(12, Math.min(24, Math.round(width * 0.22)));
  // Boxes: pointer 2, caret 2, glyph 2, time 9, tool (toolWidth+1), arrow 2,
  // client clientWidth, duration 9. Keep the tail budget in sync so the last
  // column is clipped by us, not by the parent border.
  const fixed = 2 + 2 + 2 + 9 + (toolWidth + 1) + 2 + clientWidth + 9;
  const tail = Math.max(4, width - fixed);
  const time = formatDuration(event.durationMs) || (event.status === "pending" ? "…" : "");

  const name = isTool ? event.tool : event.method;
  const args = isTool ? summarizeArgs(event.args) : "";

  return (
    <Box overflow="hidden">
      <Col width={2}>
        <Text color={colors.accent}>{pointer}</Text>
      </Col>
      <Col width={2}>
        <Text color={colors.dim}>{caret} </Text>
      </Col>
      <Col width={2}>
        <Text color={statusColor(event.status)}>{statusGlyph(event.status)} </Text>
      </Col>
      <Col width={9}>
        <Text color={colors.dim}>{formatClock(event.ts)} </Text>
      </Col>
      <Col width={toolWidth + 1}>
        <Text color={isTool ? colors.tool : colors.request} bold={isTool}>
          {exact(name, toolWidth) + " "}
        </Text>
      </Col>
      <Col width={2}>
        <Text color={colors.dim}>← </Text>
      </Col>
      <Col width={clientWidth}>
        <Text color={colors.accent}>{exact(who, clientWidth - 1) + " "}</Text>
      </Col>
      <Col width={9}>
        <Text color={colors.dim}>{exact(time, 8) + " "}</Text>
      </Col>
      <Box flexGrow={1} overflow="hidden">
        <Text color={colors.dim}>{clip(args, tail)}</Text>
      </Box>
    </Box>
  );
}

/** A fixed-width, non-shrinking column. */
function Col({ width, children }: { width: number; children: ReactNode }) {
  return (
    <Box width={width} flexShrink={0} overflow="hidden">
      {children}
    </Box>
  );
}
