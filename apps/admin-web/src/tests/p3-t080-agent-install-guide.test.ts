import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer, type ViteDevServer } from "vite";
import {
  AGENT_INSTALL_MANUAL_CLIENTS,
  AGENT_INSTALL_REGISTERED_CLIENTS,
  buildAgentInstallCommand,
  describeAgentInstallClients,
  resolveAgentInstallOrigin,
} from "../services/agentInstallService.ts";
import {
  cliFirstRunHint,
  cliInstallHint,
  type CliDownload,
  type CliDownloadList,
} from "../services/cliDownloadService.ts";
import {
  analyzeSourceHygiene,
  scanUiHygiene,
} from "../../scripts/ui-hygiene-guard.mjs";
import type * as ApiTokensViewModule from "../components/identity/ApiTokensView.tsx";
import type * as CliDownloadPanelModule from "../components/common/CliDownloadPanel.tsx";

// P3-T080: the admin-side MCP guide leads with the one-command Agent install
// (P3-E17 / ADR-077). The page only shows the command; the token is pasted into
// the CLI prompt, so nothing rendered here may carry a token or a placeholder.

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const adminRoot = path.resolve(__dirname, "../..");
const repoRoot = path.resolve(adminRoot, "../..");

const ADMIN_ENDPOINT = "https://console.example.com/mcp/v1";

let viteServer: ViteDevServer | null = null;
let apiTokensMod: typeof ApiTokensViewModule;
let cliPanelMod: typeof CliDownloadPanelModule;

before(async () => {
  viteServer = await createServer({
    root: adminRoot,
    server: { middlewareMode: true },
    appType: "custom",
    logLevel: "silent",
  });
  apiTokensMod = (await viteServer.ssrLoadModule(
    "/src/components/identity/ApiTokensView.tsx",
  )) as typeof ApiTokensViewModule;
  cliPanelMod = (await viteServer.ssrLoadModule(
    "/src/components/common/CliDownloadPanel.tsx",
  )) as typeof CliDownloadPanelModule;
});

after(async () => {
  await viteServer?.close();
});

function renderAdminGuide(
  overrides: Partial<ApiTokensViewModule.AdminMcpGuideSectionProps> = {},
): string {
  return renderToStaticMarkup(
    React.createElement(apiTokensMod.AdminMcpGuideSection, {
      open: true,
      onToggle: () => {},
      endpointUrl: ADMIN_ENDPOINT,
      copiedTarget: null,
      announcement: "",
      onCopy: () => {},
      ...overrides,
    }),
  );
}

/**
 * The markup of the one-command card only: from the card to the security
 * notice that follows it. The notice legitimately names /mcp/v1 and Bearer,
 * so it must stay outside the slice that is judged for token material.
 */
function installCardMarkup(html: string): string {
  const start = html.indexOf('data-testid="agent-install-guide"');
  const end = html.indexOf("安全与审批红线", start);
  assert.ok(start >= 0, "the one-command card must be rendered");
  assert.ok(
    end > start,
    "the security notice must follow the one-command card",
  );
  return html.slice(start, end);
}

test("P3-T080 the install command derives from the deployment origin and never carries a token", () => {
  assert.equal(
    buildAgentInstallCommand(ADMIN_ENDPOINT),
    "docfabric agent install --base-url https://console.example.com",
  );
  assert.equal(
    buildAgentInstallCommand("https://x.example.com/prefix/mcp/v1/"),
    "docfabric agent install --base-url https://x.example.com/prefix",
  );
  assert.equal(resolveAgentInstallOrigin("<origin>/mcp/v1"), "<origin>");
  for (const endpoint of [
    ADMIN_ENDPOINT,
    "https://x.example.com/prefix/mcp/v1",
    "<origin>/mcp/v1",
  ]) {
    const command = buildAgentInstallCommand(endpoint);
    assert.doesNotMatch(
      command,
      /YOUR_API_TOKEN|DOCFABRIC_TOKEN|Bearer|--token/,
    );
  }
});

