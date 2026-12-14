import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer, type ViteDevServer } from "vite";
import { buildAdminMcpClientConfigJson } from "../services/apiTokenService.ts";
import {
  buildReaderMcpClientConfigJson,
  resolveReaderMcpEndpoint,
} from "../services/siteDistributionService.ts";
import {
  MCP_STDIO_PARITY_NOTE,
  MCP_TOKEN_PLACEHOLDER,
  buildMcpServerEntry,
  formatMcpServersJson,
  isMcpClientTransport,
} from "../services/mcpClientConfig.ts";
import {
  analyzeSourceHygiene,
  scanUiHygiene,
} from "../../scripts/ui-hygiene-guard.mjs";
import type * as SiteDistributionSectionModule from "../components/sites/SiteSettingsDistributionSection.tsx";
import type * as ApiTokensViewModule from "../components/identity/ApiTokensView.tsx";

// P3-T075: the admin-side and reader-side MCP guides offer the same two
// client transports. The server keeps a single Streamable HTTP transport;
// `stdio` is the local `docfabric mcp` bridge to that same endpoint.

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const adminRoot = path.resolve(__dirname, "../..");
const repoRoot = path.resolve(adminRoot, "../..");

const ADMIN_ENDPOINT = "https://console.example.com/mcp/v1";
const READER_ENDPOINT = "https://docs.example.com/s/help/_mcp";

let viteServer: ViteDevServer | null = null;
let distSectionMod: typeof SiteDistributionSectionModule;
let apiTokensMod: typeof ApiTokensViewModule;

before(async () => {
  viteServer = await createServer({
    root: adminRoot,
    server: { middlewareMode: true },
    appType: "custom",
    logLevel: "silent",
  });
  distSectionMod = (await viteServer.ssrLoadModule(
    "/src/components/sites/SiteSettingsDistributionSection.tsx",
  )) as typeof SiteDistributionSectionModule;
  apiTokensMod = (await viteServer.ssrLoadModule(
    "/src/components/identity/ApiTokensView.tsx",
  )) as typeof ApiTokensViewModule;
});

after(async () => {
  await viteServer?.close();
});

function renderAdminGuide(defaultTransport?: "http" | "stdio", open = true) {
  return renderToStaticMarkup(
    React.createElement(apiTokensMod.AdminMcpGuideSection, {
      open,
      onToggle: () => {},
      endpointUrl: ADMIN_ENDPOINT,
      ...(defaultTransport ? { defaultTransport } : {}),
      copiedTarget: null,
      announcement: "",
      onCopy: () => {},
    }),
  );
}

function renderReaderCard(
  accessMode: "public" | "restricted",
  defaultTransport?: "http" | "stdio",
  mcpEndpoint = resolveReaderMcpEndpoint(
    null,
    "https://docs.example.com/s/help",
  ),
) {
  return renderToStaticMarkup(
    React.createElement(distSectionMod.ReaderMcpConfigCard, {
      accessMode,
      mcpEnabled: true,
      mcpEndpoint,
      ...(defaultTransport ? { defaultTransport } : {}),
      copiedTarget: null,
      copyAnnouncement: "",
      onCopy: () => {},
    }),
  );
}

