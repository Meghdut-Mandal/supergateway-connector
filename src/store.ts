/**
 * A tiny observable store for events + live status. React reads it through
 * `useSyncExternalStore`, so every mutation produces one new immutable
 * snapshot.
 */
import type {
  ClientRef,
  Statuses,
  Snapshot,
  SystemEvent,
  UiEvent,
  LogLevel,
  EventStatus,
  ToolCallEvent,
  RequestEvent,
} from "./types";

type Listener = () => void;

const emptyStatuses = (): Statuses => ({
  tunnel: { state: "starting" },
  gateway: { state: "starting", port: 0, restarts: 0 },
  proxy: { state: "starting", port: 0, connections: 0 },
  mcp: { state: "starting" },
});

export class Store {
  private events: UiEvent[] = [];
  private clients = new Map<string, ClientRef>();
  private statuses: Statuses = emptyStatuses();
  private listeners = new Set<Listener>();
  private seq = 0;
  private dropped = 0;
  private snapshot: Snapshot;
  private dirty = false;
  private notifyScheduled = false;

  constructor(private readonly maxEvents = 5000) {
    this.snapshot = this.build();
  }

  subscribe = (listener: Listener): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  getSnapshot = (): Snapshot => {
    if (this.dirty) {
      this.snapshot = this.build();
      this.dirty = false;
    }
    return this.snapshot;
  };

  private build(): Snapshot {
    return {
      version: this.seq + this.dropped,
      events: this.events,
      clients: [...this.clients.values()].sort((a, b) => b.lastSeen - a.lastSeen),
      statuses: this.statuses,
      dropped: this.dropped,
    };
  }

  /** Batch notifications on a microtask so bursts produce one re-render. */
  private notify() {
    this.dirty = true;
    if (this.notifyScheduled) return;
    this.notifyScheduled = true;
    queueMicrotask(() => {
      this.notifyScheduled = false;
      for (const listener of this.listeners) listener();
    });
  }

  private trim() {
    const overflow = this.events.length - this.maxEvents;
    if (overflow > 0) {
      this.events = this.events.slice(overflow);
      this.dropped += overflow;
    }
  }

  // ---- events ---------------------------------------------------------

  addSystem(level: LogLevel, source: SystemEvent["source"], message: string, detail?: string): SystemEvent {
    const event: SystemEvent = {
      id: `s${++this.seq}`,
      seq: this.seq,
      ts: Date.now(),
      kind: "system",
      level,
      source,
      message,
      detail,
    };
    this.events.push(event);
    this.trim();
    this.notify();
    return event;
  }

  addToolCall(input: Omit<ToolCallEvent, "id" | "seq" | "ts" | "kind">): ToolCallEvent {
    const event: ToolCallEvent = {
      ...input,
      id: `t${++this.seq}`,
      seq: this.seq,
      ts: Date.now(),
      kind: "tool_call",
    };
    this.events.push(event);
    this.trim();
    this.notify();
    return event;
  }

  addRequest(input: Omit<RequestEvent, "id" | "seq" | "ts" | "kind">): RequestEvent {
    const event: RequestEvent = {
      ...input,
      id: `r${++this.seq}`,
      seq: this.seq,
      ts: Date.now(),
      kind: "request",
    };
    this.events.push(event);
    this.trim();
    this.notify();
    return event;
  }

  /** Patch an event by id, creating a new array so React sees the change. */
  updateEvent(id: string, patch: Partial<ToolCallEvent> | Partial<RequestEvent>) {
    const index = this.events.findIndex((event) => event.id === id);
    if (index === -1) return;
    const original = this.events[index]!;
    const next = { ...original, ...patch } as UiEvent;
    const copy = this.events.slice();
    copy[index] = next;
    this.events = copy;
    this.notify();
  }

  /** Drop all events (keeps clients and statuses). */
  clear() {
    this.dropped += this.events.length;
    this.events = [];
    this.notify();
  }

  // ---- clients --------------------------------------------------------

  touchClient(key: string, patch: Partial<ClientRef>): ClientRef {
    const now = Date.now();
    const existing = this.clients.get(key);
    const next: ClientRef = existing
      ? { ...existing, ...patch, lastSeen: now }
      : {
          key,
          name: key,
          firstSeen: now,
          lastSeen: now,
          requests: 0,
          toolCalls: 0,
          ...patch,
        };
    this.clients.set(key, next);
    this.notify();
    return next;
  }

  bumpClient(key: string, field: "requests" | "toolCalls") {
    const client = this.clients.get(key);
    if (!client) return;
    const next: ClientRef = { ...client, lastSeen: Date.now() };
    if (field === "requests") next.requests += 1;
    else next.toolCalls += 1;
    this.clients.set(key, next);
    this.notify();
  }

  getClient(key: string): ClientRef | undefined {
    return this.clients.get(key);
  }

  // ---- statuses -------------------------------------------------------

  setStatus<K extends keyof Statuses>(key: K, patch: Partial<Statuses[K]>) {
    this.statuses = {
      ...this.statuses,
      [key]: { ...this.statuses[key], ...patch },
    };
    this.notify();
  }

  setMcpServer(name: string, version?: string) {
    this.setStatus("mcp", { serverName: name, version });
  }

  /** Set one component's connection state. */
  setState(key: "tunnel" | "gateway" | "proxy" | "mcp", state: EventStatus | "starting" | "up" | "down" | "stopped" | "error") {
    this.setStatus(key, { state: state as any });
  }
}
