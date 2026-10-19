import { expect, test } from "bun:test";
import { renderToString } from "ink";
import stringWidth from "string-width";
import stripAnsi from "strip-ansi";
import { Store } from "../src/store";
import { App } from "../src/ui/App";
import { URL_START_COL } from "../src/ui/layout";

function sampleStore(): Store {
  const store = new Store();
  store.setStatus("tunnel", { state: "up", url: "https://silly-words-here.trycloudflare.com" });
  store.setStatus("gateway", { state: "up", port: 8000 });
  store.setStatus("proxy", { state: "up", port: 8001 });
  store.setStatus("mcp", { state: "up", latencyMs: 12 });
  store.setMcpServer("WebStorm MCP Server", "2026.2.3");
  store.touchClient("ua:mcp-remote/0.1.0|127.0.0.1", { name: "claude-ai", version: "1.2" });
  store.addToolCall({
    method: "tools/call",
    tool: "read_file",
    args: { file_path: "src/index.ts" },
    clientKey: "ua:mcp-remote/0.1.0|127.0.0.1",
    requestId: 1,
    status: "ok",
    startedAt: Date.now(),
    durationMs: 120,
  });
  return store;
}

test("renders the persistent URL and a tool call row", () => {
  const output = renderToString(
    <App store={sampleStore()} configName="config.json" mcpPath="/mcp" initialFilter="tools" onQuit={() => {}} columns={120} rows={30} />,
    { columns: 120 },
  );
  expect(output).toContain("https://silly-words-here.trycloudflare.com/mcp");
  expect(output).toContain("read_file");
  expect(output).toContain("claude-ai");
  expect(output).toContain("WebStorm MCP Server");
  expect(output).toContain("MCP");
});

test("the system filter hides tool calls", () => {
  const store = sampleStore();
  store.addSystem("warn", "gateway", "something happened");
  const output = renderToString(
    <App store={store} configName="config.json" mcpPath="/mcp" initialFilter="system" onQuit={() => {}} columns={120} rows={30} />,
    { columns: 120 },
  );
  expect(output).toContain("something happened");
  expect(output).not.toContain("read_file");
});

test("the first list row sits on terminal line 6 (click math)", () => {
  const output = renderToString(
    <App store={sampleStore()} configName="config.json" mcpPath="/mcp" initialFilter="tools" onQuit={() => {}} columns={120} rows={30} />,
    { columns: 120 },
  );
  const lines = output.split("\n");
  // 1: header top border, 2-3: header content, 4: header bottom border,
  // 5: list top border, 6: first tool-call row.
  expect(lines[4]).toContain("╭");
  expect(lines[5]).toContain("read_file");
});

test("the URL is rendered at the column the click hit-test expects", () => {
  const output = renderToString(
    <App store={sampleStore()} configName="config.json" mcpPath="/mcp" initialFilter="tools" onQuit={() => {}} columns={120} rows={30} />,
    { columns: 120 },
  );
  const urlLine = stripAnsi(output.split("\n")[1]!);
  expect(urlLine.slice(URL_START_COL - 1).startsWith("https://")).toBe(true);
});

test("no rendered line exceeds the terminal width", () => {
  const store = sampleStore();
  store.addSystem("error", "gateway", "a very long error message ".repeat(6));
  for (const columns of [40, 60, 80, 120, 200]) {
    const output = renderToString(
      <App store={store} configName="config.json" mcpPath="/mcp" initialFilter="all" onQuit={() => {}} columns={columns} rows={24} />,
      { columns },
    );
    for (const line of output.split("\n")) {
      // string-width ignores ANSI escapes; anything wider than the terminal wraps.
      expect(stringWidth(line)).toBeLessThanOrEqual(columns);
    }
  }
});