test("P3-T075 mcpServers entry builders cover both transports and never embed a real token", () => {
  assert.equal(isMcpClientTransport("http"), true);
  assert.equal(isMcpClientTransport("stdio"), true);
  assert.equal(isMcpClientTransport("sse"), false);

  assert.deepEqual(buildMcpServerEntry(ADMIN_ENDPOINT, "http", true), {
    url: ADMIN_ENDPOINT,
    headers: { Authorization: `Bearer ${MCP_TOKEN_PLACEHOLDER}` },
  });
  assert.deepEqual(buildMcpServerEntry(READER_ENDPOINT, "http", false), {
    url: READER_ENDPOINT,
  });
  assert.deepEqual(buildMcpServerEntry(ADMIN_ENDPOINT, "stdio", true), {
    command: "docfabric",
    args: ["mcp", "--endpoint", ADMIN_ENDPOINT],
    env: { DOCFABRIC_TOKEN: MCP_TOKEN_PLACEHOLDER },
  });
  // A public reader site needs no credential, so no env block is emitted.
  assert.deepEqual(buildMcpServerEntry(READER_ENDPOINT, "stdio", false), {
    command: "docfabric",
    args: ["mcp", "--endpoint", READER_ENDPOINT],
  });

  assert.equal(
    formatMcpServersJson("docfabric-admin", { url: ADMIN_ENDPOINT }),
    JSON.stringify(
      { mcpServers: { "docfabric-admin": { url: ADMIN_ENDPOINT } } },
      null,
      2,
    ),
  );

  // Admin side: Bearer token is mandatory for both transports.
  assert.deepEqual(
    JSON.parse(buildAdminMcpClientConfigJson(ADMIN_ENDPOINT, "stdio")),
    {
      mcpServers: {
        "docfabric-admin": {
          command: "docfabric",
          args: ["mcp", "--endpoint", ADMIN_ENDPOINT],
          env: { DOCFABRIC_TOKEN: MCP_TOKEN_PLACEHOLDER },
        },
      },
    },
  );
  // Reader side: the token moves from the header to the env block.
  assert.deepEqual(
    JSON.parse(
      buildReaderMcpClientConfigJson(READER_ENDPOINT, "restricted", "stdio"),
    ),
    {
      mcpServers: {
        "docfabric-reader": {
          command: "docfabric",
          args: ["mcp", "--endpoint", READER_ENDPOINT],
          env: { DOCFABRIC_TOKEN: MCP_TOKEN_PLACEHOLDER },
        },
      },
    },
  );
  const publicStdio = JSON.parse(
    buildReaderMcpClientConfigJson(READER_ENDPOINT, "public", "stdio"),
  );
  assert.deepEqual(publicStdio, {
    mcpServers: {
      "docfabric-reader": {
        command: "docfabric",
        args: ["mcp", "--endpoint", READER_ENDPOINT],
      },
    },
  });
  assert.equal("env" in publicStdio.mcpServers["docfabric-reader"], false);

  // Omitting the transport keeps the pre-existing HTTP templates byte-for-byte.
  assert.equal(
    buildAdminMcpClientConfigJson(ADMIN_ENDPOINT),
    buildAdminMcpClientConfigJson(ADMIN_ENDPOINT, "http"),
  );
  assert.equal(
    buildReaderMcpClientConfigJson(READER_ENDPOINT, "restricted"),
    buildReaderMcpClientConfigJson(READER_ENDPOINT, "restricted", "http"),
  );

  // Both transports point every template at the same endpoint.
  const targets = (config: string): string[] => {
    const servers = JSON.parse(config).mcpServers as Record<
      string,
      Record<string, unknown>
    >;
    return Object.values(servers).map((entry) =>
      typeof entry.url === "string"
        ? entry.url
        : ((entry.args as string[])[2] ?? ""),
    );
  };
  for (const transport of ["http", "stdio"] as const) {
    assert.deepEqual(
      targets(buildAdminMcpClientConfigJson(ADMIN_ENDPOINT, transport)),
      [ADMIN_ENDPOINT],
    );
    assert.deepEqual(
      targets(
        buildReaderMcpClientConfigJson(
          READER_ENDPOINT,
          "restricted",
          transport,
        ),
      ),
      [READER_ENDPOINT],
    );
  }
});

