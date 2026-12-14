import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer, type ViteDevServer } from "vite";
import {
  HttpCliDownloadService,
  cliDownloadHref,
  cliInstallHint,
  describeCliPlatform,
  type CliDownloadList,
} from "../services/cliDownloadService.ts";
import { FixtureCliDownloadService } from "../fixtures/services/cliDownloadServiceFixture.ts";
import {
  analyzeSourceHygiene,
  scanUiHygiene,
} from "../../scripts/ui-hygiene-guard.mjs";
import type * as CliDownloadPanelModule from "../components/common/CliDownloadPanel.tsx";

// P3-T077/ADR-076: the admin console lists and links the docfabric CLI builds
// bundled with the deployment (GET /cli/downloads).

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const adminRoot = path.resolve(__dirname, "../..");
const repoRoot = path.resolve(adminRoot, "../..");

let viteServer: ViteDevServer | null = null;
let panelMod: typeof CliDownloadPanelModule;

before(async () => {
  viteServer = await createServer({
    root: adminRoot,
    server: { middlewareMode: true },
    appType: "custom",
    logLevel: "silent",
  });
  panelMod = (await viteServer.ssrLoadModule(
    "/src/components/common/CliDownloadPanel.tsx",
  )) as typeof CliDownloadPanelModule;
});

after(async () => {
  await viteServer?.close();
});

function sampleList(): CliDownloadList {
  return {
    available: true,
    version: "1.0.8",
    files: [
      {
        fileName: "docfabric-linux-amd64",
        os: "linux",
        arch: "amd64",
        size: 7106744,
        sha256:
          "e4bb60af8cba9a4a2f3084f62958262daa7ea70a9514a8f754762df9a001b98d",
      },
      {
        fileName: "docfabric-darwin-arm64",
        os: "darwin",
        arch: "arm64",
        size: 6751170,
        sha256:
          "7718d8f59521d8bc6d275301cf81d92766e6aaffec50219597694629b3148cfa",
      },
      {
        fileName: "docfabric-windows-amd64.exe",
        os: "windows",
        arch: "amd64",
        size: 7343104,
        sha256:
          "8bba2183f771f4d758dd6770e5aea5ab4360eb9c727d4dff480059130c988d79",
      },
    ],
  };
}

test("P3-T077 platform labels, install hints and same-origin download URLs", () => {
  const list = sampleList();
  assert.equal(describeCliPlatform(list.files[0]), "Linux · x86_64");
  assert.equal(
    describeCliPlatform(list.files[1]),
    "macOS · Apple Silicon (arm64)",
  );
  assert.equal(describeCliPlatform(list.files[2]), "Windows · x86_64");

  const linuxHint = cliInstallHint(list.files[0]);
  assert.match(linuxHint, /sha256sum|shasum -a 256/);
  assert.match(linuxHint, /chmod \+x docfabric-linux-amd64/);
  assert.match(linuxHint, /\/usr\/local\/bin\/docfabric/);
  const windowsHint = cliInstallHint(list.files[2]);
  assert.match(windowsHint, /certutil/);
  assert.match(windowsHint, /docfabric\.exe/);
  assert.doesNotMatch(windowsHint, /chmod/);

  assert.equal(
    cliDownloadHref(list.files[0]),
    "/api/v1/cli/downloads/docfabric-linux-amd64",
  );
  assert.equal(
    cliDownloadHref(list.files[0], "https://console.example.com/api/v1/"),
    "https://console.example.com/api/v1/cli/downloads/docfabric-linux-amd64",
  );
  // A name with reserved characters is encoded, never used as a raw path.
  assert.equal(
    cliDownloadHref({ fileName: "a b?.exe" }),
    "/api/v1/cli/downloads/a%20b%3F.exe",
  );
});

test("P3-T077 HttpCliDownloadService reads the bundled inventory", async () => {
  const service = new HttpCliDownloadService("http://console.test/api/v1");
  let requested = "";
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    requested = String(input instanceof Request ? input.url : input);
    return new Response(JSON.stringify(sampleList()), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  }) as typeof fetch;
  try {
    const list = await service.list();
    assert.equal(requested, "http://console.test/api/v1/cli/downloads");
    assert.equal(list.available, true);
    assert.equal(list.version, "1.0.8");
    assert.equal(list.files.length, 3);
  } finally {
    globalThis.fetch = original;
  }
});

test("P3-T077 fixture covers available and bundled-less deployments", async () => {
  const available = await new FixtureCliDownloadService().list();
  assert.equal(available.available, true);
  assert.equal(available.files.length, 6);
  for (const file of available.files) {
    assert.match(file.sha256, /^[0-9a-f]{64}$/);
    assert.ok(file.size > 0);
    assert.ok(describeCliPlatform(file).length > 0);
    assert.match(
      file.fileName,
      /^docfabric-(linux|darwin|windows)-(amd64|arm64)(\.exe)?$/,
    );
  }
  const unavailable = await new FixtureCliDownloadService({
    available: false,
  }).list();
  assert.deepEqual(unavailable, { available: false, version: null, files: [] });
});

test("P3-T077 SSR renders rows with download links, digests and fallback copy", () => {
  const html = renderToStaticMarkup(
    React.createElement(panelMod.CliDownloadsAvailable, { list: sampleList() }),
  );
  assert.match(html, /data-testid="cli-downloads-list"/);
  assert.equal(
    (html.match(/data-testid="cli-download-link"/g) ?? []).length,
    3,
  );
  assert.match(
    html,
    /href="\/api\/v1\/cli\/downloads\/docfabric-linux-amd64" download="docfabric-linux-amd64"/,
  );
  assert.match(
    html,
    /e4bb60af8cba9a4a2f3084f62958262daa7ea70a9514a8f754762df9a001b98d/,
  );
  assert.match(html, /macOS · Apple Silicon \(arm64\)/);
  assert.match(html, /certutil/);

  const unavailable = renderToStaticMarkup(
    React.createElement(panelMod.CliDownloadsUnavailable),
  );
  assert.match(unavailable, /data-testid="cli-downloads-unavailable"/);
  assert.match(unavailable, /\/opt\/docfabric\/cli/);
  assert.match(unavailable, /go build -trimpath/);
  assert.doesNotMatch(unavailable, /data-testid="cli-download-link"/);

  // Before the inventory resolves the panel shows its loading state, never a
  // stale or empty list.
  const loading = renderToStaticMarkup(
    React.createElement(panelMod.CliDownloadPanel, {}),
  );
  assert.match(loading, /正在查询本部署内置的 CLI 制品/);
  assert.doesNotMatch(loading, /data-testid="cli-download-link"/);
});

test("P3-T077 touched components pass the P2-E30 UI hygiene guard", () => {
  const report = scanUiHygiene({ repoRoot });
  assert.equal(report.ok, true, JSON.stringify(report.violations));
  for (const relPath of [
    "apps/admin-web/src/components/common/CliDownloadPanel.tsx",
    "apps/admin-web/src/components/identity/ApiTokensView.tsx",
    "apps/admin-web/src/components/sites/SiteSettingsDistributionSection.tsx",
  ]) {
    const src = fs.readFileSync(path.join(repoRoot, relPath), "utf8");
    const analysis = analyzeSourceHygiene(relPath, src);
    assert.deepEqual(analysis.transitionAllLines, [], relPath);
    assert.deepEqual(analysis.consoleLegacyClassLines, [], relPath);
    assert.deepEqual(analysis.listPageLegacySlots, [], relPath);
    assert.deepEqual(analysis.sectionNestedCards, [], relPath);
  }
});
