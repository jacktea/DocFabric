#!/usr/bin/env node
/**
 * P2-T121 DedicatedWorker browser smoke test:
 * Verifies lazy loading of @drawing-board/designer in BOTH:
 *   1. Vite Dev server (5173 or free fallback if 5173 is already bound)
 *   2. Embedded production build with DOCFABRIC_ADMIN_BASE=/admin/ (console:embed)
 *
 * Checks:
 *   - Initial admin-web entry loads with zero @drawing-board/designer chunks/workers
 *   - Lazy dynamic import("@drawing-board/designer") registers <drawing-board-designer>
 *   - importMermaidAsync + setLayoutEngine exercise all 5 DedicatedWorkers:
 *     flow-product-worker, tiered-product-worker, sequence-product-worker,
 *     legacy-product-worker, worker-entry (ELK)
 *   - All worker script requests return HTTP 200 (no 404, no MIME/page/console errors)
 *   - toSvg() produces standalone <svg>...</svg> for every diagram
 */

import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import http from "node:http";
import net from "node:net";
import { tmpdir } from "node:os";
import { dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const adminDir = join(repoRoot, "apps", "admin-web");
const consoleDistDir = join(repoRoot, "backend", "internal", "console", "dist");

const EXPECTED_WORKERS = [
  "flow-product-worker",
  "tiered-product-worker",
  "sequence-product-worker",
  "legacy-product-worker",
  "worker-entry",
];

/** @type {Record<string, string>} */
const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".png": "image/png",
};

/** @param {number} preferred @returns {Promise<number | null>} */
async function pickPort(preferred) {
  /** @param {number} port @returns {Promise<number | null>} */
  const tryPort = (port) =>
    new Promise((resolvePort) => {
      const server = net.createServer();
      server.once("error", () => resolvePort(null));
      server.once("listening", () => {
        const addr = server.address();
        const assigned = addr && typeof addr === "object" ? addr.port : null;
        server.close(() => resolvePort(assigned));
      });
      server.listen(port);
    });
  return (await tryPort(preferred)) ?? (await tryPort(0));
}

/** @param {string} moduleScriptSrc */
function harnessHtml(moduleScriptSrc) {
  return `<!doctype html>
<html lang="zh-CN">
  <head>
    <meta charset="UTF-8" />
    <title>P2-T121 Drawing Board Worker Smoke</title>
  </head>
  <body>
    <button id="load-designer" type="button">Load Designer</button>
    <div id="mount" style="width:1200px;height:760px;"></div>
    <script type="module" src="${moduleScriptSrc}"></script>
  </body>
</html>
`;
}

