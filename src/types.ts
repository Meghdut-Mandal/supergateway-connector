/**
 * Shared types for the Supergateway Connector TUI.
 *
 * The app is a thin observability layer that sits in front of `supergateway`:
 *
 *   cloudflared (public URL)  ->  observability proxy  ->  supergateway  ->  MCP server
 *
 * The proxy sees every JSON-RPC request a client sends, so it can attribute
 * each tool call to the client that made it, while still forwarding bytes
 * upstream untouched.
 */

export type LogLevel = "info" | "warn" | "error" | "success";

/** A connecting MCP client, as seen by the proxy. */
export interface ClientRef {
  /** Stable key used to group requests (session id, else UA + address). */
  key: string;
  /** Human name from `initialize.clientInfo.name`, else the User-Agent. */
  name: string;
  version?: string;
  userAgent?: string;
  address?: string;
  firstSeen: number;
  lastSeen: number;
  /** Total JSON-RPC requests attributed to this client. */
  requests: number;
  /** Total tool calls attributed to this client. */
  toolCalls: number;
}

export type EventStatus = "pending" | "ok" | "error";

interface EventBase {
  id: string;
  /** Monotonic sequence number, used for stable ordering. */
  seq: number;
  ts: number;
}

/** A `tools/call` request observed by the proxy. */
export interface ToolCallEvent extends EventBase {
  kind: "tool_call";
  method: "tools/call";
  tool: string;
  args: Record<string, unknown> | undefined;
  clientKey: string;
  requestId: string | number | null;
  sessionId?: string;
  protocolVersion?: string;
  status: EventStatus;
  startedAt: number;
  endedAt?: number;
  durationMs?: number;
  result?: unknown;
  /** Flattened text of the tool result, for the detail view. */
  resultText?: string;
  error?: string;
}

/** Any other JSON-RPC request (initialize, tools/list, resources/read, ...). */
export interface RequestEvent extends EventBase {
  kind: "request";
  method: string;
  clientKey: string;
  requestId: string | number | null;
  sessionId?: string;
  status: EventStatus;
  startedAt: number;
  endedAt?: number;
  durationMs?: number;
  params?: unknown;
  result?: unknown;
  error?: string;
}

/** Lifecycle / error line emitted by the app itself. */
export interface SystemEvent extends EventBase {
  kind: "system";
  level: LogLevel;
  source: "app" | "tunnel" | "gateway" | "proxy" | "client";
  message: string;
  detail?: string;
}

export type UiEvent = ToolCallEvent | RequestEvent | SystemEvent;

export type ConnState = "starting" | "up" | "down" | "stopped" | "error";

export interface ProcStatus {
  state: ConnState;
  pid?: number;
  /** Extra human detail (exit code, error message, url, ...). */
  detail?: string;
}

export interface McpStatus {
  state: ConnState;
  latencyMs?: number;
  lastCheck?: number;
  detail?: string;
}

export interface Statuses {
  tunnel: ProcStatus & { url?: string };
  gateway: ProcStatus & { port: number; restarts: number };
  proxy: ProcStatus & { port: number; connections: number };
  mcp: McpStatus & { serverName?: string; version?: string };
}

export interface Snapshot {
  version: number;
  events: UiEvent[];
  clients: ClientRef[];
  statuses: Statuses;
  /** Dropped event count when the ring buffer is trimmed. */
  dropped: number;
}