test("P3-T080 client lists are disjoint and the description names every client", () => {
  for (const client of AGENT_INSTALL_REGISTERED_CLIENTS) {
    assert.ok(!AGENT_INSTALL_MANUAL_CLIENTS.includes(client), client);
  }
  const description = describeAgentInstallClients();
  for (const client of [
    ...AGENT_INSTALL_REGISTERED_CLIENTS,
    ...AGENT_INSTALL_MANUAL_CLIENTS,
  ]) {
    assert.ok(description.includes(client), `${client} missing`);
  }
  assert.match(description, /自动注册 MCP/);
  assert.match(description, /需手工粘贴配置/);
  // Where the paste-in snippet comes from: the CLI, not the console.
  assert.match(description, /mcpServers 片段由安装命令结束时输出/);
  // The skill is not auto-triggered in Claude Code or Codex; the page says how
  // to load it explicitly in each.
  assert.match(
    description,
    /在 Claude Code 中输入 \/docfabric、在 Codex 中输入 \$docfabric 显式加载本 Skill（两者均已设为不自动触发）/,
  );
});

const BUNDLED_FILE_NAMES = [
  "docfabric-linux-amd64",
  "docfabric-linux-arm64",
  "docfabric-darwin-amd64",
  "docfabric-darwin-arm64",
  "docfabric-windows-amd64.exe",
  "docfabric-windows-arm64.exe",
];

/** The six-platform list a release image serves (P3-T077). */
function bundledList(version: string): CliDownloadList {
  return {
    available: true,
    version,
    files: BUNDLED_FILE_NAMES.map((fileName, i): CliDownload => ({
      os: fileName.includes("darwin")
        ? "darwin"
        : fileName.includes("windows")
          ? "windows"
          : "linux",
      arch: fileName.includes("arm64") ? "arm64" : "amd64",
      fileName,
      size: 7_000_000,
      sha256: String(i).repeat(64),
    })),
  };
}

test("P3-T080 the bundled list sits behind a closed details inside the one-command card", () => {
  // Measured on the real page: six expanded rows put the install command
  // 1035px below the top of the card. The rows therefore start collapsed.
  const html = renderToStaticMarkup(
    React.createElement(cliPanelMod.CliDownloadsCollapsible, {
      list: bundledList("1.0.8"),
    }),
  );
  assert.match(html, /<details[^>]*data-testid="cli-downloads-details"/);
  assert.doesNotMatch(html, /<details[^>]*\sopen/);
  assert.match(
    html,
    /<summary[^>]*data-testid="cli-downloads-toggle"[^>]*>[^<]*本部署内置 v1\.0\.8 · 6 个平台/,
  );
  // The rows and their first-run hints are still all there once opened.
  assert.equal(
    (html.match(/data-testid="cli-download-link"/g) ?? []).length,
    6,
  );
  assert.match(html, /xattr -d com\.apple\.quarantine/);
  assert.match(html, /更多信息 → 仍要运行/);
  const unversioned = renderToStaticMarkup(
    React.createElement(cliPanelMod.CliDownloadsCollapsible, {
      list: bundledList(""),
    }),
  );
  assert.match(unversioned, /本部署内置 · 6 个平台/);
  assert.doesNotMatch(unversioned, /vundefined|v · /);
});

test("P3-T080 the card's download panel drops its own heading; the reader-side inline keeps it", () => {
  const renderPanel = (props: Record<string, unknown>) =>
    renderToStaticMarkup(
      React.createElement(cliPanelMod.CliDownloadPanel, {
        service: { demo: false, list: async () => bundledList("1.0.8") },
        ...props,
      }),
    );
  const inCard = renderPanel({ variant: "inline", collapsible: true });
  assert.match(inCard, /data-testid="cli-downloads-inline"/);
  // SSR shows the loading branch; the point is that no second heading is
  // added under the card's own step heading.
  assert.doesNotMatch(inCard, /docfabric CLI 安装包（本部署内置）/);
  const readerSide = renderPanel({ variant: "inline" });
  assert.match(readerSide, /docfabric CLI 安装包（本部署内置）/);
  // The card asks for the collapsible layout.
  const guideSrc = fs.readFileSync(
    path.join(adminRoot, "src/components/common/AgentInstallGuide.tsx"),
    "utf8",
  );
  assert.match(guideSrc, /variant="inline" collapsible/);
});