function harnessModuleCode() {
  return `const state = {
  loaded: false,
  mod: null,
  status() {
    return {
      registered: Boolean(customElements.get("drawing-board-designer")),
      loaded: state.loaded,
    };
  },
  async loadDesigner() {
    const mod = await import("@drawing-board/designer");
    state.loaded = true;
    state.mod = mod;
    return {
      registered: Boolean(customElements.get("drawing-board-designer")),
      exports: Object.keys(mod).sort(),
    };
  },
  async runWorkerMatrix() {
    const mod = state.mod;
    const mount = document.getElementById("mount");
    const ctor = customElements.get("drawing-board-designer");
    const probe = document.createElement("drawing-board-designer");
    const registered = Boolean(ctor) && probe instanceof HTMLElement;

    const cases = [
      {
        name: "flowchart-auto",
        engine: "auto",
        mermaid: "flowchart LR\\nA[Start] --> B[End]",
        expectText: "Start",
      },
      {
        name: "er-tiered-auto",
        engine: "auto",
        mermaid:
          "erDiagram\\ndirection RL\\nA { uuid id PK }\\nB { uuid a_id FK }\\nA |o..|{ B : owns",
        expectText: "a_id",
      },
      {
        name: "sequence-auto",
        engine: "auto",
        mermaid:
          "sequenceDiagram\\nactor User as 用户\\nparticipant API as 服务\\nUser->>API: 请求\\nAPI-->>User: 返回",
        expectText: "请求",
      },
      {
        name: "flowchart-legacy-v1",
        engine: "legacy-v1",
        mermaid: "flowchart LR\\nL1[LegacyA] --> L2[LegacyB]",
        expectText: "LegacyA",
      },
      {
        name: "flowchart-elk",
        engine: "elk",
        mermaid: "flowchart LR\\nE1[ElkStart] --> E2[ElkEnd]",
        expectText: "ElkStart",
      },
    ];

    const results = [];
    for (const item of cases) {
      const el = document.createElement("drawing-board-designer");
      el.style.cssText = "display:block;width:1200px;height:760px";
      el.modelElements = [];
      el.viewSchema = mod.createEmptyViewSchema();
      if (item.engine !== "auto") {
        el.setLayoutEngine(item.engine);
      }
      const errors = [];
      el.addEventListener("designer-error", (ev) =>
        errors.push(ev.detail?.message ?? String(ev.detail)),
      );
      mount.replaceChildren(el);
      await el.updateComplete;
      const ok = await el.importMermaidAsync(item.mermaid);
      const svg = await el.toSvg();
      results.push({
        name: item.name,
        ok,
        errors,
        hasSvg:
          typeof svg === "string" &&
          svg.includes("<svg") &&
          svg.includes("</svg>"),
        hasExpectedText: typeof svg === "string" && svg.includes(item.expectText),
        svgBytes: typeof svg === "string" ? svg.length : 0,
      });
    }
    return { registered, results };
  },
};

window.__p2t121Smoke = state;
document.getElementById("load-designer")?.addEventListener("click", async () => {
  const result = await state.loadDesigner();
  document.body.dataset.designerLoaded = String(result.registered);
});
`;
}

/**
 * @param {import("playwright").Page} page
 * @param {string} label
 * @param {string} rootUrl
 * @param {string} smokeUrl
 */
