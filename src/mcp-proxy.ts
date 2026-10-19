/**
 * The observability proxy.
 *
 * It sits in front of `supergateway` (cloudflared -> proxy -> supergateway)
 * and forwards every HTTP request byte-for-byte, but it inspects JSON-RPC
 * bodies on the way through so it can:
 *
 *   - attribute each `tools/call` to the client that made it
 *   - correlate the response (ok / error / duration / result) back to the call
 *   - learn the MCP server name from the `initialize` result
 *
 * Responses are streamed (SSE and JSON) with `tee()`, so forwarding never
 * waits for a tool to finish while we parse it.
 */
import type { Server } from "bun";
import type { Store } from "./store";
import type { RequestEvent, ToolCallEvent } from "./types";

interface PendingFull {
  kind: "tool_call" | "request";
  eventId: string;
  startedAt: number;
  method: string;
}

interface ClientContext {
  key: string;
  userAgent?: string;
  sessionId?: string;
  address?: string;
}

const HOP_BY_HOP = new Set([
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
  "host",
  "content-length",
  "accept-encoding",
]);

export interface ProxyOptions {
  host: string;
  port: number;
  upstream: string;
  store: Store;
  onReady?: (actualPort: number) => void;
}

export class McpProxy {
  private server?: Server<any>;
  private activeRequests = 0;

  constructor(private readonly options: ProxyOptions) {}

  async start(): Promise<number> {
    const { host, port, upstream, store } = this.options;
    this.server = Bun.serve({
      hostname: host,
      port,
      // Streamable HTTP keeps SSE responses open indefinitely.
      idleTimeout: 0,
      fetch: (req, server) => this.handle(req, server, upstream, store),
    });
    const actualPort = this.server.port ?? port;
    store.addSystem("info", "proxy", `Observability proxy listening on http://${host}:${actualPort}`);
    store.setStatus("proxy", { state: "up", port: actualPort });
    this.options.onReady?.(actualPort);
    return actualPort;
  }

  async stop() {
    await this.server?.stop(true);
    this.server = undefined;
  }

  private async handle(req: Request, server: Server<any>, upstream: string, store: Store): Promise<Response> {
    const url = new URL(req.url);
    const target = upstream.replace(/\/$/, "") + url.pathname + url.search;

    const outHeaders = new Headers();
    for (const [key, value] of req.headers) {
      if (HOP_BY_HOP.has(key.toLowerCase())) continue;
      outHeaders.set(key, value);
    }
    // Ask upstream for identity encoding so bytes can be forwarded untouched.
    outHeaders.set("accept-encoding", "identity");

    const hasBody = req.method === "POST" || req.method === "PUT" || req.method === "PATCH";
    const bodyBuffer = hasBody ? await req.arrayBuffer() : undefined;

    const ctx: ClientContext = {
      key: this.clientKey(req, server),
      userAgent: req.headers.get("user-agent") ?? undefined,
      sessionId: req.headers.get("mcp-session-id") ?? undefined,
      address: server.requestIP(req)?.address ?? undefined,
    };
    const knownClient = store.getClient(ctx.key);
    store.touchClient(ctx.key, { userAgent: ctx.userAgent, address: ctx.address });
    if (!knownClient) {
      store.addSystem("info", "client", `Client connecting · ${describeClient(ctx)}`);
    }
    if (req.method === "DELETE" && ctx.sessionId) {
      store.addSystem("info", "client", `Session terminated by client · ${describeClient(ctx)}`);
    }

    const pending = new Map<string, PendingFull>();
    if (bodyBuffer && bodyBuffer.byteLength > 0) {
      try {
        this.inspectBody(new TextDecoder().decode(bodyBuffer), ctx, store, pending);
      } catch {
        // Malformed body: forward it and let the gateway decide.
      }
    }

    this.activeRequests += 1;
    store.setStatus("proxy", { connections: this.activeRequests });

    let upstreamRes: Response;
    try {
      upstreamRes = await fetch(target, {
        method: req.method,
        headers: outHeaders,
        body: bodyBuffer,
        redirect: "manual",
      });
    } catch (error) {
      this.release();
      const message = error instanceof Error ? error.message : String(error);
      for (const p of pending.values()) {
        store.updateEvent(p.eventId, {
          status: "error",
          endedAt: Date.now(),
          durationMs: Date.now() - p.startedAt,
          error: `proxy could not reach gateway: ${message}`,
        });
      }
      store.addSystem("error", "proxy", `Upstream request failed: ${message}`);
      return new Response(
        JSON.stringify({ jsonrpc: "2.0", error: { code: -32000, message: "Bad Gateway" }, id: null }),
        { status: 502, headers: { "content-type": "application/json" } },
      );
    }

    const headers = new Headers();
    for (const [key, value] of upstreamRes.headers) {
      const lower = key.toLowerCase();
      if (lower === "content-length" || lower === "content-encoding" || lower === "transfer-encoding") continue;
      headers.set(key, value);
    }

    const contentType = upstreamRes.headers.get("content-type") ?? "";

    // No body (204, or an SSE GET that produced none): return as-is.
    if (!upstreamRes.body) {
      this.release();
      return new Response(null, { status: upstreamRes.status, headers });
    }

    // A persistent MCP connection is the client's long-lived SSE stream (the
    // GET notification channel), not the short-lived SSE a POST may reply with.
    const isSse = contentType.includes("text/event-stream");
    const persistent = isSse && req.method === "GET";
    const [clientSide, parseSide] = upstreamRes.body.tee();
    this.parseStream(parseSide, contentType, pending, store).catch(() => {});
    if (persistent) {
      store.addSystem("info", "client", `Stream opened · ${describeClient(ctx)}`);
    }
    const wrapped = this.trackStream(clientSide, store, persistent ? ctx : undefined);
    return new Response(wrapped, { status: upstreamRes.status, headers });
  }

