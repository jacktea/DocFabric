// P2-T137 独立外部宿主演示页（零 Tailwind / 零 @docfabric/ui）
//
// 该文件由 docs/issues/evidence/P2-T137-acceptance.mjs 用 esbuild 打包后，在
// 真实 Chromium 中以“无 Tailwind、并注入冲突全局 CSS”的静态页面运行：
//   S1：React / Vanilla(mountKdocEditor) / <kdoc-editor> 经典模式三形态
//   S2：整篇 HTML 导入、XSS 剥离、降级告警与导出回填
//   S3：统一 KdocResourceAdapter 三类图片策略
//   S4：React / Vanilla(mountKdocDiff) / <kdoc-diff> 三形态对比
//
// 所有可观测状态挂在 window.__p2t137 上供 Playwright 读取；宿主页本身不依赖
// 任何 DocFabric 管理端代码、Tailwind 或 @docfabric/ui。
import { createElement, useEffect, useRef } from "react";
import { createRoot } from "react-dom/client";
import {
  KdocEditor,
  createExternalUrlResourceAdapter,
  createHostUploadResourceAdapter,
  createInlineBase64ResourceAdapter,
  type KdocEditorHandle,
} from "@docfabric/kdoc-editor";
import {
  htmlToKdoc,
  kdocToHtml,
} from "@docfabric/kdoc-editor/core";
import { mountKdocEditor } from "@docfabric/kdoc-editor/vanilla";
// Side-effect import registers <kdoc-editor>; the named class import below is
// used for typing/instance methods and must not be the only reference.
import "@docfabric/kdoc-editor/web-component";
import {
  KdocEditorElement,
} from "@docfabric/kdoc-editor/web-component";
import { KdocDiffView, type KdocDiffSideInput } from "@docfabric/kdoc-diff";
import { kdocToTiptap } from "@docfabric/kdoc-tiptap";
import { mountKdocDiff } from "@docfabric/kdoc-diff/vanilla";
// Side-effect import registers <kdoc-diff>.
import "@docfabric/kdoc-diff/web-component";
import { KdocDiffElement } from "@docfabric/kdoc-diff/web-component";

type AnyRecord = Record<string, unknown>;
type AnydiffHandle = {
  setViewMode(mode: string): void;
  setFullscreen(open: boolean): void;
  getStats(): unknown;
};
type Handle = {
  getKdoc(): AnyRecord;
  getHtml(): string;
  getValue(): { kdoc: AnyRecord; html: string };
  setValue(input: unknown, format?: string): boolean;
  setHtml(html: string): boolean;
  insertExternalImage(src: string, altText?: string): void;
  insertImage(assetId: string, altText?: string, assetVersion?: number): void;
  focus(): void;
  undo(): void;
  redo(): void;
};

const params = new URLSearchParams(location.search);
const scene = params.get("scene") ?? "s1";
const theme = (params.get("theme") ?? "light") as "light" | "dark";
document.documentElement.dataset.hostTheme = theme;
document.documentElement.dataset.hostScene = scene;

const hostApi: AnyRecord = {
  scene,
  theme,
  ready: false,
  s1: { handles: {}, warnings: {}, events: {} },
  s2: {},
  s3: {},
  s4: { handles: {}, warnings: {} },
};
(window as unknown as { __p2t137: AnyRecord }).__p2t137 = hostApi;

function section(title: string, id: string) {
  const wrapper = document.createElement("section");
  wrapper.id = id;
  wrapper.dataset.hostSection = id;
  wrapper.style.cssText =
    "display:block;box-sizing:border-box;width:100%;max-width:100%;padding:16px;border:1px solid #888;border-radius:8px;background:#fff;color:#111";
  const heading = document.createElement("h2");
  heading.textContent = title;
  heading.style.cssText = "font-size:14px;margin:0 0 8px;color:#111";
  const mount = document.createElement("div");
  mount.className = "host-mount";
  wrapper.append(heading, mount);
  document.getElementById("host")!.append(wrapper);
  return mount;
}

const HOST_CSS = `
.host-section { display:block; box-sizing:border-box; }
.host-mount { display:block; }
#host { display:flex; flex-direction:column; gap:16px; padding:16px; }
`;

const style = document.createElement("style");
style.textContent = HOST_CSS;
document.head.appendChild(style);

/* ------------------------------------------------------------------ S1 data */

const S1_HTML = `
<h1>外部宿主产品手册</h1>
<p>这是一段用于验收经典工具栏的正文，包含 <strong>加粗</strong>、<em>斜体</em> 与 <code>行内代码</code>。</p>
<ul><li>列表条目一</li><li>列表条目二</li></ul>
<table><tbody><tr><td>单元格 A</td><td>单元格 B</td></tr><tr><td>单元格 C</td><td>单元格 D</td></tr></tbody></table>
<details><summary>组件快捷交互（折叠块）</summary><p>折叠块正文，用于验证浮动组件工具栏。</p></details>
<p><img src="data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7" width="160" height="80" alt="组件快捷交互图片" /></p>
`;

const TABLE_ONLY_HTML = `
<p>外层说明段落</p>
<table><tbody><tr><td>表格内文本</td><td>第二列</td></tr></tbody></table>
`;

