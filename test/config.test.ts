import { expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describeConfig, loadConfig } from "../src/config";
import { GatewayProcess } from "../src/processes";
import { Store } from "../src/store";

function tempDir(files: Record<string, unknown>): string {
  const dir = mkdtempSync(join(tmpdir(), "sgc-"));
  for (const [name, content] of Object.entries(files)) {
    writeFileSync(join(dir, name), typeof content === "string" ? content : JSON.stringify(content));
  }
  return dir;
}

test("falls back to defaults when no config file exists", () => {
  const dir = tempDir({});
  const config = loadConfig([], dir);
  expect(config.configPath).toBeUndefined();
  expect(config.gateway.port).toBe(8000);
  expect(config.proxy.port).toBe(8001);
  expect(config.gateway.inputUrl).toBe("http://127.0.0.1:64542/stream");
  expect(config.gateway.streamableHttpPath).toBe("/mcp");
});

test("reads supergateway.config.json from the cwd", () => {
  const dir = tempDir({
    "supergateway.config.json": {
      gateway: { port: 9000, inputUrl: "http://127.0.0.1:1/stream" },
      proxy: { port: 9001 },
      ui: { filter: "all" },
    },
  });
  const config = loadConfig([], dir);
  expect(config.gateway.port).toBe(9000);
  expect(config.proxy.port).toBe(9001);
  expect(config.ui.filter).toBe("all");
  expect(describeConfig(config)).toBe("supergateway.config.json");
});

test("expands ${VAR} in config values", () => {
  process.env.SGC_TEST_PATH = "/custom/project";
  const dir = tempDir({
    "config.json": `{ "gateway": { "env": { "PROJECT": "\${SGC_TEST_PATH}" } } }`,
  });
  const config = loadConfig([], dir);
  expect(config.gateway.env.PROJECT).toBe("/custom/project");
  delete process.env.SGC_TEST_PATH;
});

test("treats a native mcpServers file as a supergateway passthrough", () => {
  const dir = tempDir({
    "config.json": { mcpServers: { git: { command: "uvx", args: ["mcp-server-git"] } } },
  });
  const config = loadConfig([], dir);
  expect(config.passthrough).toBe(true);
  expect(config.gateway.configFile).toBe(join(dir, "config.json"));
  expect(describeConfig(config)).toContain("supergateway --config");
});

test("builds the expected supergateway arguments", () => {
  const dir = tempDir({
    "config.json": {
      gateway: {
        inputUrl: "http://127.0.0.1:64542/stream",
        headers: { Authorization: "Bearer test-token", "X-Test": "upstream" },
        port: 8000,
        streamableHttpPath: "/mcp",
        stateful: true,
        apiKey: "secret",
      },
    },
  });
  const config = loadConfig([], dir);
  const args = new GatewayProcess(config, new Store()).buildArgs();
  expect(args).toContain("--streamableHttp");
  expect(args).toContain("http://127.0.0.1:64542/stream");
  const headers = args.flatMap((arg, index) => arg === "--header" ? [args[index + 1]] : []);
  expect(headers).toEqual(["Authorization: Bearer test-token", "X-Test: upstream"]);
  expect(args).toContain("--outputTransport");
  expect(args).toContain("--stateful");
  expect(args).toContain("--apiKey");
  expect(args).toContain("secret");
  expect(args).toEqual(expect.arrayContaining(["--port", "8000", "--host", "127.0.0.1"]));
});

test("tunnel defaults to ssh and proxy.tunnl.gg", () => {
  const dir = tempDir({ "supergateway.config.json": { tunnel: {} } });
  const { tunnel } = loadConfig([], dir);
    expect(tunnel.command).toBe("ssh");
  expect(tunnel.host).toBe("proxy.tunnl.gg");
});

test("tunnl with a pinned url defaults to the stable user", () => {
  const dir = tempDir({
    "supergateway.config.json": { tunnel: { url: "https://brave-fox-7c41e09b.tunnl.gg" } },
  });
  const { tunnel } = loadConfig([], dir);
  expect(tunnel.user).toBe("stable");
  expect(tunnel.url).toBe("https://brave-fox-7c41e09b.tunnl.gg");
});