test("P3-T080 selecting stdio does not repeat the download list", () => {
  const stdio = renderAdminGuide({ defaultTransport: "stdio" });
  const inlineAt = stdio.indexOf('data-testid="cli-downloads-inline"');
  assert.ok(inlineAt >= 0);
  assert.equal(
    (stdio.match(/data-testid="cli-downloads-inline"/g) ?? []).length,
    1,
    "the stdio block must not render a second download panel",
  );
  assert.ok(
    stdio.indexOf('data-testid="agent-install-guide"') < inlineAt &&
      inlineAt < stdio.indexOf('data-testid="admin-mcp-manual-config"'),
    "the only download panel is the one inside the one-command card",
  );
  const stdioBlock = stdio.slice(
    stdio.indexOf('data-testid="admin-mcp-stdio-block"'),
    stdio.indexOf('data-testid="admin-mcp-endpoint-url"'),
  );
  assert.match(stdioBlock, /下载入口见上方「一条命令安装」/);
  assert.doesNotMatch(stdioBlock, /cli-downloads-inline/);
});

test("P3-T080 first-run hints are per platform and leave the install hint unchanged", () => {
  const mac = cliFirstRunHint({
    os: "darwin",
    fileName: "docfabric-darwin-arm64",
  });
  assert.match(
    mac,
    /xattr -d com\.apple\.quarantine \.\/docfabric-darwin-arm64/,
  );
  assert.match(
    cliFirstRunHint({ os: "windows", fileName: "docfabric-windows-amd64.exe" }),
    /更多信息 → 仍要运行/,
  );
  assert.match(
    cliFirstRunHint({ os: "linux", fileName: "docfabric-linux-amd64" }),
    /Linux 无需额外步骤/,
  );
  assert.match(
    cliInstallHint({
      os: "darwin",
      arch: "arm64",
      fileName: "docfabric-darwin-arm64",
      size: 1,
      sha256: "x",
    }),
    /shasum -a 256 docfabric-darwin-arm64/,
  );
});

test("P3-T080 the download list shows the first-run hint under each install hint", () => {
  const html = renderToStaticMarkup(
    React.createElement(cliPanelMod.CliDownloadsAvailable, {
      list: {
        available: true,
        version: "1.0.8",
        files: [
          {
            os: "darwin",
            arch: "arm64",
            fileName: "docfabric-darwin-arm64",
            size: 7_000_000,
            sha256: "a".repeat(64),
          },
          {
            os: "windows",
            arch: "amd64",
            fileName: "docfabric-windows-amd64.exe",
            size: 7_000_000,
            sha256: "b".repeat(64),
          },
          {
            os: "linux",
            arch: "amd64",
            fileName: "docfabric-linux-amd64",
            size: 7_000_000,
            sha256: "c".repeat(64),
          },
        ],
      },
    }),
  );
  assert.match(html, /xattr -d com\.apple\.quarantine/);
  assert.match(html, /更多信息 → 仍要运行/);
  assert.match(html, /Linux 无需额外步骤/);
  // The digest check stays in place; the first-run note is additive.
  assert.equal(
    (html.match(/shasum -a 256|certutil -hashfile/g) ?? []).length,
    3,
  );
});

