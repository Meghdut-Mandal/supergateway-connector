/**
 * Configuration loading.
 *
 * The configuration is pulled from the current working directory, in the
 * same spirit as the original `index.ts` but data-driven. We look for, in
 * order:
 *
 *   1. an explicit `--config <path>` CLI argument
 *   2. `$SUPERGATEWAY_CONNECTOR_CONFIG`
 *   3. `supergateway.config.json`
 *   4. `config.json`
 *
 * A file may be either
 *   a) the app's own config (the shape below), or
 *   b) a native Supergateway / Claude-Desktop config, i.e. one whose top
 *      level has `mcpServers`. In that case the whole file is handed to
 *      `supergateway --config <file>` verbatim, which is what the README of
 *      `supergateway` documents.
 */
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

export interface GatewayConfig {
  /** Module to launch (defaults to the locally resolved `supergateway`). */
  command: string;
  /** Input transport: `streamableHttp` | `sse` | `stdio`. */
  inputTransport: "streamableHttp" | "sse" | "stdio";
  /** Upstream MCP URL for `streamableHttp` / `sse` inputs. */
  inputUrl?: string;
  /** Headers sent to the upstream MCP server for HTTP inputs. */
  headers: Record<string, string>;
  /** Shell command line for `stdio` inputs. */
  stdio?: string;
  /** Port the gateway listens on. */
  port: number;
  host: string;
  outputTransport: "streamableHttp" | "sse" | "ws" | "stdio";
  streamableHttpPath: string;
  ssePath: string;
  messagePath: string;
  stateful: boolean;
  logLevel: "debug" | "info" | "none";
  logFormat: "text" | "json";
  /** Optional API key clients must present. */
  apiKey?: string;
  /** Register a health endpoint; used to display gateway/MCP health. */
  healthEndpoint?: string;
  /** What the health endpoint checks. */
  healthCheck?: "gateway" | "server";
  env: Record<string, string>;
  /** Escape hatch: extra raw CLI arguments appended last. */
  extraArgs: string[];
  /** When set the gateway is started with `--config <file>`. */
  configFile?: string;
}

export interface ProxyConfig {
  host: string;
  port: number;
}

export interface TunnelConfig {
  /** Tunnel provider: Cloudflare (`cloudflared`) or SSH-based `tunnl.gg`. */
  provider: "cloudflared" | "tunnl";
  /** Executable to launch (`cloudflared`, or `ssh` for tunnl.gg). */
  command: string;
  /** tunnl.gg only: SSH user (e.g. `stable` for a key-bound stable URL). */
  user?: string;
  /** tunnl.gg only: SSH server host. Defaults to `proxy.tunnl.gg`. */
  host?: string;
  /** Port to expose; defaults to the proxy port. */
  targetPort?: number;
  /** Host to expose; defaults to `localhost`. */
  targetHost?: string;
  /** Fixed public URL (the public hostname configured for your named tunnel). */
  url?: string;
  /**
   * Cloudflare named-tunnel token. When set, `cloudflared tunnel run` is used
   * (ingress is configured in the Cloudflare dashboard); otherwise a temporary
   * quick tunnel is opened. Falls back to $CLOUDFLARE_TUNNEL_TOKEN / $TUNNEL_TOKEN.
   */
  token?: string;
  extraArgs: string[];
}

export interface UiConfig {
  /** Render refresh interval in ms. */
  refreshMs: number;
  /** Ring-buffer size for events. */
  maxEvents: number;
  /** Initial event filter. */
  filter: "tools" | "all" | "system";
}

export interface AppConfig {
  cwd: string;
  configPath?: string;
  /** True when `configPath` is passed straight to `supergateway --config`. */
  passthrough: boolean;
  gateway: GatewayConfig;
  proxy: ProxyConfig;
  tunnel: TunnelConfig;
  ui: UiConfig;
}

function parseIntOr(value: unknown, fallback: number): number {
  const n = typeof value === "number" ? value : Number.parseInt(String(value ?? ""), 10);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

function asRecord(value: unknown): Record<string, any> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, any>)
    : {};
}

function parseArgs(argv: string[]): { configPath?: string } {
  const out: { configPath?: string } = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === "--config" || arg === "-c") {
      out.configPath = argv[++i];
    } else if (arg.startsWith("--config=")) {
      out.configPath = arg.slice("--config=".length);
    }
  }
  return out;
}

function findConfigFile(cwd: string, explicit?: string): string | undefined {
  if (explicit) return resolve(cwd, explicit);
  const env = process.env.SUPERGATEWAY_CONNECTOR_CONFIG;
  if (env) return resolve(cwd, env);
  for (const name of ["supergateway.config.json", "supergateway.config.jsonc", "config.json"]) {
    const candidate = resolve(cwd, name);
    if (existsSync(candidate)) return candidate;
  }
  return undefined;
}

/** Strip `//` comments and trailing commas from JSONC-ish config files. */
function parseJsonc(text: string): any {
  const withoutComments = text
    .replace(/^\s*\/\/.*$/gm, "")
    .replace(/\/\*[\s\S]*?\*\//g, "");
  const withoutTrailingCommas = withoutComments.replace(/,(\s*[}\]])/g, "$1");
  return JSON.parse(withoutTrailingCommas);
}

function readConfigFile(path: string): any {
  const raw = expandEnv(readFileSync(path, "utf8"));
  try {
    return JSON.parse(raw);
  } catch {
    return parseJsonc(raw);
  }
}

