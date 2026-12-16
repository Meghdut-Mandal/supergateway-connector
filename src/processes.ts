/**
 * Process management for the two child processes and the health monitor.
 *
 *   - GatewayProcess  : `supergateway`, built from the cwd config
 *   - TunnelProcess    : `cloudflared`, whose public URL we scrape from stderr
 *   - HealthMonitor    : pings the MCP endpoint through the gateway
 */
import { spawn, type Subprocess } from "bun";
import type { AppConfig, TunnelConfig } from "./config";
import type { Store } from "./store";

const TRYCLOUDFLARE = /https:\/\/[a-z0-9-]+\.trycloudflare\.com/i;

const TUNNL_URL = /https:\/\/[a-z0-9-]+\.tunnl\.gg/i;
// eslint-disable-next-line no-control-regex
const ANSI = /\u001b\[[0-9;?]*[ -/]*[@-~]/g;

/** `ssh -tt -R 80:localhost:<port> [user@]proxy.tunnl.gg` */
export function buildTunnlArgs(t: TunnelConfig, fallbackPort: number): string[] {
  const port = t.targetPort ?? fallbackPort;
  const host = t.host ?? "proxy.tunnl.gg";
  return [
    "-tt",
    "-o", "StrictHostKeyChecking=accept-new",
    "-o", "ServerAliveInterval=30",
    "-o", "ExitOnForwardFailure=yes",
    "-R", `80:${t.targetHost ?? "localhost"}:${port}`,
    ...t.extraArgs,
    t.user ? `${t.user}@${host}` : host,
  ];
}

/** Pull the public tunnl.gg URL out of (ANSI-laden) ssh output. */
export function parseTunnlUrl(line: string): string | undefined {
  return line.replace(ANSI, "").match(TUNNL_URL)?.[0];
}

/** Resolve a bare command to a `bunx` invocation, like the original script. */
function launcher(command: string): string[] {
  return command.includes("/") ? [command] : ["bunx", "-y", command];
}

async function streamLines(stream: ReadableStream<Uint8Array> | null, onLine: (line: string) => void) {
  if (!stream) return;
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let index: number;
      while ((index = buffer.indexOf("\n")) !== -1) {
        const line = buffer.slice(0, index).replace(/\r$/, "");
        buffer = buffer.slice(index + 1);
        if (line.length) onLine(line);
      }
    }
    if (buffer.length) onLine(buffer.replace(/\r$/, ""));
  } catch {
    // Stream closed under us during shutdown.
  }
}

// ---------------------------------------------------------------------------
// Gateway
// ---------------------------------------------------------------------------

export class GatewayProcess {
  private proc?: Subprocess;
  private restarts = 0;
  private stopping = false;
  private startedAt = 0;
  private readonly maxRestarts = 3;

  constructor(
    private readonly config: AppConfig,
    private readonly store: Store,
  ) {}

  get url(): string {
    const { host, port } = this.config.gateway;
    return `http://${host}:${port}`;
  }

  buildArgs(): string[] {
    const g = this.config.gateway;
    const args: string[] = [];

    if (g.configFile) {
      args.push("--config", g.configFile);
    } else {
      if (g.inputTransport === "streamableHttp" && g.inputUrl) args.push("--streamableHttp", g.inputUrl);
      else if (g.inputTransport === "sse" && g.inputUrl) args.push("--sse", g.inputUrl);
      else if (g.inputTransport === "stdio" && g.stdio) args.push("--stdio", g.stdio);

      if (g.inputTransport === "streamableHttp" || g.inputTransport === "sse") {
        for (const [name, value] of Object.entries(g.headers)) {
          args.push("--header", `${name}: ${value}`);
        }
      }

      args.push("--outputTransport", g.outputTransport);
      if (g.outputTransport === "streamableHttp") {
        args.push("--streamableHttpPath", g.streamableHttpPath);
        if (g.stateful) args.push("--stateful");
      } else if (g.outputTransport === "sse") {
        args.push("--ssePath", g.ssePath, "--messagePath", g.messagePath);
      } else if (g.outputTransport === "ws") {
        args.push("--messagePath", g.messagePath);
      }
      args.push("--port", String(g.port), "--host", g.host);
    }

    if (g.apiKey) args.push("--apiKey", g.apiKey);
    if (g.logLevel) args.push("--logLevel", g.logLevel);
    if (g.logFormat) args.push("--logFormat", g.logFormat);
    if (g.healthEndpoint) args.push("--healthEndpoint", g.healthEndpoint, "--healthCheck", g.healthCheck ?? "server");
    args.push(...g.extraArgs);
    return args;
  }

