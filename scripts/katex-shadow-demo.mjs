#!/usr/bin/env node
// Web Component LaTeX（KaTeX）渲染验证入口。
//
// 页面同时渲染同一份公式的四种形态，并对 Shadow DOM 结果做自检：
//   A. Light DOM 参考（React/Vanilla 同源渲染）
//   B. <kdoc-editor>（Shadow DOM，经典模式）
//   C. <kdoc-diff>（Shadow DOM，独立对比组件）
//   D. 自检徽标：MathML 副本是否隐藏、每个公式是否只渲染一份、字体是否生效
//
// 用法：
//   node scripts/katex-shadow-demo.mjs             # 构建依赖包 + 打包 + 启动本地服务
//   node scripts/katex-shadow-demo.mjs --no-build  # 跳过包构建（复用现有 dist）
//   node scripts/katex-shadow-demo.mjs --port 4329 # 固定端口（默认随机空闲端口）
//
// 打开终端输出的地址即可；附加 `?wc=only` 可验证“零宿主 CSS”的自包含渲染
// （页面不加载任何页面级 CSS，字体由组件注入 host document）。
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";

const repoRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);
const args = process.argv.slice(2);
const skipBuild = args.includes("--no-build");
const portIndex = args.indexOf("--port");
const fixedPort = portIndex >= 0 ? Number(args[portIndex + 1]) : 0;

const PACKAGES = [
  "@docfabric/kdoc-tiptap",
  "@docfabric/kdoc-renderer",
  "@docfabric/kdoc-diff",
  "@docfabric/kdoc-editor",
];

function buildPackages() {
  for (const pkg of PACKAGES) {
    process.stdout.write(`build ${pkg} ... `);
    const result = spawnSync("pnpm", ["--filter", pkg, "build"], {
      cwd: repoRoot,
      encoding: "utf8",
    });
    if (result.status !== 0) {
      console.error("failed");
      console.error(result.stdout ?? "");
      console.error(result.stderr ?? "");
      process.exit(result.status ?? 1);
    }
    console.log("ok");
  }
}

function resolveEsbuild() {
  const pnpmDir = path.join(repoRoot, "node_modules/.pnpm");
  const candidates = fs
    .readdirSync(pnpmDir)
    .filter((name) => /^esbuild@\d/.test(name))
    .sort();
  if (candidates.length === 0) {
    throw new Error("esbuild is not installed; run `pnpm install` first");
  }
  return path.join(
    pnpmDir,
    candidates[candidates.length - 1],
    "node_modules/esbuild/lib/main.js",
  );
}

