#!/usr/bin/env node
// 传统顶部工具栏（classic）可嵌入编辑器验收台。
//
// 与 scripts/katex-shadow-demo.mjs 同一定位：一条命令启动一个零宿主 CSS 的
// 独立页面，用于随时人工验收 @docfabric/kdoc-editor 的 classic 形态：
//   A. React            <KdocEditor variant="classic" preset="classic-full" />
//   B. Vanilla DOM      mountKdocEditor(...)
//   C. Shadow DOM       <kdoc-editor variant="classic" preset="classic-full">
//
// 页面提供：
//   - 主题：跟随系统 / 浅色 / 深色 / 暗色宿主 + 编辑器强制浅色
//   - 宽度：1180 / 960 / 720 / 560 / 440 / 360，用于验收工具栏断点与溢出菜单
//   - 冲突宿主 CSS：注入传统宿主的全局 button/table/h1 规则
//   - 重置示例内容与实时变更计数
//   - ?wc=only：只保留 Shadow DOM 形态，且不加载任何页面级编辑器 CSS
//
// 用法：
//   node scripts/classic-editor-demo.mjs             # 构建依赖包 + 打包 + 启动本地服务
//   node scripts/classic-editor-demo.mjs --no-build  # 跳过包构建（复用现有 dist）
//   node scripts/classic-editor-demo.mjs --port 4329 # 固定端口（默认随机空闲端口）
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
import { createElement } from "react";
import { createRoot } from "react-dom/client";
import { KdocEditor } from "@docfabric/kdoc-editor";
import { mountKdocEditor } from "@docfabric/kdoc-editor/vanilla";
// Side-effect import registers <kdoc-editor>.
import "@docfabric/kdoc-editor/web-component";

const SAMPLE_HTML = [
  "<h1>产品手册 · 经典模式验收</h1>",
  "<p>这段正文包含 <strong>加粗</strong>、<em>斜体</em>、<u>下划线</u>、<s>删除线</s>、<code>行内代码</code> 与 <a href=\"https://example.com\">外部链接</a>，用于检查顶部工具栏的格式化状态。</p>",
  "<h2>列表与引用</h2>",
  "<ul><li>无序列表条目一</li><li>无序列表条目二<ul><li>嵌套条目</li></ul></li></ul>",
  "<ol><li>有序列表条目一</li><li>有序列表条目二</li></ol>",
  "<blockquote><p>引用块：用于检查引用样式与顶部工具栏中的引用切换。</p></blockquote>",
  "<pre><code class=\"language-js\">const greeting = \"hello kdoc\";\nconsole.log(greeting);</code></pre>",
  "<h2>表格与组件</h2>",
  "<table><tbody><tr><td>单元格 A</td><td>单元格 B</td></tr><tr><td>单元格 C</td><td>单元格 D</td></tr></tbody></table>",
  "<details><summary>折叠块（组件快捷交互）</summary><p>折叠块正文，用于检查组件浮动工具栏。</p></details>",
  "<p><img src=\"data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAFElEQVR4nGP8z8Dwn4GBgYGJAQoAAB0UAwH8x8ZVAAAAAElFTkSuQmCC\" alt=\"示例图片\" width=\"320\" height=\"160\" /></p>",
  "<p>最后一段用于测试选区气泡：选中任意文字后应出现浮动格式工具条。</p>",
].join("");

const params = new URLSearchParams(location.search);
const wcOnly = params.get("wc") === "only";

/** @type {"auto" | "light" | "dark" | "dark-host-light-editor"} */
let themeChoice =
  params.get("theme") === "dark"
    ? "dark"
    : params.get("theme") === "auto"
      ? "auto"
      : params.get("theme") === "light"
        ? "light"
        : "light";
const systemDark = window.matchMedia("(prefers-color-scheme: dark)");
const changes = { react: 0, vanilla: 0, wc: 0 };

function resolvedHostTheme() {
  if (themeChoice === "dark" || themeChoice === "dark-host-light-editor") {
    return "dark";
  }
  if (themeChoice === "auto") return systemDark.matches ? "dark" : "light";
  return "light";
}

function editorTheme() {
  return themeChoice === "dark-host-light-editor" ? "light" : themeChoice;
}

