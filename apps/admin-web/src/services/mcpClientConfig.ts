/**
 * Shared building blocks for the `mcpServers` client templates offered next to
 * the admin-side (`/mcp/v1`) and reader-side (`/{mountPrefix}/_mcp`) MCP
 * endpoints. The two endpoints differ only in name, URL and whether a token is
 * required; how the client reaches them is the same choice.
 */

/** How an MCP client reaches a DocFabric MCP endpoint. */
export type McpClientTransport = "http" | "stdio";

/** The server-side transport is Streamable HTTP only; stdio is a local bridge. */
export const MCP_TRANSPORTS: readonly McpClientTransport[] = ["http", "stdio"];

/** Never a real secret: the console never back-fills an issued token. */
export const MCP_TOKEN_PLACEHOLDER = "<YOUR_API_TOKEN>";

/** The local bridge command every stdio template starts. */
export const MCP_STDIO_COMMAND = "docfabric";

export function isMcpClientTransport(
  value: unknown,
): value is McpClientTransport {
  return value === "http" || value === "stdio";
}

/**
 * One `mcpServers.<name>` entry. `http` connects the client straight to the
 * endpoint; `stdio` starts `docfabric mcp --endpoint <url>`, which forwards
 * NDJSON JSON-RPC between the client's stdio and the same endpoint.
 */
export function buildMcpServerEntry(
  endpointUrl: string,
  transport: McpClientTransport,
  requiresToken: boolean,
): Record<string, unknown> {
  if (transport === "stdio") {
    return {
      command: MCP_STDIO_COMMAND,
      args: ["mcp", "--endpoint", endpointUrl],
      ...(requiresToken
        ? { env: { DOCFABRIC_TOKEN: MCP_TOKEN_PLACEHOLDER } }
        : {}),
    };
  }
  return {
    url: endpointUrl,
    ...(requiresToken
      ? { headers: { Authorization: `Bearer ${MCP_TOKEN_PLACEHOLDER}` } }
      : {}),
  };
}

export function formatMcpServersJson(
  name: string,
  entry: Record<string, unknown>,
): string {
  return JSON.stringify({ mcpServers: { [name]: entry } }, null, 2);
}

/**
 * Rendered wherever the stdio template is offered, so nobody reads stdio as a
 * second server implementation or as a way around the token checks.
 */
export const MCP_STDIO_PARITY_NOTE =
  "stdio 模式连接的仍是同一个端点：可见工具、令牌权限范围与审批红线与 HTTP 直连完全一致，区别只在客户端与本机之间多一个 docfabric 桥接进程。";