  private release() {
    this.activeRequests = Math.max(0, this.activeRequests - 1);
  }

  /** Wrap a stream so the "connections" counter reflects live streams. */
  private trackStream(stream: ReadableStream<Uint8Array>, store: Store, ctx?: ClientContext): ReadableStream<Uint8Array> {
    let closed = false;
    const done = () => {
      if (closed) return;
      closed = true;
      this.release();
      store.setStatus("proxy", { connections: this.activeRequests });
      if (ctx) store.addSystem("info", "client", `Connection closed · ${describeClient(ctx)}`);
    };
    const reader = stream.getReader();
    return new ReadableStream<Uint8Array>({
      async pull(controller) {
        try {
          const { done: finished, value } = await reader.read();
          if (finished) {
            controller.close();
            done();
            return;
          }
          controller.enqueue(value);
        } catch (error) {
          controller.error(error);
          done();
        }
      },
      cancel(reason) {
        void reader.cancel(reason);
        done();
      },
    });
  }

  // ---- JSON-RPC inspection -------------------------------------------

  private inspectBody(text: string, ctx: ClientContext, store: Store, pending: Map<string, PendingFull>) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      return;
    }
    const messages = Array.isArray(parsed) ? parsed : [parsed];
    for (const message of messages) {
      if (!message || typeof message !== "object") continue;
      const msg = message as Record<string, any>;
      if (typeof msg.method !== "string") continue;
      // Server->client notifications are noise here.
      if (msg.method.startsWith("notifications/")) continue;

      store.bumpClient(ctx.key, "requests");

      const idKey = msg.id === undefined || msg.id === null ? null : String(msg.id);
      const startedAt = Date.now();

      if (msg.method === "initialize") {
        const info = (msg.params?.clientInfo ?? {}) as Record<string, unknown>;
        const name = typeof info.name === "string" ? info.name : ctx.userAgent ?? ctx.key;
        const version = typeof info.version === "string" ? info.version : undefined;
        store.touchClient(ctx.key, { name, version });
        const protocol = typeof msg.params?.protocolVersion === "string" ? msg.params.protocolVersion : undefined;
        store.addSystem(
          "success",
          "client",
          `Client initialized · ${name}${version ? ` ${version}` : ""}` +
            `${protocol ? ` · protocol ${protocol}` : ""}${ctx.sessionId ? ` · session ${ctx.sessionId.slice(0, 8)}` : ""}`,
        );
      }

      if (msg.method === "tools/call") {
        const tool = typeof msg.params?.name === "string" ? msg.params.name : "(unnamed tool)";
        store.bumpClient(ctx.key, "toolCalls");
        const event = store.addToolCall({
          method: "tools/call",
          tool,
          args: (msg.params?.arguments ?? {}) as Record<string, unknown>,
          clientKey: ctx.key,
          requestId: (msg.id ?? null) as string | number | null,
          sessionId: ctx.sessionId,
          status: "pending",
          startedAt,
        });
        if (idKey) pending.set(idKey, { kind: "tool_call", eventId: event.id, startedAt, method: "tools/call" });
      } else {
        const event = store.addRequest({
          method: msg.method,
          clientKey: ctx.key,
          requestId: (msg.id ?? null) as string | number | null,
          sessionId: ctx.sessionId,
          status: idKey ? "pending" : "ok",
          startedAt,
          params: msg.params,
        });
        if (idKey) pending.set(idKey, { kind: "request", eventId: event.id, startedAt, method: msg.method });
      }
    }
  }

  private async parseStream(
    stream: ReadableStream<Uint8Array>,
    contentType: string,
    pending: Map<string, PendingFull>,
    store: Store,
  ) {
    const reader = stream.getReader();
    const decoder = new TextDecoder();
    const isSse = contentType.includes("text/event-stream");
    let buffer = "";
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        if (isSse) {
          let boundary: number;
          while ((boundary = buffer.indexOf("\n\n")) !== -1) {
            const block = buffer.slice(0, boundary);
            buffer = buffer.slice(boundary + 2);
            this.handleSseBlock(block, pending, store);
          }
        }
      }
      buffer += decoder.decode();
      if (isSse) {
        for (const block of buffer.split("\n\n")) {
          if (block.trim()) this.handleSseBlock(block, pending, store);
        }
      } else if (buffer.trim()) {
        this.handleJsonPayload(buffer, pending, store);
      }
    } catch {
      // Upstream stream errored mid-flight; nothing more to correlate.
    }
  }

  private handleSseBlock(block: string, pending: Map<string, PendingFull>, store: Store) {
    const dataLines: string[] = [];
    for (const line of block.split("\n")) {
      if (line.startsWith("data:")) dataLines.push(line.slice(5).replace(/^ /, ""));
    }
    if (dataLines.length === 0) return;
    this.handleJsonPayload(dataLines.join("\n"), pending, store);
  }

  private handleJsonPayload(payload: string, pending: Map<string, PendingFull>, store: Store) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(payload);
    } catch {
      return;
    }
    const messages = Array.isArray(parsed) ? parsed : [parsed];
    for (const message of messages) {
      if (!message || typeof message !== "object") continue;
      const msg = message as Record<string, any>;

      const idKey = msg.id === undefined || msg.id === null ? null : String(msg.id);
      if (msg.method !== undefined || idKey === null) continue;

      const entry = pending.get(idKey);
      if (!entry) continue;
      pending.delete(idKey);

      if (entry.method === "initialize" && msg.result?.serverInfo) {
        store.setMcpServer(msg.result.serverInfo.name, msg.result.serverInfo.version);
      }

      const endedAt = Date.now();
      const durationMs = endedAt - entry.startedAt;
      if (msg.error) {
        const errorText =
          typeof msg.error?.message === "string" ? msg.error.message : JSON.stringify(msg.error);
        store.updateEvent(entry.eventId, { status: "error", endedAt, durationMs, error: errorText });
      } else {
        const result = msg.result;
        // MCP tool errors arrive as a successful JSON-RPC result with isError.
        const isToolError = entry.kind === "tool_call" && result && result.isError === true;
        store.updateEvent(entry.eventId, {
          status: isToolError ? "error" : "ok",
          endedAt,
          durationMs,
          result,
          resultText: extractResultText(result),
          ...(isToolError ? { error: extractResultText(result) } : {}),
        });
      }
    }
  }

  /** Group requests into a client: session id, else user-agent + address. */
  private clientKey(req: Request, server: Server<any>): string {
    const sessionId = req.headers.get("mcp-session-id");
    if (sessionId) return `sid:${sessionId}`;
    const ua = req.headers.get("user-agent") ?? "unknown-agent";
    const ip = server.requestIP(req)?.address ?? "unknown-ip";
    return `ua:${ua}|${ip}`;
  }

  get port(): number | undefined {
    return this.server?.port;
  }
}

/** Readable one-line description of a connecting client, for system logs. */
function describeClient(ctx: ClientContext): string {
  if (ctx.sessionId) return `session ${ctx.sessionId.slice(0, 8)}${ctx.userAgent ? ` · ${ctx.userAgent}` : ""}`;
  const ua = ctx.userAgent ?? "unknown agent";
  return ctx.address ? `${ua} · ${ctx.address}` : ua;
}

/** Flatten a tool result into readable text for the detail view. */
export function extractResultText(result: unknown): string | undefined {
  if (result === undefined || result === null) return undefined;
  if (typeof result === "string") return result;
  const record = result as Record<string, any>;
  if (Array.isArray(record.content)) {
    return record.content
      .map((part: any) => {
        if (typeof part === "string") return part;
        if (part?.type === "text") return String(part.text ?? "");
        if (part?.type === "image") return `[image ${part.mimeType ?? ""}]`;
        if (part?.type === "resource") return `[resource ${part.resource?.uri ?? ""}]`;
        return JSON.stringify(part);
      })
      .join("\n");
  }
  try {
    return JSON.stringify(result, null, 2);
  } catch {
    return String(result);
  }
}