function applyThemeAttributes() {
  const host = resolvedHostTheme();
  document.documentElement.dataset.hostTheme = host;
  document.documentElement.dataset.themeChoice = themeChoice;
  document.querySelectorAll("[data-theme-choice]").forEach((button) => {
    button.setAttribute(
      "aria-pressed",
      button.getAttribute("data-theme-choice") === themeChoice ? "true" : "false",
    );
  });
}

function bump(name) {
  changes[name] += 1;
  const target = document.querySelector('[data-changes="' + name + '"]');
  if (target) target.textContent = String(changes[name]);
}

function markReady(name) {
  const target = document.querySelector('[data-ready="' + name + '"]');
  if (target) {
    target.dataset.state = "ready";
    target.textContent = "已就绪";
  }
}

function setAllChangesLabel() {
  Object.keys(changes).forEach(function (name) {
    const target = document.querySelector('[data-changes="' + name + '"]');
    if (target) target.textContent = String(changes[name]);
  });
}

/* --------------------------------------------------------------- React mount */

const reactHost = document.getElementById("react-host");
let reactHandle = null;
let reactRoot = null;

function renderReact() {
  if (!reactHost || !reactRoot) return;
  reactRoot.render(
    createElement(KdocEditor, {
      ref: function (instance) {
        reactHandle = instance;
        if (instance) markReady("react");
      },
      defaultValue: SAMPLE_HTML,
      valueFormat: "html",
      variant: "classic",
      preset: "classic-full",
      theme: editorTheme(),
      imageSourceMode: "external-allowed",
      ariaLabel: "React 可嵌入经典编辑器正文",
      onValueChange: function () {
        bump("react");
      },
    }),
  );
}

if (!wcOnly && reactHost) {
  reactRoot = createRoot(reactHost);
  renderReact();
}

/* ------------------------------------------------------------- Vanilla mount */

let vanilla = null;
if (!wcOnly) {
  const vanillaHost = document.getElementById("vanilla-host");
  if (vanillaHost) {
    vanilla = mountKdocEditor(vanillaHost, {
      value: SAMPLE_HTML,
      valueFormat: "html",
      variant: "classic",
      preset: "classic-full",
      theme: editorTheme(),
      imageSourceMode: "external-allowed",
      ariaLabel: "Vanilla 可嵌入经典编辑器正文",
      onReady: function () {
        markReady("vanilla");
      },
      onValueChange: function () {
        bump("vanilla");
      },
    });
  }
}

/* -------------------------------------------------------- Web Component mount */

const wcHost = document.getElementById("wc-host");
let wc = null;
if (wcHost) {
  wc = document.createElement("kdoc-editor");
  wc.setAttribute("variant", "classic");
  wc.setAttribute("preset", "classic-full");
  wc.setAttribute("theme", editorTheme());
  wc.setAttribute("image-source-mode", "external-allowed");
  wc.setAttribute("aria-label", "Shadow DOM 可嵌入经典编辑器正文");
  wc.style.display = "block";
  wc.style.width = "100%";
  wc.valueFormat = "html";
  wc.value = SAMPLE_HTML;
  wc.addEventListener("kdoc-ready", function () {
    markReady("wc");
  });
  wc.addEventListener("kdoc-change", function () {
    bump("wc");
  });
  wcHost.appendChild(wc);
}

/* ------------------------------------------------------------ Theme switching */

function applyTheme(choice) {
  themeChoice = choice;
  applyThemeAttributes();
  renderReact();
  if (vanilla) vanilla.update({ theme: editorTheme() });
  if (wc) wc.theme = editorTheme();
}

document.querySelectorAll("[data-theme-choice]").forEach(function (button) {
  button.addEventListener("click", function () {
    const choice = button.getAttribute("data-theme-choice");
    if (
      choice === "auto" ||
      choice === "light" ||
      choice === "dark" ||
      choice === "dark-host-light-editor"
    ) {
      applyTheme(choice);
    }
  });
});

systemDark.addEventListener("change", function () {
  if (themeChoice === "auto") {
    applyThemeAttributes();
    renderReact();
    if (vanilla) vanilla.update({ theme: editorTheme() });
    if (wc) wc.theme = editorTheme();
  }
});

