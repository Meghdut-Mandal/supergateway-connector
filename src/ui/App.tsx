/**
 * The root TUI component: pinned header, scrollable tool-call list and a
 * footer. Rows are built once per render and the parallel `layout` map is
 * reused for mouse hit-testing, so a click always lands on the right call.
 */
import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { Box, Text, useApp, useWindowSize } from "ink";
import type { Store } from "../store";
import type { ClientRef, UiEvent } from "../types";
import { Header } from "./Header";
import { buildRows } from "./rows";
import { clip } from "./format";
import { colors, glyph } from "./theme";
import { useTerminalInput } from "./useTerminalInput";

const HEADER_H = 4;
const LIST_BORDER = 2;
const FOOTER_H = 1;
const CHROME = HEADER_H + LIST_BORDER + FOOTER_H;
/** Terminal row (1-based) of the first list content line. */
const LIST_FIRST_ROW = HEADER_H + 2;

type Filter = "tools" | "all" | "system";
const FILTER_ORDER: Filter[] = ["tools", "all", "system"];

function filterEvents(events: UiEvent[], filter: Filter): UiEvent[] {
  if (filter === "all") return events;
  if (filter === "system") return events.filter((event) => event.kind === "system");
  // "tools" is the focused view: tool calls, plus hard failures from anywhere.
  return events.filter((event) => {
    if (event.kind === "tool_call") return true;
    if (event.kind === "system") return event.level === "error";
    return event.status === "error";
  });
}

export interface AppProps {
  store: Store;
  configName: string;
  mcpPath: string;
  initialFilter: Filter;
  onQuit: () => void;
  /** Override terminal size (used by tests / renderToString). */
  columns?: number;
  rows?: number;
}