const TABS_ONLY_HTML = `
<p>标签页之前的段落</p>
<div data-kdoc-block="tabs" data-tabs='[{"id":"tab_one","label":"标签一"},{"id":"tab_two","label":"标签二"}]'>
  <p>标签一正文内容</p>
  <p>标签二正文内容</p>
</div>
`;

/* Tabs are not expressible through HTML import; build KDoc directly. */
function kdocDocument(blocks: AnyRecord[]): AnyRecord {
  return { schema: "kdoc", version: 1, type: "document", content: blocks };
}
function paragraph(id: string, text: string): AnyRecord {
  return {
    type: "paragraph",
    id,
    content: [{ type: "text", text }],
  };
}
function heading(id: string, level: number, text: string): AnyRecord {
  return {
    type: "heading",
    id,
    attrs: { level },
    content: [{ type: "text", text }],
  };
}
const TABS_KDOC = kdocDocument([
  paragraph("s1_tabs_intro", "标签页之前的段落"),
  {
    type: "tabs",
    id: "s1_tabs",
    content: [
      {
        type: "tab",
        id: "tab_one",
        attrs: { label: "标签一" },
        content: [paragraph("s1_tab_p1", "标签一正文内容")],
      },
      {
        type: "tab",
        id: "tab_two",
        attrs: { label: "标签二" },
        content: [paragraph("s1_tab_p2", "标签二正文内容")],
      },
    ],
  },
]);
const DEPTH3_KDOC = kdocDocument([
  paragraph("s1_depth_intro", "深度嵌套前的段落"),
  {
    type: "callout",
    id: "s1_callout",
    attrs: { kind: "info" },
    content: [
      {
        type: "details",
        id: "s1_details",
        attrs: { summary: "第二层" },
        content: [
          {
            type: "tabs",
            id: "s1_tabs_deep",
            content: [
              {
                type: "tab",
                id: "deep_tab",
                attrs: { label: "第三层" },
                content: [paragraph("s1_deep_p", "深度三正文")],
              },
              {
                type: "tab",
                id: "deep_tab2",
                attrs: { label: "第三层二" },
                content: [paragraph("s1_deep_p2", "深度三正文二")],
              },
            ],
          },
        ],
      },
    ],
  },
]);

function deepQuery(root: ParentNode, selector: string): Element | null {
  const direct = root.querySelector(selector);
  if (direct) return direct;
  const hosts = Array.from(root.querySelectorAll("*")).filter(
    (el) => (el as HTMLElement).shadowRoot,
  );
  for (const host of hosts) {
    const found = deepQuery((host as HTMLElement).shadowRoot!, selector);
    if (found) return found;
  }
  return null;
}

function selectText(sectionId: string, selector: string, start = 0, end = 6) {
  const root = document.querySelector<HTMLElement>(`#${sectionId}`)!;
  const el = deepQuery(root, selector);
  if (!el) throw new Error(`selectText: ${selector} not found in #${sectionId}`);
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  const textNode = walker.nextNode();
  if (!textNode || textNode.nodeType !== Node.TEXT_NODE) {
    throw new Error(`selectText: ${selector} has no text node`);
  }
  const max = textNode.nodeValue?.length ?? 0;
  const range = document.createRange();
  range.setStart(textNode, Math.min(start, max));
  range.setEnd(textNode, Math.min(end, max));
  const selection = document.getSelection()!;
  selection.removeAllRanges();
  selection.addRange(range);
  document.dispatchEvent(new Event("selectionchange"));
}

function registerSectionApi(name: string, handle: Handle, events: AnyRecord) {
  const s1 = hostApi.s1 as AnyRecord;
  (s1.handles as AnyRecord)[name] = handle;
  (s1.warnings as AnyRecord)[name] = [];
  (s1.events as AnyRecord)[name] = events;
  return {
    setValue: (html: string) => handle.setValue(html, "html"),
    setKdoc: (doc: unknown) => handle.setValue(doc, "kdoc"),
    getKdoc: () => handle.getKdoc(),
    getHtml: () => handle.getHtml(),
    getValue: () => handle.getValue(),
    selectText: (selector: string, start?: number, end?: number) =>
      selectText(`section-${name}`, selector, start, end),
    focus: () => handle.focus(),
  };
}

/* ----------------------------------------------------------- S1 React mount */

function S1ReactSection({
  name,
  preset,
  onReady,
}: {
  name: string;
  preset: "classic-standard" | "classic-full";
  onReady: (handle: Handle, warnings: AnyRecord[]) => void;
}) {
  const ref = useRef<KdocEditorHandle | null>(null);
  const warnings = useRef<AnyRecord[]>([]);
  useEffect(() => {
    if (ref.current) onReady(ref.current as unknown as Handle, warnings.current);
  }, [onReady]);
  return createElement(KdocEditor, {
    ref,
    defaultValue: S1_HTML,
    valueFormat: "html",
    variant: "classic",
    preset,
    theme,
    imageSourceMode: "external-allowed",
    ariaLabel: `${name} 正文`,
    onImportWarnings: (items: AnyRecord[]) => warnings.current.push(...items),
  });
}

function mountS1React(name: string, preset: "classic-standard" | "classic-full") {
  const mount = section(
    `React · ${preset}（${name}）`,
    `section-${name}`,
  );
  const root = createRoot(mount);
  root.render(
    createElement(S1ReactSection, {
      name,
      preset,
      onReady: (handle, warnings) => {
        registerSectionApi(name, handle, { warnings });
      },
    }),
  );
}

