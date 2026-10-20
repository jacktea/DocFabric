import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { spawn, execFileSync } from "node:child_process";

const root = process.cwd();
const distDir = path.resolve(root, "apps/admin-web/dist");
const outputDir = path.resolve(root, "docs/issues/evidence/screenshots");

if (!fs.existsSync(distDir)) {
  console.error(
    "apps/admin-web/dist does not exist. Run pnpm --dir apps/admin-web run build first.",
  );
  process.exit(1);
}

fs.mkdirSync(outputDir, { recursive: true });

const chromePath =
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
if (!fs.existsSync(chromePath)) {
  console.error("Chrome not found at", chromePath);
  process.exit(1);
}

// 1. Start isolated preview server in a separate process
const port = 4173;
const baseUrl = `http://localhost:${port}`;
console.log(`Starting preview server on port ${port}...`);

const previewProcess = spawn(
  "pnpm",
  [
    "--dir",
    "apps/admin-web",
    "preview",
    "--port",
    String(port),
    "--strictPort",
  ],
  { stdio: "pipe" },
);

// Wait for preview server to be ready
function waitForServer(timeoutMs = 15000) {
  const start = Date.now();
  return new Promise((resolve, reject) => {
    const check = () => {
      const req = http.get(baseUrl, (res) => {
        if (res.statusCode === 200) {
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
        reject(new Error(`Timeout waiting for preview server at ${baseUrl}`));
      } else {
        setTimeout(check, 200);
      }
    };

    check();
  });
}

try {
  await waitForServer();
  console.log(`Preview server ready at ${baseUrl}`);

  const scenarios = [
    {
      name: "P0-T016-project-shell-desktop",
      url: `${baseUrl}/#/project/airplm/overview`,
      width: 1440,
      height: 1000,
      description:
        "统一 Project Shell 默认视图（对应原型 56ee1707da574ef894916e0c41cb9e51）",
    },
    {
      name: "P0-T016-project-shell-switcher-open",
      url: `${baseUrl}/#/project/airplm/overview?switcher=open`,
      width: 1440,
      height: 1000,
      description:
        "Project Shell 内单一 Project Switcher 展开视图（对应原型 31cf40a88063478583b8063f78d5694c，无组织切换器）",
    },
    {
      name: "P0-T016-project-hub-desktop",
      url: `${baseUrl}/#/org`,
      width: 1440,
      height: 1000,
      description:
        "组织项目中心 Project Hub 默认视图（对应原型 40d2538ce25d448aa1792a7798d11432）",
    },
    {
      name: "P0-T016-project-hub-org-switcher-open",
      url: `${baseUrl}/#/org?switcher=open`,
      width: 1440,
      height: 1000,
      description:
        "Project Hub 组织切换浮层展开视图（对应原型 5dd46fc9aeaf4c1b8296a782163f52b4）",
    },
    {
      name: "P0-T016-project-hub-empty-search",
      url: `${baseUrl}/#/org?search=no_such_project_exists`,
      width: 1440,
      height: 1000,
      description: "Project Hub 搜索无结果空状态（状态矩阵验证）",
    },
    {
      name: "P2-T002-project-hub-create-modal",
      url: `${baseUrl}/#/org?create=open`,
      width: 1440,
      height: 1000,
      description: "Project Hub 新建项目弹窗视图（空白模板初始化与默认语言）",
    },
    {
      name: "P0-T016-project-shell-tablet-1024",
      url: `${baseUrl}/#/project/airplm/overview`,
      width: 1024,
      height: 768,
      description: "1024x768 响应式平板视图",
    },
    {
      name: "P0-T016-project-shell-mobile-768",
      url: `${baseUrl}/#/project/airplm/overview`,
      width: 768,
      height: 1024,
      description: "768x1024 响应式窄屏视图",
    },
    {
      name: "P2-T003-documents-desktop",
      url: `${baseUrl}/#/project/airplm/documents`,
      width: 1440,
      height: 1000,
      description:
        "文档管理聚合列表默认视图（对应选定原型 1bfebb39ecba44d7bc775b4dd6c84205，单行一标识、多 Collection 聚合、多语言聚合）",
    },
    {
      name: "P2-T003-documents-create-modal",
      url: `${baseUrl}/#/project/airplm/documents?create=open`,
      width: 1440,
      height: 1000,
      description:
        "文档管理新建文档弹窗视图（所属空间必填、集合归属可选/Space 根节点、首选语言与受众）",
    },
    {
      name: "P2-T003-documents-tablet-1024",
      url: `${baseUrl}/#/project/airplm/documents`,
      width: 1024,
      height: 768,
      description: "1024x768 平板响应式文档列表视图（高密度横滚保护）",
    },
    {
      name: "P2-T003-documents-mobile-768",
      url: `${baseUrl}/#/project/airplm/documents`,
      width: 768,
      height: 1024,
      description: "768x1024 窄屏移动端文档列表视图",
    },
  ];

  const results = [];
  const tmpProfile = fs.mkdtempSync(
    path.join(os.tmpdir(), "docfabric-chrome-"),
  );

  try {
    for (const s of scenarios) {
      const outFile = path.join(outputDir, `${s.name}.png`);
      console.log(
        `Capturing scenario '${s.name}' (${s.width}x${s.height}) -> ${outFile}...`,
      );

      execFileSync(
        chromePath,
        [
          "--headless",
          "--disable-gpu",
          `--user-data-dir=${tmpProfile}`,
          "--no-first-run",
          "--no-default-browser-check",
          `--screenshot=${outFile}`,
          `--window-size=${s.width},${s.height}`,
          "--hide-scrollbars",
          s.url,
        ],
        { timeout: 15000, stdio: "ignore" },
      );

      const stat = fs.statSync(outFile);
      console.log(`  ✓ Created ${outFile} (${stat.size} bytes)`);
      results.push({
        scenario: s.name,
        description: s.description,
        dimensions: `${s.width}x${s.height}`,
        url: s.url,
        file: path.relative(root, outFile),
        sizeBytes: stat.size,
      });
    }

    const reportPath = path.resolve(
      root,
      "docs/issues/evidence/screenshots/report.json",
    );
    fs.writeFileSync(reportPath, JSON.stringify(results, null, 2));
    console.log(`Report written to ${reportPath}`);
  } finally {
    try {
      fs.rmSync(tmpProfile, { recursive: true, force: true });
    } catch {
      // ignore
    }
  }
} finally {
  console.log("Stopping preview server...");
  previewProcess.kill();
}
