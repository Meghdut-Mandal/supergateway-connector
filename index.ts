import { spawn } from "bun";

const MCP_PORT = 64542;
const SUPERGATEWAY_PORT = 8000;

console.log("🚀 Starting MCP Public Tunnel Setup...");

// 1. Point supergateway to your already running streamable-http local MCP server
// This exposes it locally over SSE at http://localhost:8000/sse
const supergateway = spawn([
    "bunx", "-y", "supergateway",
    "--streamableHttp", `http://127.0.0.1:${MCP_PORT}/stream`,
    "--outputTransport", "streamableHttp",
    "--streamableHttpPath", "/mcp", // Optional: Configures the endpoint suffix (defaults to /mcp)
    "--port", String(SUPERGATEWAY_PORT)
], {
    env: {
        ...process.env,
        IJ_MCP_SERVER_PROJECT_PATH: "/Users/mandalm/projects/arcanum",
    },
    stdout: "inherit",
    stderr: "inherit",
});

// 2. Start cloudflared tunnel to expose port 8000
console.log(`🌐 Exposing supergateway (port ${SUPERGATEWAY_PORT}) via Cloudflare...`);
const cloudflared = spawn([
    "bunx", "-y", "cloudflared",
    "tunnel",
    "--url", `http://localhost:${SUPERGATEWAY_PORT}`
], {
    stdout: "inherit",
    stderr: "inherit",
});

// 3. Graceful shutdown
process.on("SIGINT", () => {
    console.log("\n🛑 Shutting down tunnel and gateway...");
    supergateway.kill();
    cloudflared.kill();
    process.exit(0);
});
