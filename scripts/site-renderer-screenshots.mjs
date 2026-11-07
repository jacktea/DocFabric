import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { spawn, execFileSync } from "node:child_process";

const root = process.cwd();
const siteRendererDir = path.resolve(root, "apps/site-renderer");
const distDir = path.resolve(siteRendererDir, "dist");
const outputDir = path.resolve(root, "docs/issues/evidence/screenshots");

if (!fs.existsSync(distDir)) {
  console.log("Building normal fixture first...");
  execFileSync("pnpm", ["--dir", "apps/site-renderer", "run", "build"], {
    stdio: "inherit",
  });
}

fs.mkdirSync(outputDir, { recursive: true });

const chromePath =
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
if (!fs.existsSync(chromePath)) {
  console.error("Chrome not found at", chromePath);
  process.exit(1);
}

const port = 4321;
const baseUrl = `http://localhost:${port}`;

function startPreviewServer(fixture = "normal") {
  console.log(
    `Building fixture "${fixture}" and starting preview server on port ${port}...`,
  );
  execFileSync("pnpm", ["--dir", "apps/site-renderer", "run", "build"], {
    env: { ...process.env, DOCFABRIC_FIXTURE: fixture },
    stdio: "inherit",
  });

  const proc = spawn(
    "pnpm",
    ["--dir", "apps/site-renderer", "preview", "--port", String(port)],
    { stdio: "pipe" },
  );

  return proc;
}

function waitForServer(timeoutMs = 15000) {
  const start = Date.now();
  return new Promise((resolve, reject) => {
    const check = () => {
      const req = http.get(baseUrl, (res) => {
        if (res.statusCode === 200 || res.statusCode === 302) {
          resolve(true);
        } else {
          retry();
        }
      });
      req.on("error", () => retry());
      req.end();
    };

    const retry = () => {
      if (Date.now() - start > timeoutMs) {
        reject(new Error("Timeout waiting for preview server"));
      } else {
        setTimeout(check, 250);
      }
    };

    check();
  });
}

/**
 * @param {string} url
 * @param {string} outputPath
 * @param {number} width
 * @param {number} height
 */
function takeScreenshot(url, outputPath, width, height) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "chrome-ss-"));
  const args = [
    "--headless=new",
    "--disable-gpu",
    "--hide-scrollbars",
    "--no-sandbox",
    `--window-size=${width},${height}`,
    `--user-data-dir=${tmpDir}`,
    `--screenshot=${outputPath}`,
    url,
  ];

  try {
    execFileSync(chromePath, args, { stdio: "ignore" });
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

async function main() {
  const reports = [];

  // Scenarios for normal fixture
  const normalScenarios = [
    {
      scenario: "P0-T017-reader-getting-started-desktop",
      description:
        "读者端 Getting Started 概览页（对应选定原型 556b55bfc8d04c4eb12c7f54b39b5832，3栏布局、离线矢量 Logo、面包屑、Callout 与步骤）",
      width: 1440,
      height: 900,
      path: "/en/v1/getting-started",
    },
    {
      scenario: "P0-T017-reader-user-guide-desktop",
      description:
        "用户指南正文与素材默认 AltText 渲染（AirPLM sample user management screen，绑定 Asset v2）",
      width: 1440,
      height: 900,
      path: "/en/v1/user-guide",
    },
    {
      scenario: "P0-T017-reader-create-user-zh",
      description:
        "创建用户中文文章与素材 AltText 引用覆写（AirPLM 用户列表右上角的创建用户按钮）与 r2 中文 Snippet",
      width: 1440,
      height: 900,
      path: "/zh-CN/v1/create-user",
    },
    {
      scenario: "P0-T017-reader-api-users",
      description:
        "开发者 API Reference 读者页（固定 api-payload r9 / API version 2026-01，P6-T006）",
      width: 1440,
      height: 900,
      path: "/en/v1/api-users",
    },
    {
      scenario: "P0-T017-reader-tablet-1024",
      description: "1024x768 平板响应式视图（右侧 TOC 自适应收起）",
      width: 1024,
      height: 768,
      path: "/en/v1/getting-started",
    },
    {
      scenario: "P0-T017-reader-mobile-390",
      description:
        "390x844 移动端响应式窄屏视图（左右侧栏自适应隐藏，正文优先）",
      width: 390,
      height: 844,
      path: "/en/v1/getting-started",
    },
  ];

  let server = startPreviewServer("normal");
  try {
    await waitForServer();
    console.log("Normal preview server ready.");

    for (const sc of normalScenarios) {
      const targetUrl = `${baseUrl}${sc.path}`;
      const outFile = path.join(outputDir, `${sc.scenario}.png`);
      console.log(`Capturing ${sc.scenario} (${sc.width}x${sc.height})...`);
      takeScreenshot(targetUrl, outFile, sc.width, sc.height);
      const stat = fs.statSync(outFile);
      reports.push({
        scenario: sc.scenario,
        description: sc.description,
        dimensions: `${sc.width}x${sc.height}`,
        url: targetUrl,
        file: path.relative(root, outFile),
        sizeBytes: stat.size,
      });
    }
  } finally {
    server.kill("SIGTERM");
  }

  // Scenario for fallback fixture
  const fallbackScenario = {
    scenario: "P0-T017-reader-fallback-warning",
    description:
      "多语言未翻译显式回退告警 Banner 渲染（保留目标 zh-CN 路由与英文 r3 内容，标记未翻译状态）",
    width: 1440,
    height: 900,
    path: "/zh-CN/v1/create-user",
  };

  server = startPreviewServer("fallback");
  try {
    await waitForServer();
    console.log("Fallback preview server ready.");
    const targetUrl = `${baseUrl}${fallbackScenario.path}`;
    const outFile = path.join(outputDir, `${fallbackScenario.scenario}.png`);
    console.log(
      `Capturing ${fallbackScenario.scenario} (${fallbackScenario.width}x${fallbackScenario.height})...`,
    );
    takeScreenshot(
      targetUrl,
      outFile,
      fallbackScenario.width,
      fallbackScenario.height,
    );
    const stat = fs.statSync(outFile);
    reports.push({
      scenario: fallbackScenario.scenario,
      description: fallbackScenario.description,
      dimensions: `${fallbackScenario.width}x${fallbackScenario.height}`,
      url: targetUrl,
      file: path.relative(root, outFile),
      sizeBytes: stat.size,
    });
  } finally {
    server.kill("SIGTERM");
  }

  // Restore normal build
  execFileSync("pnpm", ["--dir", "apps/site-renderer", "run", "build"], {
    env: { ...process.env, DOCFABRIC_FIXTURE: "normal" },
    stdio: "ignore",
  });

  const reportPath = path.join(outputDir, "P0-T017-report.json");
  fs.writeFileSync(reportPath, JSON.stringify(reports, null, 2) + "\n");
  console.log(
    `Generated report with ${reports.length} screenshots:`,
    reportPath,
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