/* ------------------------------------------------------------ Width switching */

function applyWidth(value) {
  document.documentElement.style.setProperty("--demo-width", value);
  document.querySelectorAll("[data-width]").forEach(function (button) {
    button.setAttribute(
      "aria-pressed",
      button.getAttribute("data-width") === value ? "true" : "false",
    );
  });
}

document.querySelectorAll("[data-width]").forEach(function (button) {
  button.addEventListener("click", function () {
    const value = button.getAttribute("data-width");
    if (value) applyWidth(value);
  });
});

/* ----------------------------------------------------------- Hostile CSS toggle */

const hostileStyle = document.getElementById("hostile-style");
const hostileToggle = document.getElementById("hostile-toggle");
if (hostileToggle && hostileStyle) {
  hostileToggle.addEventListener("click", function () {
    const enabled = hostileStyle.getAttribute("media") === "all";
    hostileStyle.setAttribute("media", enabled ? "not all" : "all");
    hostileToggle.setAttribute("aria-pressed", enabled ? "false" : "true");
    hostileToggle.textContent = enabled ? "注入冲突 CSS" : "移除冲突 CSS";
  });
}

/* ------------------------------------------------------------------ Reset all */

document.getElementById("reset-all")?.addEventListener("click", function () {
  if (reactHandle) reactHandle.setValue(SAMPLE_HTML, "html");
  if (vanilla) vanilla.setValue(SAMPLE_HTML, "html");
  if (wc) wc.setValue(SAMPLE_HTML, "html");
  changes.react = 0;
  changes.vanilla = 0;
  changes.wc = 0;
  setAllChangesLabel();
});

/* --------------------------------------------------------------- Debug handle */

window.__classicEditorDemo = {
  get changes() {
    return changes;
  },
  get themeChoice() {
    return themeChoice;
  },
  applyTheme: applyTheme,
  applyWidth: applyWidth,
  reset: function () {
    document.getElementById("reset-all")?.click();
  },
  getReactHtml: function () {
    return reactHandle ? reactHandle.getHtml() : "";
  },
  getVanillaHtml: function () {
    return vanilla ? vanilla.getHtml() : "";
  },
  getWcHtml: function () {
    return wc ? wc.getHtml() : "";
  },
};

applyThemeAttributes();
applyWidth("1180px");
`;

// 与 P2-T137 验收宿主一致的冲突全局 CSS，用于验证编辑器控件不被传统宿主的
// 标签级规则压垮。放在演示页自身样式之后，模拟“后注入”的宿主样式。
const HOST_CONFLICT_CSS = `
* { margin: 0; font-size: 10px; }
table { border: 5px solid red; }
h1, h2, h3 { color: magenta; }
button { background: rgb(255, 165, 0); padding: 14px; border: 3px solid rgb(220, 38, 38); margin: 8px; }
`;

function hostCss() {
  /** @param {string} rel */
  const read = (rel) => fs.readFileSync(path.join(repoRoot, rel), "utf8");
  const rendererCss = read("packages/kdoc-renderer/src/styles.css").replace(
    '@import "katex/dist/katex.min.css";',
    '@import "/katex/dist/katex.min.css";',
  );
  const editorCss = read("packages/kdoc-editor/src/core/styles.css")
    .replace('@import "@docfabric/kdoc-renderer/styles.css";\n', "")
    .replace('@import "./theme.css";\n', "");
  const themeCss = read("packages/kdoc-editor/src/core/theme.css");
  return [rendererCss, themeCss, editorCss].join("\n");
}

/** @param {boolean} wcOnly */
function demoPage(wcOnly) {
  const lightPanes = wcOnly
    ? ""
    : `<section class="demo-pane" id="react-pane">
  <header class="demo-pane-head">
    <strong>React · &lt;KdocEditor variant="classic" preset="classic-full"&gt;</strong>
    <span class="demo-badge" data-ready="react">挂载中</span>
    <span class="demo-muted">变更 <b data-changes="react">0</b> 次</span>
  </header>
  <div class="demo-pane-body" id="react-host"></div>