// 演示页入口（esbuild stdin，避免向仓库写临时文件）。
const DEMO_ENTRY = String.raw`
import "@docfabric/kdoc-editor/web-component";
import "@docfabric/kdoc-diff/web-component";
import { renderLatexToHtml } from "@docfabric/kdoc-renderer";

const FORMULA = "F=MC^2";
const INLINE = "E=mc^2";

// A. Light DOM 参考：与 React/Vanilla 同一条 KaTeX 渲染路径。
const lightHost = document.getElementById("light-ref");
if (lightHost) {
  lightHost.innerHTML =
    '<div class="kdoc-body"><div class="kdoc-math-block" data-math-align="center">' +
    '<div class="kdoc-math-block-render">' +
    renderLatexToHtml(FORMULA, { displayMode: true }).html +
    '</div></div><p class="kdoc-body">行内公式：' +
    '<span class="kdoc-math-inline">' +
    renderLatexToHtml(INLINE, { displayMode: false }).html +
    "</span></p></div>";
}

// B. <kdoc-editor> Shadow DOM。
const editor = document.createElement("kdoc-editor");
editor.setAttribute("variant", "classic");
editor.setAttribute("theme", "light");
editor.style.cssText = "display:block;width:100%";
document.getElementById("editor-host").append(editor);
editor.value = {
  type: "doc",
  content: [
    {
      type: "paragraph",
      attrs: { id: "demo-p1" },
      content: [{ type: "text", text: "块级公式与行内公式：" }],
    },
    { type: "mathBlock", attrs: { id: "demo-mb", latex: FORMULA } },
    {
      type: "paragraph",
      attrs: { id: "demo-p2" },
      content: [
        { type: "text", text: "行内公式：" },
        { type: "inlineMath", attrs: { latex: INLINE } },
      ],
    },
  ],
};

// C. <kdoc-diff> Shadow DOM。
const diff = document.createElement("kdoc-diff");
document.getElementById("diff-host").append(diff);
diff.left = {
  label: "版本 A",
  blocks: [{ type: "mathBlock", attrs: { id: "demo-left", latex: FORMULA } }],
};
diff.right = {
  label: "版本 B",
  blocks: [
    { type: "mathBlock", attrs: { id: "demo-right", latex: FORMULA } },
    {
      type: "paragraph",
      attrs: { id: "demo-right-p" },
      content: [{ type: "text", text: "新增说明" }],
    },
  ],
};

const measure = (family) => {
  const span = document.createElement("span");
  span.style.cssText =
    "font-family:" + family + ";font-size:40px;position:absolute;" +
    "visibility:hidden;white-space:nowrap";
  span.textContent = "F=MCmc0123";
  document.body.append(span);
  const width = span.getBoundingClientRect().width;
  span.remove();
  return width;
};

const mathmlHidden = (root) => {
  const copies = root.querySelectorAll(".katex-mathml");
  if (copies.length === 0) return false;
  return Array.from(copies).every((node) => {
    const cs = getComputedStyle(node);
    const rect = node.getBoundingClientRect();
    return (
      (cs.clipPath || "").includes("inset(50%)") ||
      (cs.clip || "").includes("rect(1px") ||
      (rect.width <= 2 && rect.height <= 2)
    );
  });
};

const singleRender = (root) => {
  const htmlCopies = root.querySelectorAll(".katex-html");
  const mathCopies = root.querySelectorAll(".katex-mathml");
  return htmlCopies.length === mathCopies.length && htmlCopies.length > 0;
};

function checkPane(id, root) {
  const host = document.getElementById(id);
  const hasKatex = Boolean(root?.querySelector(".katex"));
  const hidden = mathmlHidden(root);
  const single = singleRender(root);
  const ok = hasKatex && hidden && single;
  const badge = host?.querySelector("[data-check]");
  if (badge) {
    badge.dataset.state = ok ? "pass" : "fail";
    badge.textContent = ok ? "PASS" : "FAIL";
  }
  return { pane: id, hasKatex, mathmlHidden: hidden, singleRender: single, ok };
}

function runChecks() {
  const editorRoot = editor.shadowRoot;
  const diffRoot = diff.shadowRoot;
  const fontOk = Math.abs(measure("KaTeX_Main") - measure("serif")) > 1;
  const fontBadge = document.getElementById("font-check");
  fontBadge.dataset.state = fontOk ? "pass" : "fail";
  fontBadge.textContent = fontOk ? "PASS" : "FAIL";

  // ?wc=only 模式没有 Light DOM 参考面板，仅校验两个 Shadow DOM 组件。
  const results = [
    ...(lightHost ? [checkPane("light-pane", lightHost)] : []),
    checkPane("editor-pane", editorRoot),
    checkPane("diff-pane", diffRoot),
  ];
  const allOk = fontOk && results.every((item) => item.ok);
  const summary = document.getElementById("summary");
  summary.dataset.state = allOk ? "pass" : "fail";
  summary.textContent = allOk ? "全部通过" : "存在失败项";
  const payload = { fontOk, panes: results, allOk };
  window.__katexShadowDemo = payload;
  console.log("[katex-shadow-demo]", JSON.stringify(payload, null, 2));
}

let attempts = 0;
function waitForMath() {
  attempts += 1;
  const ready =
    editor.shadowRoot &&
    diff.shadowRoot &&
    editor.shadowRoot.querySelectorAll(".katex").length >= 2 &&
    diff.shadowRoot.querySelectorAll(".katex").length >= 1;
  if (ready || attempts > 120) {
    runChecks();
    return;
  }
  setTimeout(waitForMath, 50);
}
waitForMath();
`;