export function App({ store, configName, mcpPath, initialFilter, onQuit, columns: columnsProp, rows: rowsProp }: AppProps) {
  const snapshot = useSyncExternalStore(store.subscribe, store.getSnapshot);
  const window = useWindowSize();
  const columns = columnsProp ?? window.columns;
  const rows = rowsProp ?? window.rows;
  const { exit } = useApp();

  const [filter, setFilter] = useState<Filter>(initialFilter);
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  const [selectedId, setSelectedId] = useState<string | undefined>();
  const [scrollTop, setScrollTop] = useState(0);
  const [follow, setFollow] = useState(true);

  const viewportHeight = Math.max(1, rows - CHROME);
  const contentWidth = Math.max(20, columns - 4);

  const events = useMemo(() => filterEvents(snapshot.events, filter), [snapshot.events, filter]);
  const clients = useMemo(() => {
    const map = new Map<string, ClientRef>();
    for (const client of snapshot.clients) map.set(client.key, client);
    return map;
  }, [snapshot.clients]);

  const { rows: rowNodes, layout, startRow, totalRows } = useMemo(
    () => buildRows(events, expanded, selectedId, clients, contentWidth),
    [events, expanded, selectedId, clients, contentWidth],
  );

  const scrollMax = Math.max(0, totalRows - viewportHeight);
  const atBottom = scrollTop + viewportHeight >= totalRows;

  // Keep the window pinned to the bottom while following, and clamped when not.
  useEffect(() => {
    setScrollTop((previous) => {
      if (follow) return Math.max(0, totalRows - viewportHeight);
      return Math.min(previous, Math.max(0, totalRows - viewportHeight));
    });
  }, [totalRows, viewportHeight, follow]);

  const quit = useCallback(() => {
    exit();
    onQuit();
  }, [exit, onQuit]);

  const toggle = useCallback((id: string) => {
    setExpanded((previous) => {
      const next = new Set(previous);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  const scrollBy = useCallback(
    (delta: number) => {
      setScrollTop((previous) => {
        const next = Math.max(0, Math.min(scrollMax, previous + delta));
        setFollow(next + viewportHeight >= totalRows);
        return next;
      });
    },
    [scrollMax, viewportHeight, totalRows],
  );

  const ensureVisible = useCallback(
    (index: number) => {
      const start = startRow[index] ?? 0;
      const end = (startRow[index + 1] ?? totalRows) - 1;
      setScrollTop((previous) => {
        let next = previous;
        if (start < previous) next = start;
        else if (end >= previous + viewportHeight) next = end - viewportHeight + 1;
        next = Math.max(0, Math.min(Math.max(0, totalRows - viewportHeight), next));
        setFollow(next + viewportHeight >= totalRows);
        return next;
      });
    },
    [startRow, totalRows, viewportHeight],
  );

  const moveSelection = useCallback(
    (delta: number) => {
      if (events.length === 0) return;
      let index = events.findIndex((event) => event.id === selectedId);
      if (index === -1) index = events.length - 1;
      else index = Math.max(0, Math.min(events.length - 1, index + delta));
      const event = events[index]!;
      setSelectedId(event.id);
      ensureVisible(index);
    },
    [events, selectedId, ensureVisible],
  );

  const cycleFilter = useCallback(() => {
    setFilter((previous) => FILTER_ORDER[(FILTER_ORDER.indexOf(previous) + 1) % FILTER_ORDER.length]!);
  }, []);

  useTerminalInput({
    onKey: (key) => {
      switch (key.name) {
        case "up":
          moveSelection(-1);
          break;
        case "down":
          moveSelection(1);
          break;
        case "pageup":
          scrollBy(-viewportHeight);
          break;
        case "pagedown":
          scrollBy(viewportHeight);
          break;
        case "home":
          setScrollTop(0);
          setFollow(false);
          break;
        case "end":
          setScrollTop(Math.max(0, totalRows - viewportHeight));
          setFollow(true);
          break;
        case "enter":
        case "space":
          if (selectedId) toggle(selectedId);
          break;
        case "escape":
          setExpanded(new Set());
          break;
        case "ctrl-c":
          quit();
          break;
        case "char":
          if (key.char === "q") quit();
          else if (key.char === "f") cycleFilter();
          else if (key.char === "c") store.clear();
          else if (key.char === "e" && selectedId) toggle(selectedId);
          else if (key.char === "g") {
            setScrollTop(0);
            setFollow(false);
          } else if (key.char === "G") {
            setScrollTop(Math.max(0, totalRows - viewportHeight));
            setFollow(true);
          }
          break;
      }
    },
    onClick: (_x, y) => {
      const rowInList = y - LIST_FIRST_ROW;
      if (rowInList < 0 || rowInList >= viewportHeight) return;
      const eventIndex = layout[scrollTop + rowInList];
      if (eventIndex === undefined || eventIndex < 0) return;
      const event = events[eventIndex];
      if (!event) return;
      setSelectedId(event.id);
      toggle(event.id);
    },
    onWheel: (direction) => scrollBy(direction * 3),
  });

  const visible = rowNodes.slice(scrollTop, scrollTop + viewportHeight);
  const padding = Math.max(0, viewportHeight - visible.length);
  const below = Math.max(0, totalRows - (scrollTop + viewportHeight));
  const toolCount = snapshot.events.filter((event) => event.kind === "tool_call").length;

  return (
    <Box flexDirection="column" height={rows} width={columns} overflow="hidden">
      <Header statuses={snapshot.statuses} configName={configName} mcpPath={mcpPath} width={columns} clientCount={snapshot.clients.length} />

      <Box
        flexDirection="column"
        height={viewportHeight + LIST_BORDER}
        borderStyle="round"
        borderColor={colors.border}
        paddingX={1}
        overflow="hidden"
      >
        {visible.map((row) => (
          <Box key={row.key} height={1} overflow="hidden">
            {row.node}
          </Box>
        ))}
        {Array.from({ length: padding }, (_, index) => (
          <Box key={`pad-${index}`} height={1}>
            <Text> </Text>
          </Box>
        ))}
      </Box>

      <Box height={FOOTER_H} paddingX={1} overflow="hidden">
        <Text color={colors.dim}>
          {clip(
            `↑/↓ move · ⏎ expand · click row to expand · wheel scroll · f filter[${filter}] · e expand · c clear · q quit`,
            Math.max(20, columns - 30),
          )}
        </Text>
        <Box flexGrow={1} />
        {below > 0 ? (
          <Text color={colors.warn}>
            {glyph.down} {below} new{"   "}
          </Text>
        ) : null}
        <Text color={colors.dim}>
          {toolCount} calls
          {snapshot.dropped ? ` · ${snapshot.dropped} dropped` : ""}
        </Text>
      </Box>
    </Box>
  );
}