</section>
<section class="demo-pane" id="vanilla-pane">
  <header class="demo-pane-head">
    <strong>Vanilla · mountKdocEditor(...)</strong>
    <span class="demo-badge" data-ready="vanilla">挂载中</span>
    <span class="demo-muted">变更 <b data-changes="vanilla">0</b> 次</span>
  </header>
  <div class="demo-pane-body" id="vanilla-host"></div>
</section>`;
  const hostCssLink = wcOnly
    ? ""
    : '<link rel="stylesheet" href="/host.css" />';
  const intro = wcOnly
    ? "当前为 <code>?wc=only</code>：页面不加载任何页面级编辑器 CSS，<code>&lt;kdoc-editor&gt;</code> 完全依赖 ShadowRoot 内嵌样式。"
    : "外部宿主零 Tailwind / 零 @docfabric/ui；页面仅提供最小宿主样式。三种接入形态共享同一份示例文档。";
  return `<!doctype html>
<html lang="zh-CN" data-host-theme="light">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>Classic 可嵌入编辑器验收台</title>
${hostCssLink}
<style>
:root {
  color-scheme: light;
  --demo-bg: #f3f4f6;
  --demo-surface: #ffffff;
  --demo-ink: #111827;
  --demo-muted: #6b7280;
  --demo-border: #d1d5db;
  --demo-accent: #4f46e5;
  --demo-width: 1180px;
}
html[data-host-theme="dark"] {
  color-scheme: dark;
  --demo-bg: #0b0f14;
  --demo-surface: #111820;
  --demo-ink: #e5e7eb;
  --demo-muted: #9ca3af;
  --demo-border: #2a3441;
  --demo-accent: #818cf8;
}
body {
  margin: 0;
  background: var(--demo-bg);
  color: var(--demo-ink);
  font-family: system-ui, -apple-system, "Segoe UI", "Noto Sans SC", "PingFang SC", sans-serif;
  font-size: 14px;
  line-height: 1.5;
}
.demo-header {
  max-width: var(--demo-width);
  margin: 0 auto;
  padding: 20px 16px 12px;
}
.demo-header h1 { font-size: 20px; margin: 0 0 6px; color: var(--demo-ink); }
.demo-header p { margin: 4px 0; color: var(--demo-muted); font-size: 13px; }
.demo-controls {
  display: flex;
  flex-wrap: wrap;
  gap: 8px 18px;
  align-items: center;
  margin-top: 12px;
}
.demo-control-group {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  color: var(--demo-muted);
  white-space: nowrap;
}
.demo-btn {
  appearance: none;
  border: 1px solid var(--demo-border);
  background: var(--demo-surface);
  color: var(--demo-ink);
  border-radius: 7px;
  padding: 5px 9px;
  font: inherit;
  font-size: 12px;
  line-height: 1.2;
  cursor: pointer;
}
.demo-btn:hover { border-color: var(--demo-accent); }
.demo-btn[aria-pressed="true"] {
  border-color: var(--demo-accent);
  background: color-mix(in srgb, var(--demo-accent) 14%, var(--demo-surface));
  color: var(--demo-accent);
  font-weight: 600;
}
.demo-main {
  max-width: var(--demo-width);
  margin: 0 auto;
  padding: 8px 16px 32px;
}
.demo-pane {
  border: 1px solid var(--demo-border);
  border-radius: 12px;
  background: var(--demo-surface);
  margin: 0 0 18px;
  overflow: hidden;
}
.demo-pane-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px;
  padding: 9px 14px;
  border-bottom: 1px solid var(--demo-border);
  font-size: 12px;
}
.demo-pane-head strong { font-size: 13px; }
.demo-pane-body { padding: 14px; }
.demo-badge {
  border-radius: 999px;
  padding: 1px 8px;
  background: color-mix(in srgb, var(--demo-muted) 18%, transparent);
  color: var(--demo-muted);
  font-size: 11px;
}
.demo-badge[data-state="ready"] {
  background: #dcfce7;
  color: #166534;
}
.demo-muted { color: var(--demo-muted); font-size: 12px; }
.demo-footer {
  max-width: var(--demo-width);
  margin: 0 auto;
  padding: 0 16px 28px;
  color: var(--demo-muted);
  font-size: 12px;
}
.demo-footer ul { margin: 6px 0 0; padding-left: 18px; }
.demo-footer code { background: color-mix(in srgb, var(--demo-muted) 18%, transparent); border-radius: 4px; padding: 0 4px; }
</style>
<style id="hostile-style" media="not all">${HOST_CONFLICT_CSS}</style>
</head>
<body>
<header class="demo-header">
  <h1>Classic 可嵌入编辑器验收台</h1>
  <p>${intro}</p>
  <div class="demo-controls">
    <span class="demo-control-group">
      主题
      <button class="demo-btn" type="button" data-theme-choice="auto">跟随系统</button>
      <button class="demo-btn" type="button" data-theme-choice="light">浅色</button>
      <button class="demo-btn" type="button" data-theme-choice="dark">深色</button>
      <button class="demo-btn" type="button" data-theme-choice="dark-host-light-editor">暗色宿主 · 强制浅色</button>
    </span>
    <span class="demo-control-group">
      宽度
      <button class="demo-btn" type="button" data-width="1180px">1180</button>
      <button class="demo-btn" type="button" data-width="960px">960</button>
      <button class="demo-btn" type="button" data-width="720px">720</button>
      <button class="demo-btn" type="button" data-width="560px">560</button>
      <button class="demo-btn" type="button" data-width="440px">440</button>
      <button class="demo-btn" type="button" data-width="360px">360</button>
    </span>
    <button class="demo-btn" type="button" id="hostile-toggle" aria-pressed="false">注入冲突 CSS</button>
    <button class="demo-btn" type="button" id="reset-all">重置示例内容</button>
  </div>