async function verifyPageSmoke(page, label, rootUrl, smokeUrl) {
  /** @type {string[]} */
  const initialRequests = [];
  /** @param {import("playwright").Request} req */
  const onInitialReq = (req) => initialRequests.push(req.url());
  page.on("request", onInitialReq);

  await page.goto(rootUrl, { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(800);

  page.off("request", onInitialReq);

  const eagerDesignerRequests = initialRequests.filter(
    (url) =>
      url.includes("drawing-board") ||
      EXPECTED_WORKERS.some((w) => url.includes(w)),
  );
  assert.equal(
    eagerDesignerRequests.length,
    0,
    `[${label}] initial entry unexpectedly requested designer/worker: ${JSON.stringify(eagerDesignerRequests)}`,
  );

  /** @type {string[]} */
  const pageErrors = [];
  /** @type {string[]} */
  const consoleErrors = [];
  /** @type {{ url: string, status: number }[]} */
  const badResponses = [];
  /** @type {{ url: string, status: number, contentType: string }[]} */
  const workerResponses = [];
  /** @type {string[]} */
  const spawnedWorkers = [];

  page.on("pageerror", (err) => pageErrors.push(err.message));
  page.on("console", (msg) => {
    if (msg.type() === "error") consoleErrors.push(msg.text());
  });
  page.on("response", (res) => {
    const url = res.url();
    const status = res.status();
    if (status >= 400 && !url.includes("/api/")) {
      badResponses.push({ url, status });
    }
    if (EXPECTED_WORKERS.some((w) => url.includes(w))) {
      workerResponses.push({
        url,
        status,
        contentType: res.headers()["content-type"] ?? "",
      });
    }
  });
  page.on("worker", (worker) => {
    spawnedWorkers.push(worker.url());
  });

  await page.goto(smokeUrl, { waitUntil: "networkidle" });

  /** @type {{ registered: boolean, loaded: boolean }} */
  const beforeLoad = await page.evaluate(() =>
    /** @type {any} */ (globalThis).__p2t121Smoke.status(),
  );
  assert.equal(
    beforeLoad.registered,
    false,
    `[${label}] <drawing-board-designer> must not be registered before lazy load`,
  );
  assert.equal(beforeLoad.loaded, false);
  assert.equal(
    spawnedWorkers.length,
    0,
    `[${label}] workers spawned before lazy load`,
  );

  await page.click("#load-designer");
  await page.waitForFunction(
    () =>
      /** @type {any} */ (globalThis).document?.body?.dataset
        ?.designerLoaded === "true",
    null,
    { timeout: 20_000 },
  );

  /**
   * @type {{
   *   registered: boolean,
   *   results: {
   *     name: string,
   *     ok: boolean,
   *     errors: string[],
   *     hasSvg: boolean,
   *     hasExpectedText: boolean,
   *     svgBytes: number,
   *   }[]
   * }}
   */
  const exerciseResult = await page.evaluate(() =>
    /** @type {any} */ (globalThis).__p2t121Smoke.runWorkerMatrix(),
  );

  assert.equal(
    exerciseResult.registered,
    true,
    `[${label}] <drawing-board-designer> registration failed`,
  );
  for (const item of exerciseResult.results) {
    assert.equal(
      item.ok,
      true,
      `[${label}] ${item.name} importMermaidAsync failed: ${JSON.stringify(item)}`,
    );
    assert.equal(
      item.errors.length,
      0,
      `[${label}] ${item.name} emitted designer-error: ${JSON.stringify(item.errors)}`,
    );
    assert.equal(
      item.hasSvg,
      true,
      `[${label}] ${item.name} toSvg() did not produce <svg>`,
    );
    assert.equal(
      item.hasExpectedText,
      true,
      `[${label}] ${item.name} SVG missing expected label`,
    );
  }

  for (const expectedWorker of EXPECTED_WORKERS) {
    assert.ok(
      spawnedWorkers.some((url) => url.includes(expectedWorker)),
      `[${label}] missing spawned DedicatedWorker "${expectedWorker}"; spawned=${JSON.stringify(spawnedWorkers)}`,
    );
    const matchingResponses = workerResponses.filter((r) =>
      r.url.includes(expectedWorker),
    );
    assert.ok(
      matchingResponses.length > 0,
      `[${label}] missing HTTP response for worker "${expectedWorker}"; responses=${JSON.stringify(workerResponses)}`,
    );
    for (const res of matchingResponses) {
      assert.equal(
        res.status,
        200,
        `[${label}] worker ${res.url} returned status ${res.status}`,
      );
      assert.match(
        res.contentType,
        /javascript/i,
        `[${label}] worker ${res.url} unexpected content-type ${res.contentType}`,
      );
    }
  }

  assert.equal(
    badResponses.length,
    0,
    `[${label}] unexpected >=400 HTTP responses: ${JSON.stringify(badResponses)}`,
  );
  assert.equal(
    pageErrors.length,
    0,
    `[${label}] unexpected pageerror: ${JSON.stringify(pageErrors)}`,
  );
  assert.equal(
    consoleErrors.length,
    0,
    `[${label}] unexpected console.error: ${JSON.stringify(consoleErrors)}`,
  );

  return {
    label,
    cases: exerciseResult.results.map((r) => ({
      name: r.name,
      ok: r.ok,
      svgBytes: r.svgBytes,
    })),
    spawnedWorkers,
    workerResponses,
  };
}

/**
 * @param {string} distRoot
 * @returns {Promise<{ server: import("node:http").Server, port: number }>}
 */
function startStaticAdminServer(distRoot) {
  const server = http.createServer((req, res) => {
    const reqUrl = new URL(req.url ?? "/", "http://127.0.0.1");
    const pathname = decodeURIComponent(reqUrl.pathname);
    if (pathname === "/admin") {
      res.writeHead(303, { location: "/admin/" });
      res.end();
      return;
    }
    if (!pathname.startsWith("/admin/")) {
      res.writeHead(404);
      res.end("Not found");
      return;
    }
    let relPath = pathname.slice("/admin/".length);
    if (!relPath) relPath = "index.html";
    const resolved = resolve(distRoot, relPath);
    if (!resolved.startsWith(distRoot)) {
      res.writeHead(403);
      res.end("Forbidden");
      return;
    }
    if (!existsSync(resolved)) {
      res.writeHead(404);
      res.end("Not found");
      return;
    }
    const body = readFileSync(resolved);
    const mime = MIME_TYPES[extname(resolved)] ?? "application/octet-stream";
    res.writeHead(200, {
      "content-type": mime,
      "x-content-type-options": "nosniff",
    });
    res.end(body);
  });
  return new Promise((resolveListen) => {
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      const port = addr && typeof addr === "object" ? addr.port : 0;
      resolveListen({ server, port });
    });
  });
}