/** Expand `${VAR}` and `${VAR:-default}` from the environment, like Supergateway. */
function expandEnv(text: string): string {
  return text.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)(?::-([^}]*))?\}/g, (_match, name: string, fallback?: string) => {
    const value = process.env[name];
    if (value !== undefined) return value;
    return fallback !== undefined ? fallback : "";
  });
}

export function loadConfig(argv = process.argv.slice(2), cwd = process.cwd()): AppConfig {
  const { configPath } = parseArgs(argv);
  const found = findConfigFile(cwd, configPath);

  let raw: Record<string, any> = {};
  if (found) {
    if (!existsSync(found)) {
      throw new Error(`Config file not found: ${found}`);
    }
    raw = readConfigFile(found);
  }

  const isPassthrough =
    !!found &&
    asRecord(raw.mcpServers) &&
    Object.keys(asRecord(raw.mcpServers)).length > 0 &&
    !raw.gateway;

  const gatewayRaw = asRecord(raw.gateway);
  const proxyRaw = asRecord(raw.proxy);
  const tunnelRaw = asRecord(raw.tunnel);
  const uiRaw = asRecord(raw.ui);

  const gatewayPort = parseIntOr(
    gatewayRaw.port ?? raw.port,
    isPassthrough ? parseIntOr(raw.port, 8000) : 8000,
  );
  const proxyPort = parseIntOr(proxyRaw.port ?? raw.proxyPort, 0) || gatewayPort + 1;

  const gateway: GatewayConfig = {
    command: String(gatewayRaw.command ?? "supergateway"),
    inputTransport: (gatewayRaw.inputTransport ?? "streamableHttp") as GatewayConfig["inputTransport"],
    inputUrl: gatewayRaw.inputUrl ?? "http://127.0.0.1:64542/stream",
    headers: Object.fromEntries(
      Object.entries(asRecord(gatewayRaw.headers)).map(([name, value]) => [name, String(value)]),
    ),
    stdio: gatewayRaw.stdio,
    port: gatewayPort,
    host: String(gatewayRaw.host ?? "127.0.0.1"),
    outputTransport: (gatewayRaw.outputTransport ?? "streamableHttp") as GatewayConfig["outputTransport"],
    streamableHttpPath: String(gatewayRaw.streamableHttpPath ?? "/mcp"),
    ssePath: String(gatewayRaw.ssePath ?? "/sse"),
    messagePath: String(gatewayRaw.messagePath ?? "/message"),
    stateful: Boolean(gatewayRaw.stateful ?? false),
    logLevel: (gatewayRaw.logLevel ?? "info") as GatewayConfig["logLevel"],
    logFormat: (gatewayRaw.logFormat ?? "json") as GatewayConfig["logFormat"],
    apiKey: gatewayRaw.apiKey ?? undefined,
    healthEndpoint:
      gatewayRaw.healthEndpoint === false ? undefined : String(gatewayRaw.healthEndpoint ?? "/healthz"),
    healthCheck: (gatewayRaw.healthCheck ?? "server") as GatewayConfig["healthCheck"],
    env: Object.fromEntries(
      Object.entries(asRecord(gatewayRaw.env ?? raw.env)).map(([k, v]) => [k, String(v)]),
    ),
    extraArgs: Array.isArray(gatewayRaw.extraArgs) ? gatewayRaw.extraArgs.map(String) : [],
    configFile: isPassthrough ? found : gatewayRaw.configFile,
  };

  const proxy: ProxyConfig = {
    host: String(proxyRaw.host ?? "127.0.0.1"),
    port: proxyPort,
  };

  const provider = tunnelRaw.provider === "tunnl" ? "tunnl" : "cloudflared";
  const tunnel: TunnelConfig = {
    provider,
    command: String(tunnelRaw.command ?? (provider === "tunnl" ? "ssh" : "cloudflared")),
    // A pinned public URL implies a key-bound stable tunnel.
    user: tunnelRaw.user ? String(tunnelRaw.user) : provider === "tunnl" && tunnelRaw.url ? "stable" : undefined,
    host: tunnelRaw.host ? String(tunnelRaw.host) : "proxy.tunnl.gg",
    targetHost: tunnelRaw.targetHost ? String(tunnelRaw.targetHost) : "localhost",
    targetPort: parseIntOr(tunnelRaw.targetPort, 0) || proxy.port,
    url: tunnelRaw.url ? String(tunnelRaw.url) : undefined,
    token:
      String(
        tunnelRaw.token ?? process.env.CLOUDFLARE_TUNNEL_TOKEN ?? process.env.TUNNEL_TOKEN ?? "",
      ).trim() || undefined,
    extraArgs: Array.isArray(tunnelRaw.extraArgs) ? tunnelRaw.extraArgs.map(String) : [],
  };

  const ui: UiConfig = {
    refreshMs: parseIntOr(uiRaw.refreshMs, 120),
    maxEvents: parseIntOr(uiRaw.maxEvents, 5000),
    filter: (uiRaw.filter ?? "tools") as UiConfig["filter"],
  };

  return {
    cwd,
    configPath: found,
    passthrough: isPassthrough,
    gateway,
    proxy,
    tunnel,
    ui,
  };
}

/** Human-readable summary of where the config came from. */
export function describeConfig(config: AppConfig): string {
  if (!config.configPath) return "defaults (no config file found in cwd)";
  const name = config.configPath.split("/").pop();
  return config.passthrough ? `${name} (supergateway --config)` : name!;
}
