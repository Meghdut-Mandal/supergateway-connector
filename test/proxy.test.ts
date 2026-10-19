import { afterEach, expect, test } from "bun:test";
import type { Server } from "bun";
import { McpProxy } from "../src/mcp-proxy";
import { Store } from "../src/store";
import type { ToolCallEvent } from "../src/types";

function sse(value: unknown): Response {
  return new Response(`event: message\ndata: ${JSON.stringify(value)}\n\n`, {
    headers: { "content-type": "text/event-stream" },
  });
}

function makeUpstream() {
  return Bun.serve({
    port: 0,
    async fetch(req) {
      // The persistent client connection: a long-lived SSE stream (GET).
      if (req.method === "GET") {
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(new TextEncoder().encode(": ready\n\n"));
            setTimeout(() => controller.close(), 30);
          },
        });
        return new Response(stream, { headers: { "content-type": "text/event-stream" } });
      }
      const body: any = await req.json();
      const messages = Array.isArray(body) ? body : [body];
      const responses = messages.map((m: any) => {
        if (m.method === "initialize") {
          return {
            jsonrpc: "2.0",
            id: m.id,
            result: {
              protocolVersion: "2025-06-18",
              capabilities: { tools: {} },
              serverInfo: { name: "Fake MCP Server", version: "1.0.0" },
            },
          };
        }
        if (m.method === "tools/call") {
          const name = m.params?.name;
          if (name === "boom") {
            return { jsonrpc: "2.0", id: m.id, result: { isError: true, content: [{ type: "text", text: "kaboom" }] } };
          }
          return { jsonrpc: "2.0", id: m.id, result: { content: [{ type: "text", text: `hello ${name}` }] } };
        }
        return { jsonrpc: "2.0", id: m.id, error: { code: -32601, message: "method not found" } };
      });
      return sse(Array.isArray(body) ? responses : responses[0]);
    },
  });
}

async function waitFor(condition: () => boolean, timeoutMs = 3000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (condition()) return;
    await Bun.sleep(10);
  }
  throw new Error("timed out waiting for condition");
}

let upstream: Server<any> | undefined;
let proxy: McpProxy | undefined;

afterEach(async () => {
  await proxy?.stop();
  upstream?.stop(true);
  proxy = undefined;
  upstream = undefined;
});

async function setup() {
  upstream = makeUpstream();
  const store = new Store();
  proxy = new McpProxy({
    host: "127.0.0.1",
    port: 0,
    upstream: `http://127.0.0.1:${upstream.port}`,
    store,
  });
  const port = await proxy.start();
  const base = `http://127.0.0.1:${port}/mcp`;
  const post = (payload: unknown) =>
    fetch(base, {
      method: "POST",
      headers: { "content-type": "application/json", "user-agent": "test-client/1.0" },
      body: JSON.stringify(payload),
    });
  return { store, post, base };
}

test("captures a tool call, its result, duration and client", async () => {
  const { store, post } = await setup();

  await post({
    jsonrpc: "2.0",
    id: 1,
    method: "initialize",
    params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "unit-test", version: "9.9" } },
  });

  const res = await post({
    jsonrpc: "2.0",
    id: 2,
    method: "tools/call",
    params: { name: "read_file", arguments: { file_path: "/tmp/x.ts" } },
  });
  await res.text();

  await waitFor(() => store.getSnapshot().events.some((e) => e.kind === "tool_call" && e.status === "ok"));

  const event = store.getSnapshot().events.find((e): e is ToolCallEvent => e.kind === "tool_call")!;
  expect(event.tool).toBe("read_file");
  expect(event.args).toEqual({ file_path: "/tmp/x.ts" });
  expect(event.resultText).toContain("hello read_file");
  expect(event.clientKey).toContain("test-client");
  expect(event.durationMs).toBeGreaterThanOrEqual(0);

  // The client's declared name replaces the raw user-agent label.
  const client = store.getClient(event.clientKey)!;
  expect(client.name).toBe("unit-test");
  expect(client.version).toBe("9.9");
  expect(client.toolCalls).toBe(1);

  // Server identity is learned from the initialize result.
  expect(store.getSnapshot().statuses.mcp.serverName).toBe("Fake MCP Server");
});

test("marks MCP tool errors (isError) as errors", async () => {
  const { store, post } = await setup();
  const res = await post({ jsonrpc: "2.0", id: 5, method: "tools/call", params: { name: "boom", arguments: {} } });
  await res.text();

  await waitFor(() => store.getSnapshot().events.some((e) => e.kind === "tool_call" && e.status === "error"));
  const event = store.getSnapshot().events.find((e): e is ToolCallEvent => e.kind === "tool_call")!;
  expect(event.status).toBe("error");
  expect(event.error).toContain("kaboom");
});

test("records JSON-RPC level errors", async () => {
  const { store, post } = await setup();
  const res = await post({ jsonrpc: "2.0", id: 7, method: "resources/read", params: { uri: "file:///x" } });
  await res.text();

  await waitFor(() => store.getSnapshot().events.some((e) => e.kind === "request" && e.status === "error"));
  const event = store.getSnapshot().events.find((e) => e.kind === "request")!;
  expect(event.kind).toBe("request");
  if (event.kind === "request") expect(event.error).toContain("method not found");
});

test("logs client connect, initialize and disconnect lifecycle", async () => {
  const { store, base } = await setup();
  const post = (payload: unknown, userAgent: string) =>
    fetch(base, {
      method: "POST",
      headers: { "content-type": "application/json", "user-agent": userAgent },
      body: JSON.stringify(payload),
    });

  // A brand-new client key is announced as it connects, then its handshake.
  const init = await post(
    {
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "lifecycle", version: "2.0" } },
    },
    "lifecycle-client/2.0",
  );
  await init.text();

  await waitFor(() =>
    store.getSnapshot().events.some((e) => e.kind === "system" && e.message.includes("Client connecting")),
  );
  await waitFor(() =>
    store
      .getSnapshot()
      .events.some((e) => e.kind === "system" && e.message.includes("Client initialized") && e.message.includes("lifecycle 2.0")),
  );

  // A persistent (GET SSE) stream is announced when it opens and when it closes.
  const stream = await fetch(base, { method: "GET", headers: { "user-agent": "lifecycle-client/2.0" } });
  await stream.text();

  await waitFor(() => store.getSnapshot().events.some((e) => e.kind === "system" && e.message.includes("Stream opened")));
  await waitFor(() =>
    store.getSnapshot().events.some((e) => e.kind === "system" && e.message.includes("Connection closed")),
  );
});