/* --------------------------------------------------------- S2/S3/S4 helpers */

function mountVanilla(
  name: string,
  options: AnyRecord,
  onReady?: (handle: Handle) => void,
) {
  const mount = section(name, `section-${name}`);
  const instance = mountKdocEditor(mount, {
    theme,
    variant: "classic",
    preset: "classic-full",
    ...options,
  });
  const handle = instance as unknown as Handle;
  onReady?.(handle);
  return handle;
}

/* ------------------------------------------------------------------- S3 data */

const PNG_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAFElEQVR4nGP8z8Dwn4GBgYGJAQoAAB0UAwH8x8ZVAAAAAElFTkSuQmCC";

function pngFile(name = "probe.png"): File {
  const binary = atob(PNG_BASE64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return new File([bytes], name, { type: "image/png" });
}

const externalAdapter = createExternalUrlResourceAdapter();
const base64Adapter = createInlineBase64ResourceAdapter({ maxBytes: 4096 });
const hostUploads: AnyRecord[] = [];
const hostAdapter = createHostUploadResourceAdapter({
  imageSourceMode: "external-allowed",
  async upload(file) {
    hostUploads.push({ name: file.name, type: file.type, size: file.size });
    return {
      assetId: "asset-host-upload-1",
      assetVersion: 7,
      src: "https://cdn.example.com/asset-host-upload-1.png",
      mediaType: "image/png",
    };
  },
  async resolveImageAsset(ref) {
    return {
      status: "ready",
      src: `https://cdn.example.com/${ref.assetId}-v${ref.assetVersion ?? 1}.png`,
      altText: ref.altText ?? "宿主图片",
      mediaType: "image/png",
    };
  },
  async importExternalImage(input) {
    hostUploads.push({ importedUrl: input.url });
    return {
      assetId: "asset-host-import-1",
      assetVersion: 1,
      mediaType: "image/png",
    };
  },
});

/* ------------------------------------------------ S4 diff data (KDoc + HTML) */

const DIFF_V1_KDOC = kdocDocument([
  heading("s4_h1", 1, "发布指南"),
  paragraph("s4_p1", "安装步骤说明"),
  heading("s4_h2a", 2, "准备工作"),
  paragraph("s4_pre1", "确认网络与依赖可用。"),
  paragraph("s4_pre2", "准备目标环境与访问凭证。"),
  paragraph("s4_pre3", "记录当前版本以便回滚。"),
  {
    type: "bulletList",
    id: "s4_list",
    content: [
      {
        type: "listItem",
        id: "s4_li1",
        content: [paragraph("s4_li1_p", "准备环境")],
      },
      {
        type: "listItem",
        id: "s4_li2",
        content: [paragraph("s4_li2_p", "执行安装")],
      },
    ],
  },
  {
    type: "table",
    id: "s4_table",
    content: [
      {
        type: "tableRow",
        id: "s4_tr1",
        content: [
          { type: "tableCell", id: "s4_c1", content: [paragraph("s4_c1_p", "参数")] },
          { type: "tableCell", id: "s4_c2", content: [paragraph("s4_c2_p", "默认值")] },
        ],
      },
      {
        type: "tableRow",
        id: "s4_tr2",
        content: [
          { type: "tableCell", id: "s4_c3", content: [paragraph("s4_c3_p", "端口")] },
          { type: "tableCell", id: "s4_c4", content: [paragraph("s4_c4_p", "8080")] },
        ],
      },
    ],
  },
  {
    type: "details",
    id: "s4_details",
    attrs: { summary: "更多信息" },
    content: [paragraph("s4_det_p", "旧版补充说明")],
  },
  {
    type: "codeBlock",
    id: "s4_code",
    attrs: { language: "ts" },
    content: [{ type: "text", text: "const port = 8080;" }],
  },
  {
    type: "image",
    id: "s4_img",
    attrs: {
      src: "https://cdn.example.com/s4-diagram.png",
      altText: "架构示意图",
      width: 480,
    },
  },
  heading("s4_h2", 2, "更新记录"),
  paragraph("s4_new_p", "暂无更新记录"),
  paragraph("s4_after1", "后续计划与兼容性说明。"),
  paragraph("s4_after2", "已知问题与限制说明。"),
  paragraph("s4_after3", "反馈渠道与支持方式。"),
]);

const DIFF_V2_KDOC = kdocDocument([
  heading("s4_h1", 1, "发布指南"),
  paragraph("s4_p1", "安装步骤与校验说明"),
  heading("s4_h2a", 2, "准备工作"),
  paragraph("s4_pre1", "确认网络与依赖可用。"),
  paragraph("s4_pre2", "准备目标环境与访问凭证。"),
  paragraph("s4_pre3", "记录当前版本以便回滚。"),
  {
    type: "bulletList",
    id: "s4_list",
    content: [
      {
        type: "listItem",
        id: "s4_li1",
        content: [paragraph("s4_li1_p", "准备环境与依赖")],
      },
      {
        type: "listItem",
        id: "s4_li2",
        content: [paragraph("s4_li2_p", "执行安装并校验")],
      },
    ],
  },
  {
    type: "table",
    id: "s4_table",
    content: [
      {
        type: "tableRow",
        id: "s4_tr1",
        content: [
          { type: "tableCell", id: "s4_c1", content: [paragraph("s4_c1_p", "参数")] },
          { type: "tableCell", id: "s4_c2", content: [paragraph("s4_c2_p", "默认值")] },
        ],
      },
      {
        type: "tableRow",
        id: "s4_tr2",
        content: [
          { type: "tableCell", id: "s4_c3", content: [paragraph("s4_c3_p", "端口")] },
          { type: "tableCell", id: "s4_c4", content: [paragraph("s4_c4_p", "9090")] },
        ],
      },
    ],
  },
  {
    type: "details",
    id: "s4_details",
    attrs: { summary: "更多信息（更新）" },
    content: [paragraph("s4_det_p", "新版补充说明与迁移提示")],
  },
  {
    type: "codeBlock",
    id: "s4_code",
    attrs: { language: "ts" },
    content: [{ type: "text", text: "const port = 9090;" }],
  },
  {
    type: "image",
    id: "s4_img",
    attrs: {
      src: "https://cdn.example.com/s4-diagram-v2.png",
      altText: "架构示意图（更新）",
      width: 640,
    },
  },
  heading("s4_h2", 2, "更新记录"),
  paragraph("s4_new_p", "新增版本更新与迁移说明"),
  paragraph("s4_after1", "后续计划与兼容性说明。"),
  paragraph("s4_after2", "已知问题与限制说明。"),
  paragraph("s4_after3", "反馈渠道与支持方式。"),
]);

const DIFF_V1_HTML = `
<h1>站内公告</h1>
<p>通用说明一</p>
<p>通用说明二</p>
<p>通用说明三</p>
<h2>变更摘要</h2>
<p>旧版公告正文</p>
<ul><li>旧列表一</li><li>旧列表二</li></ul>
<table><tbody><tr><td>字段</td><td>值</td></tr><tr><td>模式</td><td>strict</td></tr></tbody></table>
<h2>历史记录</h2>
<details><summary>历史说明</summary><p>旧折叠内容</p><script>alert("v1")</script></details>
<pre><code class="language-js">let mode = "strict";</code></pre>
<img src="https://cdn.example.com/announcement.png" alt="公告图" />
`;
const DIFF_V2_HTML = `
<h1>站内公告</h1>
<p>通用说明一</p>
<p>通用说明二</p>
<p>通用说明三</p>
<h2>变更摘要</h2>
<p>新版公告正文（已修订）</p>
<ul><li>新列表一</li><li>旧列表二</li></ul>
<table><tbody><tr><td>字段</td><td>值</td></tr><tr><td>模式</td><td>relaxed</td></tr></tbody></table>
<h2>历史记录</h2>
<details><summary>历史说明</summary><p>新折叠内容</p><iframe src="javascript:alert('v2')"></iframe></details>
<pre><code class="language-js">let mode = "relaxed";</code></pre>
<img src="data:image/png;base64,${PNG_BASE64}" alt="内联公告图" />
`;

/* ---------------------------------------------------------------- S1 layout */

const BLOCK_FIRST_TABLE_MATH_DOC = kdocDocument([
  {
    type: "table",
    id: "s1_blk_first_table",
    content: [
      {
        type: "tableRow",
        id: "s1_blk_tr1",
        content: [
          {
            type: "tableCell",
            id: "s1_blk_td1",
            content: [paragraph("s1_blk_td1_p", "首块首列单元格")],
          },
          {
            type: "tableCell",
            id: "s1_blk_td2",
            content: [paragraph("s1_blk_td2_p", "首块次列单元格")],
          },
        ],
      },
      {
        type: "tableRow",
        id: "s1_blk_tr2",
        content: [
          {
            type: "tableCell",
            id: "s1_blk_td3",
            content: [paragraph("s1_blk_td3_p", "第二行首列")],
          },
          {
            type: "tableCell",
            id: "s1_blk_td4",
            content: [paragraph("s1_blk_td4_p", "第二行次列")],
          },
        ],
      },
    ],
  },
  heading("s1_blk_h2", 2, "独立块式章节与数学公式"),
  {
    type: "paragraph",
    id: "s1_blk_math_p",
    content: [
      { type: "text", text: "行内公式示例：" },
      { type: "inlineMath", attrs: { latex: "E = mc^2" } },
      { type: "text", text: "，支持块级与行内 KaTeX 渲染。" },
    ],
  },
  {
    type: "mathBlock",
    id: "s1_blk_math_block",
    attrs: {
      latex: "\\int_0^1 x^2 \\, dx = \\frac{1}{3}",
      align: "center",
    },
  },
  paragraph("s1_blk_ai_p", "用于验证独立 block 形态 AI 写作面板与控件视觉边界。"),
]);

const mockAiAssistant = {
  enabled: true,
  locale: "zh-CN",
  knowledgeAssistantEnabled: false,
  async stream(
    _req: AnyRecord,
    handlers: {
      onDelta: (t: string) => void;
      onKdocPreview: (doc: AnyRecord) => void;
      onDone: (meta?: AnyRecord) => void;
    },
  ) {
    handlers.onDelta("正在生成预览…");
    handlers.onKdocPreview(
      kdocDocument([paragraph("s1_ai_preview_p", "AI 改写预览结果")]),
    );
    handlers.onDone({
      finishReason: "stop",
      contextMeta: { knowledgeRequested: false, knowledgeAvailable: false },
    });
  },
};

function renderS1() {
  mountS1React("react-standard", "classic-standard");
  mountS1React("react-full", "classic-full");

  const blockReactMount = section(
    "React · 独立 block 形态（首块表格 + ToC + KaTeX + AI）",
    "section-block-react",
  );
  createRoot(blockReactMount).render(
    createElement(KdocEditor, {
      ref: (instance: unknown) => {
        if (instance) registerSectionApi("block-react", instance as Handle, {});
      },
      variant: "block",
      theme,
      chrome: { toc: true },
      aiAssistant: mockAiAssistant as never,
      imageSourceMode: "external-allowed",
      valueFormat: "kdoc",
      defaultValue: BLOCK_FIRST_TABLE_MATH_DOC,
      ariaLabel: "独立 block React 正文",
    }),
  );

  const blockVanilla = mountVanilla("block-vanilla", {
    variant: "block",
    theme,
    valueFormat: "kdoc",
    value: BLOCK_FIRST_TABLE_MATH_DOC,
    imageSourceMode: "external-allowed",
    ariaLabel: "独立 block Vanilla 正文",
  });
  registerSectionApi("block-vanilla", blockVanilla, {});

  const blockWcMount = section(
    "Web Component · 独立 block Shadow DOM（首块表格 + KaTeX）",
    "section-block-wc",
  );
  const blockWc = document.createElement("kdoc-editor") as KdocEditorElement;
  blockWc.setAttribute("variant", "block");
  blockWc.setAttribute("theme", theme);
  blockWc.setAttribute("image-source-mode", "external-allowed");
  blockWc.setAttribute("aria-label", "独立 block WC 正文");
  blockWc.style.cssText = "display:block;width:100%";
  blockWcMount.appendChild(blockWc);
  (blockWc as unknown as AnyRecord).valueFormat = "kdoc";
  (blockWc as unknown as AnyRecord).value = BLOCK_FIRST_TABLE_MATH_DOC;
  registerSectionApi("block-wc", blockWc as unknown as Handle, {});

  const blockReadonlyMount = section(
    "React · 独立 block 只读预览（零轨道留白）",
    "section-block-readonly",
  );
  createRoot(blockReadonlyMount).render(
    createElement(KdocEditor, {
      ref: (instance: unknown) => {
        if (instance) {
          registerSectionApi("block-readonly", instance as Handle, {});
        }
      },
      variant: "block",
      editable: false,
      mode: "preview",
      theme,
      imageSourceMode: "external-allowed",
      valueFormat: "kdoc",
      defaultValue: BLOCK_FIRST_TABLE_MATH_DOC,
      ariaLabel: "独立 block 只读正文",
    }),
  );

  const lightDomDarkMount = section(
    "React · Light DOM 显式 dark 主题（浮层/取色器 Portal 闭环）",
    "section-lightdom-dark",
  );
  createRoot(lightDomDarkMount).render(
    createElement(KdocEditor, {
      ref: (instance: unknown) => {
        if (instance) registerSectionApi("lightdom-dark", instance as Handle, {});
      },
      variant: "classic",
      preset: "classic-full",
      theme: "dark",
      imageSourceMode: "external-allowed",
      valueFormat: "html",
      defaultValue:
        "<p>暗色浮层探测段落</p><table><tbody><tr><td>暗色格1</td><td>暗色格2</td></tr></tbody></table>",
      ariaLabel: "Light DOM 暗色主题正文",
    }),
  );

  const darkHostWrapperMount = section(
    "React · 暗黑宿主内显式 light 复位",
    "section-darkhost-explicit-light",
  );
  const darkHostBox = document.createElement("div");
  darkHostBox.className = "dark";
  darkHostBox.setAttribute("data-console-appearance", "dark");
  darkHostBox.setAttribute("data-mode", "dark");
  darkHostBox.style.cssText =
    "background:#0b0f0d;color:#f1f5f9;padding:12px;border-radius:8px;" +
    "--console-surface:#0b0f0d;--console-ink:#f1f5f9;--console-sidebar:#111714;--console-canvas:#0b0f0d;";
  darkHostWrapperMount.appendChild(darkHostBox);
  createRoot(darkHostBox).render(
    createElement(KdocEditor, {
      ref: (instance: unknown) => {
        if (instance) {
          registerSectionApi("darkhost-explicit-light", instance as Handle, {});
        }
      },
      variant: "classic",
      preset: "classic-standard",
      theme: "light",
      imageSourceMode: "external-allowed",
      valueFormat: "html",
      defaultValue: "<p>暗黑宿主强制浅色段落</p>",
      ariaLabel: "暗黑宿主浅色正文",
    }),
  );

  const vanillaWarnings: AnyRecord[] = [];
  const vanilla = mountVanilla("vanilla", {
    value: S1_HTML,
    valueFormat: "html",
    imageSourceMode: "external-allowed",
    ariaLabel: "vanilla 正文",
    onImportWarnings: (items: AnyRecord[]) => vanillaWarnings.push(...items),
  });
  registerSectionApi("vanilla", vanilla, { warnings: vanillaWarnings });

  const mount = section("Web Component · <kdoc-editor> Shadow DOM", "section-wc");
  const wc = document.createElement("kdoc-editor") as KdocEditorElement;
  wc.setAttribute("variant", "classic");
  wc.setAttribute("preset", "classic-full");
  wc.setAttribute("theme", theme);
  wc.setAttribute("image-source-mode", "external-allowed");
  wc.setAttribute("aria-label", "wc 正文");
  wc.style.cssText = "display:block;width:100%";
  mount.appendChild(wc);
  const wcEvents: AnyRecord = { ready: false, changes: 0, warnings: [] };
  wc.addEventListener("kdoc-ready", () => {
    wcEvents.ready = true;
  });
  wc.addEventListener("kdoc-change", () => {
    wcEvents.changes = (wcEvents.changes as number) + 1;
  });
  wc.addEventListener("kdoc-import-warnings", (event) => {
    const detail = (event as CustomEvent).detail as AnyRecord;
    (wcEvents.warnings as AnyRecord[]).push(...(detail.warnings as AnyRecord[]));
  });
  (wc as unknown as AnyRecord).value = S1_HTML;
  (wc as unknown as AnyRecord).valueFormat = "html";
  const wcHandle = wc as unknown as Handle;
  registerSectionApi("wc", wcHandle, wcEvents);

  const isolateMount = section(
    "Web Component Shadow DOM 样式隔离探针",
    "section-wc-isolation",
  );
  const probe = document.createElement("kdoc-editor") as KdocEditorElement;
  probe.setAttribute("variant", "classic");
  probe.setAttribute("theme", theme);
  probe.setAttribute("readonly", "");
  probe.style.cssText = "display:block;width:100%";
  isolateMount.appendChild(probe);
  (probe as unknown as AnyRecord).value =
    "<h1>隔离标题</h1><p>隔离段落</p><table><tbody><tr><td>隔离单元格</td></tr></tbody></table>";
  (probe as unknown as AnyRecord).valueFormat = "html";
  (hostApi.s1 as AnyRecord).isolateProbe = probe;
  Object.assign(hostApi.s1 as AnyRecord, {
    setValue: (name: string, input: unknown, format?: string) => {
      const handle = ((hostApi.s1 as AnyRecord).handles as AnyRecord)[
        name
      ] as Handle | undefined;
      if (!handle) throw new Error(`unknown S1 section ${name}`);
      return handle.setValue(input, format);
    },
    getKdoc: (name: string) => {
      const handle = ((hostApi.s1 as AnyRecord).handles as AnyRecord)[
        name
      ] as Handle | undefined;
      if (!handle) throw new Error(`unknown S1 section ${name}`);
      return handle.getKdoc();
    },
    getHtml: (name: string) => {
      const handle = ((hostApi.s1 as AnyRecord).handles as AnyRecord)[
        name
      ] as Handle | undefined;
      if (!handle) throw new Error(`unknown S1 section ${name}`);
      return handle.getHtml();
    },
    selectText: (
      name: string,
      selector: string,
      start?: number,
      end?: number,
    ) => selectText(`section-${name}`, selector, start, end),
    tableDoc: kdocDocument([
      {
        type: "table",
        id: "s1_table_nest",
        content: [
          {
            type: "tableRow",
            id: "s1_tr_nest",
            content: [
              {
                type: "tableCell",
                id: "s1_td_nest",
                content: [paragraph("s1_td_p", "表格单元格文本")],
              },
              {
                type: "tableCell",
                id: "s1_td_nest2",
                content: [paragraph("s1_td_p2", "表格第二列")],
              },
            ],
          },
        ],
      },
    ]),
    tabsDoc: TABS_KDOC,
    depth3Doc: DEPTH3_KDOC,
    isolationProbe: () => {
      const probe = (hostApi.s1 as AnyRecord).isolateProbe as KdocEditorElement;
      const root = probe.shadowRoot!;
      const h1 = root.querySelector("h1");
      const td = root.querySelector("td");
      const styleEl = root.querySelector(
        "style[data-kdoc-editor-shadow-style]",
      );
      const editable = root.querySelector<HTMLElement>(
        ".tiptap.kdoc-body",
      );
      return {
        shadow: Boolean(root),
        styleInjected: Boolean(styleEl),
        contenteditable: editable?.getAttribute("contenteditable") ?? null,
        h1FontSize: h1 ? getComputedStyle(h1).fontSize : null,
        h1MarginTop: h1 ? getComputedStyle(h1).marginTop : null,
        tdBorderTopWidth: td ? getComputedStyle(td).borderTopWidth : null,
        portalContainer: Boolean(
          root.querySelector("[data-kdoc-editor-portals]"),
        ),
      };
    },
  });
}

/* ---------------------------------------------------------------- S2 layout */

function renderS2() {
  const mount = section("HTML 导入与 XSS 防线下独立宿主编", "section-s2");
  const warnings: AnyRecord[] = [];
  const editor = mountKdocEditor(mount, {
    valueFormat: "html",
    theme,
    variant: "classic",
    preset: "classic-full",
    imageSourceMode: "asset-only",
    ariaLabel: "S2 正文",
    onImportWarnings: (items: AnyRecord[]) => warnings.push(...items),
  });
  const malicious = `
<h1 onclick="alert('h1')">导入标题</h1>
<p>安全段落 <strong>加粗</strong> <a href="javascript:alert('link')">恶意链接</a></p>
<script>alert("script")</script>
<iframe src="javascript:alert('iframe')"></iframe>
<form action="javascript:alert('form')"><input name="x" /></form>
<ul><li>列表一</li><li>列表二</li></ul>
<table><tbody><tr><td colspan="2" style="background-color:#ffee00;position:fixed;color:red">单元格</td></tr></tbody></table>
<p style="position:fixed;top:0;color:#123456">带不支持样式段落</p>
<img src="javascript:alert('img')" onerror="alert('img')" alt="危险图片" />
<img src="https://cdn.example.com/legit.png" alt="外链图片" />
`;
  (editor as unknown as Handle).setHtml(malicious);

  const direct = htmlToKdoc(malicious, { imageSourceMode: "asset-only" });
  const exported = kdocToHtml(direct.document);
  const roundtrip = htmlToKdoc(exported, { imageSourceMode: "asset-only" });

  Object.assign(hostApi.s2 as AnyRecord, {
    warnings,
    getValue: () => (editor as unknown as Handle).getValue(),
    setHtml: (html: string) => (editor as unknown as Handle).setHtml(html),
    direct: {
      document: direct.document,
      warnings: direct.warnings,
      exported,
      roundtrip: {
        document: roundtrip.document,
        warnings: roundtrip.warnings,
      },
    },
  });
}

/* ---------------------------------------------------------------- S3 layout */

function renderS3() {
  const editorMount = section(
    "外部 URL 策略编辑器（external-allowed）",
    "section-s3-editor",
  );
  const externalEditor = mountKdocEditor(editorMount, {
    value: "<p>用于插入外部图片的宿主段落。</p>",
    valueFormat: "html",
    theme,
    variant: "classic",
    preset: "classic-full",
    imageSourceMode: "external-allowed",
    resourceAdapter: externalAdapter,
    ariaLabel: "S3 外部图片正文",
  });

  const uploadMount = section(
    "宿主上传策略编辑器（uploadImage → assetId）",
    "section-s3-upload",
  );
  const uploadEditor = mountKdocEditor(uploadMount, {
    value: "<p>宿主上传探测段落。</p>",
    valueFormat: "html",
    theme,
    variant: "classic",
    preset: "classic-full",
    imageSourceMode: "asset-only",
    uploadImage: async (file: File) => {
      const uploaded = await hostAdapter.uploadImage!(file, { purpose: "image" });
      return uploaded as {
        assetId: string;
        assetVersion: number;
        mediaType?: string;
      };
    },
    importExternalImage: async (input: { url: string; altText?: string }) => {
      const imported = await hostAdapter.importExternalImage!(input);
      return imported as {
        assetId: string;
        assetVersion: number;
        mediaType?: string;
      };
    },
    ariaLabel: "S3 宿主上传正文",
  });

  const base64Mount = section(
    "Base64 内联策略编辑器（data:image/*）",
    "section-s3-base64",
  );
  const base64Editor = mountKdocEditor(base64Mount, {
    value: "<p>Base64 内联探测段落。</p>",
    valueFormat: "html",
    theme,
    variant: "classic",
    preset: "classic-full",
    imageSourceMode: "external-allowed",
    resourceAdapter: base64Adapter,
    ariaLabel: "S3 Base64 正文",
  });

  Object.assign(hostApi.s3 as AnyRecord, {
    externalEditor,
    uploadEditor,
    base64Editor,
    externalAdapter,
    base64Adapter,
    hostAdapter,
    hostUploads,
    insertExternal: (src: string, altText?: string) =>
      (externalEditor as unknown as Handle).insertExternalImage(src, altText),
    insertHostImage: () =>
      (uploadEditor as unknown as Handle).insertImage(
        "asset-host-upload-1",
        "宿主图片",
        7,
      ),
    getExternalKdoc: () => (externalEditor as unknown as Handle).getKdoc(),
    getUploadKdoc: () => (uploadEditor as unknown as Handle).getKdoc(),
    getBase64Kdoc: () => (base64Editor as unknown as Handle).getKdoc(),
    async insertBase64File(file: File) {
      const uploaded = await base64Adapter.uploadImage!(file, {
        purpose: "image",
      });
      const src = (uploaded as { src?: string }).src;
      if (!src) throw new Error("base64 adapter returned no src");
      (base64Editor as unknown as Handle).insertExternalImage(
        src,
        "Base64 内联图",
      );
      return src;
    },
    async probeExternal(src: string) {
      return await externalAdapter.resolveImage({ src });
    },
    async probeUpload(file: File) {
      try {
        return {
          ok: true,
          value: await hostAdapter.uploadImage!(file, { purpose: "image" }),
        };
      } catch (error) {
        return { ok: false, error: String(error) };
      }
    },
    async probeBase64Upload(file: File) {
      try {
        return {
          ok: true,
          value: await base64Adapter.uploadImage!(file, { purpose: "image" }),
        };
      } catch (error) {
        return { ok: false, error: String(error) };
      }
    },
    async probeBase64Resolve(src: string) {
      return await base64Adapter.resolveImage({ src });
    },
    probeHtml(html: string) {
      return htmlToKdoc(html, { imageSourceMode: "external-allowed" });
    },
    makePng: (name?: string) => pngFile(name),
    makeOversize: () =>
      new File([new Uint8Array(4097).fill(7)], "oversize.png", {
        type: "image/png",
      }),
    makeSvg: () =>
      new File(
        ['<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'],
        "danger.svg",
        { type: "image/svg+xml" },
      ),
    PNG_BASE64,
  });
}

/* ---------------------------------------------------------------- S4 layout */

function diffSides(format: "kdoc" | "html"): {
  left: KdocDiffSideInput;
  right: KdocDiffSideInput;
} {
  if (format === "kdoc") {
    return {
      left: { label: "版本 A（KDoc）", format: "kdoc", content: DIFF_V1_KDOC },
      right: { label: "版本 B（KDoc）", format: "kdoc", content: DIFF_V2_KDOC },
    };
  }
  return {
    left: { label: "版本 A（HTML）", format: "html", content: DIFF_V1_HTML },
    right: { label: "版本 B（HTML）", format: "html", content: DIFF_V2_HTML },
  };
}

function renderS4() {
  const s4 = hostApi.s4 as AnyRecord;
  const warnings = s4.warnings as AnyRecord;
  const handles = s4.handles as AnyRecord;
  const onlyForm = params.get("form");
  const enabled = (form: string) => !onlyForm || onlyForm === form;

  if (enabled("react")) {
    const reactMount = section("React · KdocDiffView", "section-s4-react");
    const reactWarnings: AnyRecord[] = [];
    warnings.react = reactWarnings;
    createRoot(reactMount).render(
      createElement(KdocDiffView, {
        left: diffSides("kdoc").left,
        right: diffSides("kdoc").right,
        theme,
        defaultViewMode: "unified",
        imageSourceMode: "external-allowed",
        resourceAdapter: base64Adapter,
        locale: "zh-CN",
        onImportWarnings: (side: string, items: AnyRecord[]) =>
          reactWarnings.push({ side, items }),
      }),
    );
  }

  if (enabled("vanilla")) {
    const vanillaMount = section(
      "Vanilla · mountKdocDiff（HTML 输入）",
      "section-s4-vanilla",
    );
    const vanillaWarnings: AnyRecord[] = [];
    warnings.vanilla = vanillaWarnings;
    handles.vanilla = mountKdocDiff(vanillaMount, {
      ...diffSides("html"),
      theme,
      defaultViewMode: "unified",
      imageSourceMode: "external-allowed",
      resourceAdapter: base64Adapter,
      locale: "zh-CN",
      onImportWarnings: (side, items) =>
        vanillaWarnings.push({ side, items }),
    });
  }

  if (enabled("wc")) {
    const wcMount = section(
      "Web Component · <kdoc-diff> Shadow DOM",
      "section-s4-wc",
    );
    const wc = document.createElement("kdoc-diff") as KdocDiffElement;
    wc.setAttribute("theme", theme);
    wc.setAttribute("image-source-mode", "external-allowed");
    wc.setAttribute("locale", "zh-CN");
    wc.style.cssText = "display:block;width:100%";
    wcMount.appendChild(wc);
    const wcWarnings: AnyRecord[] = [];
    warnings.wc = wcWarnings;
    wc.addEventListener("kdoc-diff-import-warnings", (event) => {
      const detail = (event as CustomEvent).detail as AnyRecord;
      wcWarnings.push(detail);
    });
    (wc as unknown as AnyRecord).left = {
      label: "版本 A（WC HTML）",
      format: "html",
      content: DIFF_V1_HTML,
    };
    (wc as unknown as AnyRecord).right = {
      label: "版本 B（WC HTML）",
      format: "html",
      content: DIFF_V2_HTML,
    };
    (wc as unknown as AnyRecord).resourceAdapter = base64Adapter;
    handles.wc = wc;
  }

  Object.assign(s4, {
    diffDocs: {
      v1Conversion: (() => {
        const converted = kdocToTiptap(DIFF_V1_KDOC as never);
        return converted.ok
          ? {
              ok: true,
              count: converted.value.content?.length ?? 0,
              types: converted.value.content?.map((b) => b.type),
            }
          : { ok: false, issues: converted.issues };
      })(),
      v1Count: DIFF_V1_KDOC.content.length,
      v2Count: DIFF_V2_KDOC.content.length,
      v1Types: DIFF_V1_KDOC.content.map((b) => `${b.type}:${b.id}`),
      v2Types: DIFF_V2_KDOC.content.map((b) => `${b.type}:${b.id}`),
    },
    setViewMode: (form: string, mode: string) => {
      if (form === "vanilla") (handles.vanilla as AnydiffHandle).setViewMode(mode);
      if (form === "wc") (handles.wc as KdocDiffElement).setViewMode?.(mode);
    },
    setFullscreen: (form: string, open: boolean) => {
      if (form === "vanilla") (handles.vanilla as AnydiffHandle).setFullscreen(open);
      if (form === "wc") (handles.wc as KdocDiffElement).setFullscreen?.(open);
    },
    getStats: (form: string) => {
      if (form === "vanilla") return (handles.vanilla as AnydiffHandle).getStats();
      if (form === "wc") return (handles.wc as KdocDiffElement).getStats();
      return null;
    },
  });
}

/* -------------------------------------------------------------------- boot */

if (scene === "s1") renderS1();
else if (scene === "s2") renderS2();
else if (scene === "s3") renderS3();
else if (scene === "s4") renderS4();
else throw new Error(`unknown scene ${scene}`);

hostApi.ready = true;
document.documentElement.dataset.hostReady = "true";