/** @param {string} assetsDir */
function assertEntryChunkIsolated(assetsDir) {
  const assetFiles = readdirSync(assetsDir);
  const entryCandidates = assetFiles.filter((name) =>
    /^(?:index|main)-.*\.js$/.test(name),
  );
  assert.ok(
    entryCandidates.length > 0,
    `Expected main/index entry chunk in ${assetsDir}, found ${assetFiles.join(", ")}`,
  );
  for (const entryName of entryCandidates) {
    const code = readFileSync(join(assetsDir, entryName), "utf8");
    for (const forbidden of [
      "drawing-board-designer",
      "flow-product-worker",
      "tiered-product-worker",
      "sequence-product-worker",
      "legacy-product-worker",
    ]) {
      assert.equal(
        code.includes(forbidden),
        false,
        `Initial entry chunk ${entryName} unexpectedly contains ${forbidden}`,
      );
    }
  }
  return entryCandidates;
}

/**
 * @param {string} url
 * @param {import("node:child_process").ChildProcess} child
 * @param {number} [timeoutMs]
 */
async function waitForHttpReady(url, child, timeoutMs = 30_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(
        `Vite dev process exited prematurely with code ${child.exitCode}`,
      );
    }
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {
      // retry until ready
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`Timed out waiting for ${url}`);
}

