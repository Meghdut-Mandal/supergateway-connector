import { expect, test } from "bun:test";
import { buildTunnlArgs, parseTunnlUrl } from "../src/processes";
import type { TunnelConfig } from "../src/config";

const base: TunnelConfig = {
  provider: "tunnl",
  command: "ssh",
  host: "proxy.tunnl.gg",
  targetHost: "localhost",
  targetPort: 8001,
  extraArgs: [],
};

test("buildTunnlArgs forwards remote port 80 to the proxy port", () => {
  const args = buildTunnlArgs(base, 9999);
  expect(args).toContain("-tt");
  expect(args[args.indexOf("-R") + 1]).toBe("80:localhost:8001");
  expect(args.at(-1)).toBe("proxy.tunnl.gg");
});

test("buildTunnlArgs supports the stable user", () => {
  expect(buildTunnlArgs({ ...base, user: "stable" }, 1).at(-1)).toBe("stable@proxy.tunnl.gg");
});

test("parseTunnlUrl extracts the URL through ANSI codes", () => {
  expect(parseTunnlUrl("\u001b[1mhttps://happy-tiger-a1b2c3d4.tunnl.gg\u001b[0m")).toBe(
    "https://happy-tiger-a1b2c3d4.tunnl.gg",
  );
  expect(parseTunnlUrl("nothing here")).toBeUndefined();
});