test("P3-T075 AdminMcpGuideSection renders the stdio template with the parity note and no raw token", () => {
  const stdioHtml = renderAdminGuide("stdio");
  assert.match(stdioHtml, /data-testid="admin-mcp-stdio-note"/);
  assert.match(stdioHtml, /role="radiogroup"/);
  assert.match(stdioHtml, /aria-label="选择 MCP 接入方式"/);
  assert.match(
    stdioHtml,
    /data-testid="mcp-transport-stdio"[^>]*data-state="checked"/,
  );
  assert.match(
    stdioHtml,
    /data-testid="mcp-transport-http"[^>]*data-state="unchecked"/,
  );
  // Only the config template is judged for headers: the security notice above
  // it legitimately names the `Authorization: Bearer` requirement of /mcp/v1.
  const configBlock =
    stdioHtml.match(
      /<pre[^>]*data-testid="admin-mcp-config-json"[^>]*>([\s\S]*?)<\/pre>/,
    )?.[1] ?? "";
  assert.match(configBlock, /&quot;command&quot;: &quot;docfabric&quot;/);
  assert.match(configBlock, /&quot;args&quot;: \[/);
  assert.match(configBlock, /https:\/\/console\.example\.com\/mcp\/v1/);
  assert.match(configBlock, /DOCFABRIC_TOKEN/);
  // stdio carries the token in the env block, never as an Authorization header.
  assert.doesNotMatch(configBlock, /Authorization|headers/);
  // The placeholder note names the spot used by the shown template.
  assert.match(stdioHtml, /env\.DOCFABRIC_TOKEN/);
  assert.match(stdioHtml, /&lt;YOUR_API_TOKEN&gt;/);
  assert.match(stdioHtml, /docfabric\.exe/);
  assert.ok(stdioHtml.includes(MCP_STDIO_PARITY_NOTE));
  // The endpoint address stays copyable in both transports.
  assert.match(stdioHtml, /data-testid="admin-mcp-endpoint-url"/);

  const httpHtml = renderAdminGuide();
  assert.doesNotMatch(httpHtml, /data-testid="admin-mcp-stdio-note"/);
  assert.match(
    httpHtml,
    /data-testid="mcp-transport-http"[^>]*data-state="checked"/,
  );
  assert.match(httpHtml, /Bearer &lt;YOUR_API_TOKEN&gt;/);
  assert.doesNotMatch(httpHtml, /DOCFABRIC_TOKEN/);
  // The placeholder note follows the HTTP template (a header, not an env entry).
  assert.match(httpHtml, /headers/);
  assert.doesNotMatch(httpHtml, /env\.DOCFABRIC_TOKEN/);

  assert.doesNotMatch(renderAdminGuide("stdio", false), /role="radiogroup"/);
});

test("P3-T075 ReaderMcpConfigCard renders stdio for restricted and public sites and hides it when unavailable", () => {
  const restrictedHtml = renderReaderCard("restricted", "stdio");
  assert.match(restrictedHtml, /data-testid="reader-mcp-stdio-note"/);
  assert.match(
    restrictedHtml,
    /data-testid="mcp-transport-stdio"[^>]*data-state="checked"/,
  );
  assert.match(restrictedHtml, /&quot;command&quot;: &quot;docfabric&quot;/);
  assert.match(restrictedHtml, /DOCFABRIC_TOKEN/);
  assert.match(restrictedHtml, /&lt;YOUR_API_TOKEN&gt;/);
  assert.doesNotMatch(restrictedHtml, /Authorization/);
  // The placeholder note follows the stdio template (an env entry).
  assert.match(restrictedHtml, /DOCFABRIC_TOKEN 环境变量占位值/);
  assert.doesNotMatch(restrictedHtml, /占位头/);

  const publicHtml = renderReaderCard("public", "stdio");
  assert.match(publicHtml, /&quot;command&quot;: &quot;docfabric&quot;/);
  assert.doesNotMatch(publicHtml, /DOCFABRIC_TOKEN|Authorization/);

  const httpHtml = renderReaderCard("public");
  assert.doesNotMatch(httpHtml, /data-testid="reader-mcp-stdio-note"/);
  assert.doesNotMatch(httpHtml, /&quot;command&quot;/);
  assert.match(
    httpHtml,
    /data-testid="mcp-transport-http"[^>]*data-state="checked"/,
  );

  // Without a usable endpoint there is nothing to connect to, by any transport.
  const unavailableHtml = renderReaderCard(
    "public",
    "stdio",
    resolveReaderMcpEndpoint(null, ""),
  );
  assert.match(unavailableHtml, /data-testid="reader-mcp-unavailable-notice"/);
  assert.doesNotMatch(
    unavailableHtml,
    /role="radiogroup"|reader-mcp-stdio-note|data-testid="mcp-transport/,
  );
  assert.doesNotMatch(unavailableHtml, /&quot;command&quot;/);
});

test("P3-T075 touched components pass the P2-E30 UI hygiene guard", () => {
  const report = scanUiHygiene({ repoRoot });
  assert.equal(report.ok, true, JSON.stringify(report.violations));
  for (const relPath of [
    "apps/admin-web/src/components/common/McpTransportSelector.tsx",
    "apps/admin-web/src/components/identity/ApiTokensView.tsx",
    "apps/admin-web/src/components/sites/SiteSettingsDistributionSection.tsx",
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
