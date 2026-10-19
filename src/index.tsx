#!/usr/bin/env bun
/**
 * Supergateway Connector — an Ink TUI for the tunnel in `index.ts`.
 *
 *   cloudflared (public URL)  ->  observability proxy  ->  supergateway  ->  MCP server
 *
 * The header keeps the public MCP URL and every component's status on screen.
 * The list below streams tool calls (name + calling client); click a row to
 * expand its full JSON-RPC detail.
 */
import { render } from "ink";
import { loadConfig, describeConfig } from "./config";
import { McpProxy } from "./mcp-proxy";
import { GatewayProcess, HealthMonitor, TunnelProcess } from "./processes";
import { Store } from "./store";
import { App } from "./ui/App";

async function main() {
  const config = loadConfig();
  const store = new Store(config.ui.maxEvents);

  store.addSystem("info", "app", `Supergateway Connector starting in ${config.cwd}`);
  store.setStatus("gateway", { port: config.gateway.port });
  store.setStatus("proxy", { port: config.proxy.port });

  const gateway = new GatewayProcess(config, store);
  const proxy = new McpProxy({
    host: config.proxy.host,
    port: config.proxy.port,
    upstream: gateway.url,
    store,
  });
  const tunnel = new TunnelProcess(config, store);
  const health = new HealthMonitor(config, gateway, store);

  let shuttingDown = false;
  const shutdown = async () => {
    if (shuttingDown) return;
    shuttingDown = true;
    health.stop();
    await Promise.allSettled([tunnel.stop(), gateway.stop(), proxy.stop()]);
  };

  try {
    await proxy.start();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    store.addSystem("error", "proxy", `Could not start observability proxy on :${config.proxy.port}`, message);
    store.setStatus("proxy", { state: "error", detail: message });
  }

  gateway.start();
  tunnel.start();
  health.start();

  const instance = render(
    <App
      store={store}
      configName={describeConfig(config)}
      mcpPath={config.gateway.streamableHttpPath}
      initialFilter={config.ui.filter}
      onQuit={() => {}}
    />,
    { alternateScreen: true, exitOnCtrlC: false },
  );

  const onSignal = () => instance.unmount();
  process.on("SIGINT", onSignal);
  process.on("SIGTERM", onSignal);

  await instance.waitUntilExit();
  await shutdown();
  process.exit(0);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
