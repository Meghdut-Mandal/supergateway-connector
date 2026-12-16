/** The pinned header: persistent public URL + live component status. */
import { Box, Text } from "ink";
import type { Statuses } from "../types";
import { clip, missingTunnelUrlMessage, visibleWidth } from "./format";
import { colors, stateColor, stateGlyph } from "./theme";

interface HeaderProps {
  statuses: Statuses;
  configName: string;
  mcpPath: string;
  width: number;
  clientCount: number;
}

function Chip({ label, state, extra }: { label: string; state: string; extra?: string }) {
  return (
    <Text>
      <Text color={stateColor(state)}>
        {stateGlyph(state)} {label}
      </Text>
      {extra ? <Text color={colors.dim}> {extra}</Text> : null}
    </Text>
  );
}

function Sep() {
  return (
    <Box flexShrink={0}>
      <Text color={colors.dim}>{"  │  "}</Text>
    </Box>
  );
}

export function Header({ statuses, configName, mcpPath, width, clientCount }: HeaderProps) {
  const base = statuses.tunnel.url;
  const fullUrl = base ? `${base.replace(/\/$/, "")}${mcpPath}` : undefined;
  const urlText = fullUrl ?? missingTunnelUrlMessage(statuses.tunnel.state);

  const mcp = statuses.mcp;
  const serverLabel = mcp.serverName ? `${mcp.serverName}${mcp.version ? ` ${mcp.version}` : ""}` : "";
  const latency = mcp.state === "up" && mcp.latencyMs !== undefined ? `${mcp.latencyMs}ms` : mcp.detail ?? "";

  // Line 1: "MCP URL  " + url + gap + right label. Size the URL so the label
  // always fits and the two never collide.
  const contentWidth = Math.max(20, width - 4);
  const rightLabel = serverLabel ? clip(serverLabel, 28) : clip(configName, 24);
  const urlBudget = Math.max(12, contentWidth - 9 - visibleWidth(rightLabel) - 2);

  return (
    <Box borderStyle="round" borderColor={colors.border} paddingX={1} height={4} flexDirection="column" overflow="hidden">
      <Box overflow="hidden">
        <Box flexShrink={0}>
          <Text color={colors.dim}>MCP URL  </Text>
        </Box>
        <Box flexGrow={1} overflow="hidden">
          <Text color={colors.url} bold>
            {clip(urlText, urlBudget)}
          </Text>
        </Box>
        <Box width={1} flexShrink={0}>
          <Text> </Text>
        </Box>
        <Box flexShrink={0}>
          <Text color={colors.accent}>{rightLabel}</Text>
        </Box>
      </Box>
      <Box overflow="hidden">
        <Box flexShrink={0}>
          <Chip label="MCP" state={mcp.state} extra={latency} />
        </Box>
        <Sep />
        <Box flexShrink={0}>
          <Chip label="gateway" state={statuses.gateway.state} extra={`:${statuses.gateway.port}`} />
        </Box>
        <Sep />
        <Box flexShrink={0}>
          <Chip label="tunnel" state={statuses.tunnel.state} />
        </Box>
        <Sep />
        <Box flexShrink={0}>
          <Chip label="proxy" state={statuses.proxy.state} extra={`:${statuses.proxy.port}`} />
        </Box>
        <Box flexGrow={1} />
        <Box flexShrink={0}>
          <Text color={colors.accent}>
            {clientCount} client{clientCount === 1 ? "" : "s"}
          </Text>
        </Box>
      </Box>
    </Box>
  );
}