</header>
<main class="demo-main">
${lightPanes}
<section class="demo-pane" id="wc-pane">
  <header class="demo-pane-head">
    <strong>Shadow DOM · &lt;kdoc-editor variant="classic" preset="classic-full"&gt;</strong>
    <span class="demo-badge" data-ready="wc">挂载中</span>
    <span class="demo-muted">变更 <b data-changes="wc">0</b> 次</span>
  </header>
  <div class="demo-pane-body" id="wc-host"></div>
</section>
</main>
<footer class="demo-footer">
  <strong>验收要点</strong>
  <ul>
    <li>顶部工具栏：字号/块样式/对齐下拉、颜色与边框面板、插入组件菜单、撤销重做。</li>
    <li>选区气泡：选中正文文字，检查浮动格式条位置与样式。</li>
    <li>表格：插入表格、单元格选区后的浮动工具条与行列导轨。</li>
    <li>主题：切到深色或“暗色宿主 · 强制浅色”，检查工具栏、下拉、面板、弹窗与 Portal。</li>
    <li>宽度：切到 560/440/360，检查工具栏溢出菜单与移动端布局。</li>
    <li>冲突 CSS：开启后检查按钮、标题、表格不被宿主全局规则压垮；Shadow DOM 形态应完全隔离。</li>
    <li>调试：控制台可访问 <code>window.__classicEditorDemo</code>。</li>
  </ul>
</footer>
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
      sourcefile: "classic-editor-demo-entry.ts",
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

/** @param {Uint8Array} bundle */
function startServer(bundle) {
  const katexCss = hostCss();
  const katexRoot = path.join(
    repoRoot,
    "packages/kdoc-renderer/node_modules/katex/dist",
  );
  const server = http.createServer((request, response) => {
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    if (url.pathname === "/host.js") {
      response.writeHead(200, { "Content-Type": "text/javascript" });
      response.end(Buffer.from(bundle));
      return;
    }
    if (url.pathname === "/host.css") {
      response.writeHead(200, { "Content-Type": "text/css; charset=utf-8" });
      response.end(katexCss);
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
      response.end(demoPage(url.searchParams.get("wc") === "only"));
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
  console.log("Classic 可嵌入编辑器验收台：");
  console.log(`  三形态验收页：        http://127.0.0.1:${port}/`);
  console.log(`  Shadow DOM 自包含页： http://127.0.0.1:${port}/?wc=only`);
  console.log(`  深色起始：            http://127.0.0.1:${port}/?theme=dark`);
  console.log("");
  console.log("Ctrl+C 退出。");
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