  start() {
    this.stopping = false;
    this.store.setStatus("gateway", { state: "starting", port: this.config.gateway.port });
    const g = this.config.gateway;
    const args = this.buildArgs();
    this.startedAt = Date.now();
    this.store.addSystem("info", "gateway", `Starting gateway: ${g.command}`);

    this.proc = spawn([...launcher(g.command), ...args], {
      env: { ...process.env, ...g.env },
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
    });

    this.store.setStatus("gateway", { pid: this.proc.pid, state: "starting" });
    streamLines(this.proc.stdout as ReadableStream<Uint8Array>, (line) => this.onLine(line));
    streamLines(this.proc.stderr as ReadableStream<Uint8Array>, (line) => this.onLine(line));

    void this.proc.exited.then((code) => this.onExit(code));
  }

  private onLine(line: string) {
    const lower = line.toLowerCase();
    if (lower.includes("streamablehttp endpoint") || lower.includes("sse endpoint")) {
      const endpoint = line.replace(/^\[supergateway\]\s*/, "");
      this.store.setStatus("gateway", { state: "up", detail: endpoint });
      this.store.addSystem("success", "gateway", endpoint);
      return;
    }
    if (lower.includes("listening on port")) {
      this.store.setStatus("gateway", { state: "up" });
      return;
    }
    if (lower.includes("eaddr") || lower.includes("address already in use")) {
      this.store.addSystem("error", "gateway", `Port ${this.config.gateway.port} is already in use`, line);
      return;
    }
    // In stateless mode Supergateway starts and stops a child per request and
    // logs "Child exited" at error level; that is normal, not a failure.
    if (lower.includes("child exited") || lower.includes("child stderr") || lower.includes("child non-json")) {
      return;
    }
    // Only surface genuinely fatal lines; otherwise Supergateway's verbose
    // error-level chatter would flood the tool view.
    if (/shutting down|refused|fatal|unhandled|failed to (start|bind|listen)/.test(lower)) {
      this.store.addSystem("error", "gateway", line.replace(/^\[supergateway\]\s*/, ""));
    }
  }

  private onExit(code: number | null) {
    const uptime = Date.now() - this.startedAt;
    this.store.setStatus("gateway", { state: code === 0 || this.stopping ? "stopped" : "error", pid: undefined });
    if (this.stopping) {
      this.store.addSystem("info", "gateway", "Gateway stopped");
      return;
    }
    this.store.addSystem("error", "gateway", `Gateway exited (code ${code}) after ${(uptime / 1000).toFixed(1)}s`);
    // A gateway that dies immediately after start is usually a bad config.
    if (this.restarts < this.maxRestarts && uptime > 1000) {
      this.restarts += 1;
      this.store.setStatus("gateway", { restarts: this.restarts });
      this.store.addSystem("warn", "gateway", `Restarting gateway (attempt ${this.restarts}/${this.maxRestarts})`);
      setTimeout(() => !this.stopping && this.start(), 2000);
    }
  }

  async stop() {
    this.stopping = true;
    this.proc?.kill();
    await this.proc?.exited.catch(() => {});
    this.proc = undefined;
  }

  get alive(): boolean {
    return !!this.proc && !this.proc.killed;
  }
}

// ---------------------------------------------------------------------------
// Tunnel
// ---------------------------------------------------------------------------

export class TunnelProcess {
  private proc?: Subprocess;
  private stopping = false;
  private restarting = false;
  private staticUrl?: string;

  constructor(
    private readonly config: AppConfig,
    private readonly store: Store,
  ) {
    this.staticUrl = config.tunnel.url;
  }

  start() {
    this.stopping = false;
    const t = this.config.tunnel;

    if (t.provider === "tunnl") {
      const args = buildTunnlArgs(t, this.config.proxy.port);
      this.store.setStatus("tunnel", { state: "starting", url: this.staticUrl });
      this.store.addSystem("info", "tunnel", `Opening tunnl.gg tunnel: ${t.command} ${args.join(" ")}`);
      this.proc = spawn([t.command, ...args], {
        stdin: "pipe",
        stdout: "pipe",
        stderr: "pipe",
      });
    } else if (t.token) {
      this.store.setStatus("tunnel", { state: "starting" });
      this.store.addSystem("info", "tunnel", "Starting Cloudflare named tunnel (token)");
      if (!this.staticUrl) {
        this.store.addSystem(
          "warn",
          "tunnel",
          'Named tunnel has no known hostname; set "tunnel.url" to your public hostname to display it',
        );
      }
      // Token goes via env so it does not show up in the process list.
      this.proc = spawn([...launcher(t.command), "tunnel", "--no-autoupdate", "run", ...t.extraArgs], {
        env: { ...process.env, TUNNEL_TOKEN: t.token },
        stdin: "ignore",
        stdout: "pipe",
        stderr: "pipe",
      });
    } else {
      if (this.staticUrl) {
        this.store.setStatus("tunnel", { state: "up", url: this.staticUrl });
        this.store.addSystem("success", "tunnel", `Using fixed public URL: ${this.staticUrl}`);
        return;
      }

      const target = `http://${t.targetHost ?? "localhost"}:${t.targetPort ?? this.config.proxy.port}`;
      this.store.setStatus("tunnel", { state: "starting" });
      this.store.addSystem("info", "tunnel", `Opening Cloudflare quick tunnel to ${target}`);

      this.proc = spawn([...launcher(t.command), "tunnel", "--url", target, "--no-autoupdate", ...t.extraArgs], {
        stdin: "ignore",
        stdout: "pipe",
        stderr: "pipe",
      });
    }

    this.store.setStatus("tunnel", { pid: this.proc.pid, state: "starting", detail: undefined });
    const handle = (line: string) => this.onLine(line);
    const output = Promise.all([
      streamLines(this.proc.stdout as ReadableStream<Uint8Array>, handle),
      streamLines(this.proc.stderr as ReadableStream<Uint8Array>, handle),
    ]);
    void this.proc.exited.then(async (code) => {
      await output;
      this.onExit(code);
    });
  }