test("P3-T080 AdminMcpGuideSection leads with the one-command card above the manual config", () => {
  const html = renderAdminGuide();
  const card = installCardMarkup(html);
  assert.match(card, /一条命令安装（推荐）/);
  const command = card.match(
    /<pre[^>]*data-testid="agent-install-command"[^>]*>([\s\S]*?)<\/pre>/,
  )?.[1];
  assert.equal(
    command,
    "docfabric agent install --base-url https://console.example.com",
  );
  // The command block is keyboard reachable and has a copy button.
  assert.match(
    card,
    /<pre[^>]*tabindex="0"[^>]*data-testid="agent-install-command"/,
  );
  assert.match(card, /data-testid="agent-install-copy-command"/);
  assert.match(card, /复制命令/);
  // Token and placeholder belong to the manual templates only.
  assert.doesNotMatch(card, /YOUR_API_TOKEN|DOCFABRIC_TOKEN|Bearer|mcp\/v1/);
  assert.match(card, /0600/);
  assert.match(card, /Claude Code/);
  assert.match(card, /ZCode/);

  assert.ok(
    html.indexOf('data-testid="agent-install-guide"') <
      html.indexOf('data-testid="admin-mcp-manual-config"'),
  );
  assert.ok(
    html.indexOf('data-testid="admin-mcp-manual-config"') <
      html.indexOf('data-testid="mcp-transport-http"'),
  );
  assert.match(html, /手动配置（备用）/);
  // The manual path keeps HTTP as its default.
  assert.match(
    html,
    /data-testid="mcp-transport-http"[^>]*data-state="checked"/,
  );
  assert.match(html, /&lt;YOUR_API_TOKEN&gt;/);
});

test("P3-T080 copy state is reflected on the install command button only", () => {
  const copied = renderAdminGuide({
    copiedTarget: "install",
    announcement: "已复制 Agent 安装命令",
  });
  const card = installCardMarkup(copied);
  assert.match(card, /已复制命令/);
  assert.match(card, /data-testid="agent-install-copy-command"/);
  // The announcement reaches the live region the page owns.
  assert.match(
    copied,
    /data-testid="admin-mcp-copy-status"[^>]*>已复制 Agent 安装命令/,
  );
  // The endpoint and config copy buttons are untouched.
  assert.match(copied, /复制端点/);
  assert.match(copied, /复制配置/);
});

test("P3-T080 the guide stays collapsed by default and names the one-command path", () => {
  const collapsed = renderAdminGuide({ open: false });
  assert.match(collapsed, /管理侧 MCP 接入指引/);
  assert.doesNotMatch(collapsed, /data-testid="agent-install-guide"/);
  assert.match(collapsed, /一条命令安装/);
});

test("P3-T080 the read-only token copy states the registered tool count", () => {
  const html = renderAdminGuide();
  assert.match(html, /仅可见 14 个只读工具/);
  assert.doesNotMatch(html, /11 个只读工具/);
});

test("P3-T080 the new component is registered in the UI migration inventory", () => {
  const inventory = JSON.parse(
    fs.readFileSync(
      path.join(repoRoot, "docs/design/admin-ui-migration-inventory.json"),
      "utf8",
    ),
  );
  const entry = inventory.files.find(
    (item: { path: string }) =>
      item.path ===
      "apps/admin-web/src/components/common/AgentInstallGuide.tsx",
  );
  assert.ok(entry, "AgentInstallGuide.tsx must be inventoried");
  assert.equal(entry.status, "Done");
  assert.equal(entry.evidence, "docs/issues/evidence/P3-T080.md");
});

test("P3-T080 touched components pass the P2-E30 UI hygiene guard", () => {
  const report = scanUiHygiene({ repoRoot });
  assert.equal(report.ok, true, JSON.stringify(report.violations));
  for (const relPath of [
    "apps/admin-web/src/components/common/AgentInstallGuide.tsx",
    "apps/admin-web/src/components/common/CliDownloadPanel.tsx",
    "apps/admin-web/src/components/identity/ApiTokensView.tsx",
  ]) {
    const src = fs.readFileSync(path.join(repoRoot, relPath), "utf8");
    const analysis = analyzeSourceHygiene(relPath, src);
    assert.deepEqual(analysis.transitionAllLines, [], relPath);
    assert.deepEqual(analysis.consoleLegacyClassLines, [], relPath);
    assert.deepEqual(analysis.listPageLegacySlots, [], relPath);
    assert.deepEqual(analysis.sectionNestedCards, [], relPath);
    assert.doesNotMatch(
      src,
      /(?:w|min-w)-\[[0-9]{3,}px\]/,
      `${relPath} must not pin fixed >=100px widths`,
    );
  }
});
