/**
 * Copy for the one-command Agent install offered in the admin-side MCP guide
 * (P3-E17 / ADR-077). `docfabric agent install` is the recommended path; the
 * manual HTTP / stdio templates below it stay as the fallback.
 */

/** Clients whose own `mcp add` command the installer drives when found on PATH. */
export const AGENT_INSTALL_REGISTERED_CLIENTS: readonly string[] = [
  "Claude Code",
  "Codex",
  "Gemini CLI",
  "pi",
];

/** Clients that only get the skill link plus a paste-in `mcpServers` snippet. */
export const AGENT_INSTALL_MANUAL_CLIENTS: readonly string[] = [
  "ZCode",
  "Cursor",
  "GitHub Copilot CLI",
  "OpenCode",
  "Windsurf",
  "Goose",
];

/**
 * Deployment origin for the install command. The admin MCP endpoint is
 * `<origin>/mcp/v1` (see `resolveAdminMcpEndpoint`), so stripping that suffix
 * yields the address the CLI normalises back into its API base.
 */
export function resolveAgentInstallOrigin(endpointUrl: string): string {
  return endpointUrl
    .trim()
    .replace(/\/+$/, "")
    .replace(/\/mcp\/v1$/, "");
}

/**
 * The one command the console tells the customer to run. It never carries the
 * token: the CLI prompts for it and keeps it in a local 0600 file.
 */
export function buildAgentInstallCommand(endpointUrl: string): string {
  return `docfabric agent install --base-url ${resolveAgentInstallOrigin(endpointUrl)}`;
}

/**
 * Human sentence listing which clients are wired up automatically. The
 * snippet the second group needs is printed by `docfabric agent install`
 * itself when it finishes, never by the console.
 */
export function describeAgentInstallClients(): string {
  return `自动注册 MCP：${AGENT_INSTALL_REGISTERED_CLIENTS.join("、")}（需已安装）。仅安装 Skill、需手工粘贴配置：${AGENT_INSTALL_MANUAL_CLIENTS.join("、")}，可粘贴的 mcpServers 片段由安装命令结束时输出。在 Claude Code 中输入 /docfabric、在 Codex 中输入 $docfabric 显式加载本 Skill（两者均已设为不自动触发）。`;
}
