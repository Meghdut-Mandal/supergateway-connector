# Supergateway Connector — Tunnel TUI

An [Ink](https://github.com/vadimdemedes/ink) terminal UI that wraps the
[`index.ts`](./index.ts) tunnel script with live observability.

It keeps the public MCP URL pinned at the top, streams every tool call at the
bottom, and shows the status of the MCP server (and every component in the
chain). Click a tool call to expand its full JSON-RPC detail; click the URL to
copy it to your clipboard.

```
cloudflared (public https URL)  →  observability proxy  →  supergateway  →  MCP server
        quick tunnel                 (this TUI, in-process)     (from cwd config)   (your server)
```

The proxy is the trick that makes client attribution exact: it sees the raw
HTTP request a client sent (its `initialize` `clientInfo`, its user-agent, its
session id) and can pair each `tools/call` with the response it produced,
without modifying a single byte on the way through.

## Quick start

```bash
bun install
bun start          # the TUI (reads ./supergateway.config.json or ./config.json)
bun run simple     # the original, non-interactive index.ts
```

Then, from a client:

```
https://<your-tunnel>.trycloudflare.com/mcp
```

The URL is printed in the header as soon as `cloudflared` announces it.

## Keys and mouse

| Input | Action |
| --- | --- |
| Click a row | Expand / collapse that call |
| Click the URL | Copy the public MCP URL to the clipboard |
| Mouse wheel | Scroll the list |
| `↑` / `↓` | Move the selection |
| `⏎` / `space` | Expand / collapse the selected call |
| `PgUp` / `PgDn` | Scroll a page |
| `g` / `G` | Jump to top / bottom |
| `y` | Copy the public MCP URL |
| `f` | Cycle filter: `tools` → `all` → `system` |
| `e` | Expand the selected call |
| `Esc` | Collapse everything |
| `c` | Clear the list |
| `q` / `Ctrl-C` | Quit (stops the tunnel, gateway and proxy) |

The list auto-follows new calls; scrolling up pauses it and the footer shows
how many new events are waiting below.

## Configuration

The config is read from the current working directory, in this order:

1. `--config <path>`
2. `$SUPERGATEWAY_CONNECTOR_CONFIG`
3. `supergateway.config.json`
4. `config.json`

A file may be the app config (below), **or** a native Supergateway /
Claude-Desktop file (one with a top-level `mcpServers`). In the latter case the
file is handed straight to `supergateway --config <file>`.

`${VAR}` and `${VAR:-default}` are expanded from the environment.

```jsonc
{
  "gateway": {
    "inputTransport": "streamableHttp",        // streamableHttp | sse | stdio
    "inputUrl": "http://127.0.0.1:64542/stream",
    "headers": {},                            // upstream headers for HTTP inputs
    "outputTransport": "streamableHttp",       // streamableHttp | sse | ws
    "streamableHttpPath": "/mcp",
    "port": 8000,
    "host": "127.0.0.1",
    "stateful": false,
    "logLevel": "info",
    "logFormat": "json",
    "apiKey": "",
    "healthEndpoint": "/healthz",
    "healthCheck": "server",
    "env": { "IJ_MCP_SERVER_PROJECT_PATH": "/path/to/project" },
    "extraArgs": []
  },
  "proxy": { "host": "127.0.0.1", "port": 8001 },   // tunnel points here
  "tunnel": { "provider": "cloudflared", "url": null, "token": "${CLOUDFLARE_TUNNEL_TOKEN}" },
  "ui": { "filter": "tools", "maxEvents": 5000 }
}
```

### Named tunnel (optional)

If a Cloudflare tunnel token is available, the connector runs your named tunnel
(`cloudflared tunnel run`). Without one it falls back to a temporary
`trycloudflare.com` quick tunnel. The token is read from `tunnel.token`, then
`$CLOUDFLARE_TUNNEL_TOKEN`, then `$TUNNEL_TOKEN`.

A named tunnel doesn't print its hostname, so set `tunnel.url` to your public
hostname (e.g. `https://mcp.example.com`) to have it shown. In the Cloudflare
dashboard, point that hostname's service at `http://localhost:<proxy port>`
(8001 by default).

#### Setting the token globally in fish

Use the token from the dashboard's install command (the long `eyJ...` string
after `cloudflared service install`). Export it as a universal variable so every
fish session, and any executable launched from it, inherits it:

```fish
set -Ux CLOUDFLARE_TUNNEL_TOKEN eyJhIjoi...your-token...
```

`-U` persists it across sessions and reboots (stored in
`~/.config/fish/fish_variables`); `-x` exports it to child processes. Open a new
shell, or run the command in the current one, then verify:

```fish
env | grep CLOUDFLARE_TUNNEL_TOKEN
```

To remove it: `set -e CLOUDFLARE_TUNNEL_TOKEN`.

Alternatively, add `set -gx CLOUDFLARE_TUNNEL_TOKEN ...` to
`~/.config/fish/config.fish`. Note that GUI-launched apps on macOS don't read
fish config, so start the connector from a fish terminal.