async function main() {
  const smokeHtmlPath = join(adminDir, ".p2-t121-smoke.html");
  const smokeEntryPath = join(adminDir, ".p2-t121-smoke.ts");
  const tempViteConfigPath = join(adminDir, ".p2-t121-vite.config.mjs");
  const tempOutDir = mkdtempSync(join(tmpdir(), "docfabric-p2-t121-admin-"));
  const browser = await chromium.launch();

  /** @type {import("node:child_process").ChildProcess | undefined} */
  let devProcess;
  /** @type {import("node:http").Server | undefined} */
  let staticServer;

  try {
    writeFileSync(smokeEntryPath, harnessModuleCode(), "utf8");
    writeFileSync(smokeHtmlPath, harnessHtml("./.p2-t121-smoke.ts"), "utf8");
    writeFileSync(
      tempViteConfigPath,
      `import baseConfig from "./vite.config.ts";
export default {
  ...baseConfig,
  build: {
    ...(baseConfig.build ?? {}),
    outDir: ${JSON.stringify(tempOutDir)},
    emptyOutDir: true,
    rolldownOptions: {
      ...(baseConfig.build?.rolldownOptions ?? {}),
      input: {
        main: ${JSON.stringify(join(adminDir, "index.html"))},
        smoke: ${JSON.stringify(smokeHtmlPath)},
      },
    },
  },
};
`,
      "utf8",
    );

    // 1. Vite Dev mode (prefer 5173, fallback to free port if 5173 already bound)
    const devPort = await pickPort(5173);
    assert.ok(devPort, "Failed to bind Vite Dev port");
    /** @type {string[]} */
    const devLogs = [];
    devProcess = spawn(
      "pnpm",
      [
        "--dir",
        adminDir,
        "exec",
        "vite",
        "--port",
        String(devPort),
        "--strictPort",
        "--host",
        "127.0.0.1",
      ],
      {
        cwd: repoRoot,
        stdio: ["ignore", "pipe", "pipe"],
        // Own process group so teardown can terminate the whole pnpm -> vite
        // tree; killing only the pnpm wrapper leaves vite holding the stdio
        // pipes open and the smoke process never exits.
        detached: process.platform !== "win32",
      },
    );
    devProcess.stdout?.on("data", (chunk) => devLogs.push(String(chunk)));
    devProcess.stderr?.on("data", (chunk) => devLogs.push(String(chunk)));
    try {
      await waitForHttpReady(`http://127.0.0.1:${devPort}/`, devProcess);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      throw new Error(`${msg}\nVite Dev logs:\n${devLogs.join("")}`);
    }

    const devContext = await browser.newContext();
    const devPage = await devContext.newPage();
    const devReport = await verifyPageSmoke(
      devPage,
      `vite-dev:${devPort}`,
      `http://127.0.0.1:${devPort}/`,
      `http://127.0.0.1:${devPort}/.p2-t121-smoke.html`,
    );
    await devContext.close();

    // 2. Verify real `pnpm console:embed --skip-go` production embed build
    const embedResult = spawnSync("pnpm", ["console:embed", "--skip-go"], {
      cwd: repoRoot,
      encoding: "utf8",
    });
    assert.equal(
      embedResult.status,
      0,
      `pnpm console:embed --skip-go failed:\n${embedResult.stdout}\n${embedResult.stderr}`,
    );
    const embedEntryChunks = assertEntryChunkIsolated(
      join(consoleDistDir, "assets"),
    );

    // 3. Build admin-web + lazy smoke harness with DOCFABRIC_ADMIN_BASE=/admin/
    const buildResult = spawnSync(
      "pnpm",
      [
        "--dir",
        adminDir,
        "exec",
        "vite",
        "build",
        "--config",
        tempViteConfigPath,
      ],
      {
        cwd: repoRoot,
        encoding: "utf8",
        env: { ...process.env, DOCFABRIC_ADMIN_BASE: "/admin/" },
      },
    );
    assert.equal(
      buildResult.status,
      0,
      `vite build (/admin/) failed:\n${buildResult.stdout}\n${buildResult.stderr}`,
    );

    const prodAssetsDir = join(tempOutDir, "assets");
    const prodEntryChunks = assertEntryChunkIsolated(prodAssetsDir);
    const prodAssetFiles = readdirSync(prodAssetsDir);
    for (const expectedWorker of EXPECTED_WORKERS) {
      assert.ok(
        prodAssetFiles.some(
          (f) => f.includes(expectedWorker) && f.endsWith(".js"),
        ),
        `Production /admin/assets/ missing worker ${expectedWorker}; got ${prodAssetFiles.join(", ")}`,
      );
    }

    const startedStatic = await startStaticAdminServer(tempOutDir);
    staticServer = startedStatic.server;
    const prodContext = await browser.newContext();
    const prodPage = await prodContext.newPage();
    const prodReport = await verifyPageSmoke(
      prodPage,
      `admin-embed:/admin/:${startedStatic.port}`,
      `http://127.0.0.1:${startedStatic.port}/admin/`,
      `http://127.0.0.1:${startedStatic.port}/admin/.p2-t121-smoke.html`,
    );
    await prodContext.close();

    for (const workerUrl of prodReport.spawnedWorkers) {
      assert.ok(
        new URL(workerUrl).pathname.startsWith("/admin/assets/"),
        `Production worker URL must live under /admin/assets/, got ${workerUrl}`,
      );
    }

    console.log(
      JSON.stringify(
        {
          passed: true,
          devPort,
          devUsedPreferred5173: devPort === 5173,
          embedEntryChunks,
          prodEntryChunks,
          devReport,
          prodReport,
        },
        null,
        2,
      ),
    );
  } finally {
    await browser.close().catch(() => {});
    if (devProcess && devProcess.exitCode === null) {
      if (process.platform !== "win32" && devProcess.pid) {
        try {
          process.kill(-devProcess.pid, "SIGTERM");
        } catch {
          devProcess.kill("SIGTERM");
        }
      } else {
        devProcess.kill("SIGTERM");
      }
      devProcess.stdout?.destroy();
      devProcess.stderr?.destroy();
    }
    staticServer?.closeAllConnections?.();
    staticServer?.close();
    rmSync(smokeHtmlPath, { force: true });
    rmSync(smokeEntryPath, { force: true });
    rmSync(tempViteConfigPath, { force: true });
    rmSync(tempOutDir, { recursive: true, force: true });
  }
}

await main();