/** @param {string} rendererCss @param {boolean} wcOnly */
function demoPage(rendererCss, wcOnly) {
  const css = wcOnly
    ? ""
    : `<style>${rendererCss}</style><style>body{margin:0;padding:24px;font-family:system-ui,sans-serif}
.pane{max-width:980px;margin:0 auto 24px;border:1px solid #cbd5e1;border-radius:10px;padding:16px;background:#fff}
.pane h2{font-size:14px;margin:0 0 12px;color:#334155}</style>`;
  const lightPane = wcOnly
    ? ""
    : `<section class="pane" id="light-pane"><h2>A · Light DOM 参考（React/Vanilla 同源渲染）<span data-check class="check">…</span></h2><div id="light-ref"></div></section>`;
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>KaTeX Shadow DOM 验证</title>
${css}
<style>
body{margin:0;padding:24px;background:#f1f5f9;font-family:system-ui,sans-serif;color:#0f172a}
header{max-width:980px;margin:0 auto 20px}
header h1{font-size:18px;margin:0 0 6px}
header p{font-size:13px;color:#475569;margin:4px 0}
.pane{max-width:980px;margin:0 auto 24px;border:1px solid #cbd5e1;border-radius:10px;padding:16px;background:#fff}
.pane h2{display:flex;align-items:center;gap:10px;font-size:14px;margin:0 0 12px;color:#334155}
.check{font-size:11px;font-weight:700;padding:2px 8px;border-radius:999px;background:#e2e8f0;color:#475569}
.check[data-state="pass"],#summary[data-state="pass"],#font-check[data-state="pass"]{background:#dcfce7;color:#166534}
.check[data-state="fail"],#summary[data-state="fail"],#font-check[data-state="fail"]{background:#fee2e2;color:#b91c1c}
header .row{display:flex;gap:10px;align-items:center;font-size:13px;color:#334155;flex-wrap:wrap}
#summary,#font-check{font-size:11px;font-weight:700;padding:2px 8px;border-radius:999px;background:#e2e8f0}
code{background:#e2e8f0;border-radius:4px;padding:0 4px;font-size:12px}
</style>
</head>
<body>
<header>
  <h1>KaTeX / Shadow DOM 验证</h1>
  <div class="row">
    <span>总体：<span id="summary" data-state="pending">运行中</span></span>
    <span>KaTeX 字体：<span id="font-check" data-state="pending">…</span></span>
  </div>
  <p>每个公式应只渲染一份；右侧/下方若出现第二行纯文本 “F = MC2”，说明 MathML 副本未被隐藏。</p>
  <p>零宿主 CSS 模式：<code>?wc=only</code>（页面不加载任何页面级样式，字体由组件注入宿主文档）。</p>
</header>
${lightPane}
<section class="pane" id="editor-pane">
  <h2>B · &lt;kdoc-editor&gt; Shadow DOM<span data-check class="check">…</span></h2>
  <div id="editor-host"></div>
</section>
<section class="pane" id="diff-pane">
  <h2>C · &lt;kdoc-diff&gt; Shadow DOM<span data-check class="check">…</span></h2>
  <div id="diff-host"></div>
</section>
<script type="module" src="./host.js"></script>
</body>
</html>`;
}

async function buildBundle() {
  const esbuildModule = await import(pathToFileURL(resolveEsbuild()).href);
  const esbuild = esbuildModule.default ?? esbuildModule;
  const started = Date.now();
  const result = await esbuild.build({
    stdin: {
      contents: DEMO_ENTRY,
      resolveDir: repoRoot,
      loader: "ts",
      sourcefile: "katex-shadow-demo-entry.ts",
    },
    bundle: true,
    write: false,
    format: "esm",
    platform: "browser",
    define: { "process.env.NODE_ENV": JSON.stringify("production") },
    nodePaths: [path.join(repoRoot, "apps/admin-web/node_modules")],
    logLevel: "silent",
  });
  const bundle = result.outputFiles[0].contents;
  console.log(
    `bundle ${(bundle.length / 1024 / 1024).toFixed(1)} MiB in ${Date.now() - started}ms`,
  );
  return bundle;
}

/** @param {string} bundle */
function startServer(bundle) {
  const rendererCss = fs.readFileSync(
    path.join(repoRoot, "packages/kdoc-renderer/src/styles.css"),
    "utf8",
  );
  const katexRoot = path.join(
    repoRoot,
    "packages/kdoc-renderer/node_modules/katex/dist",
  );
  const server = http.createServer((request, response) => {
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    if (url.pathname === "/host.js") {
      response.writeHead(200, { "Content-Type": "text/javascript" });
      response.end(bundle);
      return;
    }
    if (url.pathname.startsWith("/katex/dist/")) {
      const relative = url.pathname.slice("/katex/dist/".length);
      const target = path.resolve(katexRoot, relative);
      if (
        target.startsWith(katexRoot) &&
        fs.existsSync(target) &&
        fs.statSync(target).isFile()
      ) {
        const extension = path.extname(target);
        const type =
          extension === ".css"
            ? "text/css"
            : extension === ".woff2"
              ? "font/woff2"
              : extension === ".woff"
                ? "font/woff"
                : "application/octet-stream";
        response.writeHead(200, { "Content-Type": type });
        response.end(fs.readFileSync(target));
        return;
      }
    }
    if (url.pathname === "/" || url.pathname === "/index.html") {
      response.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      response.end(
        demoPage(rendererCss, url.searchParams.get("wc") === "only"),
      );
      return;
    }
    response.writeHead(404);
    response.end("not found");
  });
  return new Promise((resolve) => {
    server.listen(fixedPort, "127.0.0.1", () => {
      const addr = server.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      resolve({ server, port });
    });
  });
}

async function main() {
  if (!skipBuild) buildPackages();
  const bundle = await buildBundle();
  const { port } = await startServer(bundle);
  console.log("");
  console.log("KaTeX Shadow DOM 验证入口：");
  console.log(`  对比页（含 Light DOM 参考）： http://127.0.0.1:${port}/`);
  console.log(
    `  零宿主 CSS 自包含页：         http://127.0.0.1:${port}/?wc=only`,
  );
  console.log("");
  console.log(
    "页面顶部与各面板会显示 PASS/FAIL；也可在控制台查看 window.__katexShadowDemo。",
  );
  console.log("Ctrl+C 退出。");
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