See [`config.example.json`](./config.example.json) for every field.

## How it works

- **`src/config.ts`** loads and normalises the cwd config.
- **`src/processes.ts`** spawns `supergateway` (args derived from the config)
  and `cloudflared`, scraping the `*.trycloudflare.com` URL from its output,
  with restart-on-crash and a periodic MCP health ping.
- **`src/mcp-proxy.ts`** is the in-process Bun server the tunnel targets. It
  forwards requests byte-for-byte and `tee()`s responses so it can correlate
  `tools/call` → result (status, duration, output) while streaming.
- **`src/store.ts`** is a tiny observable store read via `useSyncExternalStore`.
- **`src/clipboard.ts`** copies the URL with the platform tool (`pbcopy`,
  `clip`, `wl-copy`, `xclip` or `xsel`) — no native dependency.
- **`src/ui/`** renders the header, the scrollable list and the expandable
  detail. Rows are built once per render as single, width-clipped lines plus a
  parallel `layout` map — the same map is reused for mouse hit-testing, so a
  click always lands on the right call. `src/ui/layout.ts` holds the fixed
  screen geometry that the renderer and the hit-tester share (including the
  URL column used for click-to-copy).

### Client attribution

A call is attributed by, in order of preference, the `mcp-session-id` header,
then the user-agent + remote address. The human-readable name comes from the
`initialize` request's `clientInfo.name` (e.g. `claude-ai`) and upgrades the
raw user-agent label as soon as the handshake is seen.

### Connection lifecycle logs

The proxy also emits `[client]` system events for connection status changes,
so the log view shows who is connecting and going away — not just tool calls:

| Event | When |
| --- | --- |
| `Client connecting · …` | A previously unseen client key sends its first request |
| `Client initialized · <name> <version> · protocol … · session …` | The `initialize` handshake is seen |
| `Stream opened · …` | A client opens a persistent SSE stream (the `GET` channel) |
| `Connection closed · …` | That stream ends or is cancelled |
| `Session terminated by client · …` | The client sends `DELETE` with its `mcp-session-id` |

These are `info`/`success` level, so they show under the `all` and `system`
filters (press `f` to cycle); hard failures still show in the `tools` view.

### Notes

- Supergateway's stateless mode logs `Child exited` at error level for every
  request; the UI treats that as normal and hides it.
- The `tools` filter shows tool calls plus hard failures; press `f` for all
  JSON-RPC traffic or `system` for lifecycle logs.

## Building a native executable

`bun run build` compiles the TUI into a single standalone binary with Bun's
runtime embedded — the target needs no Bun, no Node and no `bun install`:

```bash
bun run build            # this platform -> dist/supergateway-connector
bun run build:all        # cross-compile every supported platform
./dist/supergateway-connector
```

`build:all` (or `bun run scripts/build.ts <target> ...`) drops one file per
target into `dist/`:

| Target | File |
| --- | --- |
| `bun-darwin-arm64` | `supergateway-connector-darwin-arm64` |
| `bun-darwin-x64` | `supergateway-connector-darwin-x64` |
| `bun-linux-x64` | `supergateway-connector-linux-x64` |
| `bun-linux-arm64` | `supergateway-connector-linux-arm64` |
| `bun-windows-x64` | `supergateway-connector-windows-x64.exe` |

Two things to know:

- The binary still shells out to **`supergateway`** and **`cloudflared`**, so
  both must be on `PATH` at run time. Only the TUI itself is self-contained.
- Config discovery is unchanged — it still reads
  `supergateway.config.json` / `config.json` from the **current working
  directory**, not from next to the executable.

## Testing

```bash
bun test        # proxy capture, config loading, and TUI render invariants
bun run typecheck
```

The tests include an end-to-end proxy test (a fake upstream answers `initialize`
and `tools/call` over SSE) and render tests that assert, among other things,
that no rendered line ever exceeds the terminal width and that the first list
row sits on the terminal line the click math assumes.

## tunnl.gg tunnel (SSH, no install)

Instead of `cloudflared`, the tunnel can use [tunnl.gg](https://tunnl.gg), which
only needs the system `ssh` client. It runs the equivalent of:

```bash
ssh -t -R 80:localhost:<proxy-port> proxy.tunnl.gg
```

```jsonc
"tunnel": { "provider": "tunnl" }
// your existing stable URL (user defaults to "stable"; key must be registered)
"tunnel": { "provider": "tunnl", "url": "https://<your-name>.tunnl.gg" }
// pin a specific key if several are loaded:
"tunnel": { "provider": "tunnl", "url": "...", "extraArgs": ["-i", "~/.ssh/id_ed25519", "-o", "IdentitiesOnly=yes"] }
```

The public `https://<name>.tunnl.gg` URL is scraped from ssh output. Free
tunnels last at most 24h, and browsers see a one-time warning page (MCP clients
are unaffected).