  private onLine(line: string) {
    if (this.config.tunnel.provider === "tunnl") {
      const url = parseTunnlUrl(line);
      if (url) {
        const snap = this.store.getSnapshot().statuses.tunnel;
        if (this.staticUrl && url.toLowerCase() !== this.staticUrl.replace(/\/+$/, "").toLowerCase()) {
          this.store.addSystem("warn", "tunnel", `tunnl.gg assigned ${url}, expected ${this.staticUrl} (is the SSH key registered?)`);
        }
        const shown = this.staticUrl ?? url;
        if (snap.state !== "up" || snap.url !== shown) {
          this.store.setStatus("tunnel", { state: "up", url: shown, detail: undefined });
          this.store.addSystem("success", "tunnel", `Public URL ready: ${shown}`);
        }
        return;
      }
      if (/permission denied|refused|could not resolve|failed|error|limit/i.test(line)) {
        const clean = line.replace(ANSI, "").trim();
        this.store.setStatus("tunnel", { detail: clean });
        this.store.addSystem("warn", "tunnel", clean);
      }
      return;
    }
    if (this.config.tunnel.token) {
      if (/registered tunnel connection/i.test(line)) {
        if (this.store.getSnapshot().statuses.tunnel.state !== "up") {
          this.store.setStatus("tunnel", { state: "up", url: this.staticUrl, detail: undefined });
          this.store.addSystem("success", "tunnel", `Named tunnel connected${this.staticUrl ? `: ${this.staticUrl}` : ""}`);
        }
        return;
      }
    } else {
      const match = line.match(TRYCLOUDFLARE);
      if (match) {
        const url = match[0];
        if (this.store.getSnapshot().statuses.tunnel.url !== url) {
          this.store.setStatus("tunnel", { state: "up", url, detail: undefined });
          this.store.addSystem("success", "tunnel", `Public URL ready: ${url}`);
        }
        return;
      }
    }
    if (/\bERR\b|error|failed|unable|cannot/i.test(line)) {
      this.store.setStatus("tunnel", { detail: line.trim() });
      this.store.addSystem("warn", "tunnel", line.trim());
    }
  }

  private onExit(code: number | null) {
    const { detail } = this.store.getSnapshot().statuses.tunnel;
    this.store.setStatus("tunnel", {
      state: this.stopping ? "stopped" : "error",
      pid: undefined,
      url: undefined,
    });
    if (this.stopping) return;
    this.store.addSystem("error", "tunnel", `Tunnel exited (code ${code})`, detail);
    if (!this.restarting) {
      this.restarting = true;
      setTimeout(() => {
        this.restarting = false;
        if (!this.stopping) this.start();
      }, 3000);
    }
  }

  async stop() {
    this.stopping = true;
    this.proc?.kill();
    await this.proc?.exited.catch(() => {});
    this.proc = undefined;
  }
}

// ---------------------------------------------------------------------------
// Health
// ---------------------------------------------------------------------------

export class HealthMonitor {
  private timer?: ReturnType<typeof setInterval>;

  constructor(
    private readonly config: AppConfig,
    private readonly gateway: GatewayProcess,
    private readonly store: Store,
  ) {}

  start() {
    void this.check();
    this.timer = setInterval(() => void this.check(), 4000);
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
  }

  private async check() {
    if (!this.gateway.alive) {
      this.store.setStatus("mcp", { state: this.gateway.alive ? "up" : "down", detail: "gateway not running" });
      return;
    }
    const started = Date.now();
    try {
      const url = `${this.gateway.url}${this.config.gateway.streamableHttpPath}`;
      const res = await fetch(url, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          "mcp-protocol-version": "2025-06-18",
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: "health", method: "ping" }),
        signal: AbortSignal.timeout(3500),
      });
      const latency = Date.now() - started;
      if (!res.ok) {
        this.store.setStatus("mcp", { state: "down", latencyMs: latency, detail: `HTTP ${res.status}` });
        await res.body?.cancel();
        return;
      }
      // Drain so the stream is released.
      await res.text().catch(() => "");
      this.store.setStatus("mcp", { state: "up", latencyMs: latency, lastCheck: Date.now(), detail: undefined });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.store.setStatus("mcp", { state: "down", detail: message });
    }
  }
}
