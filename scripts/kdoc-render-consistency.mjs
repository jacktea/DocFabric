// P2-T034 visual consistency walkthrough.
//
// Opens the same fixture KDoc in the editor edit view, the read-only preview,
// the revision full-text view and the published Astro reader, then compares
// computed styles of the shared block classes. Admin surfaces must match
// exactly; the reader may differ only in theme-provided colors.
//
// A hidden probe containing every canonical block is injected into each
// surface, so the stylesheet contract is verified even when a fixture document
// does not contain that block type.
//
// Usage: node scripts/kdoc-render-consistency.mjs
// Requires: built admin/site dists and Google Chrome at the standard path.

import fs from "node:fs";
import path from "node:path";
import http from "node:http";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const adminDist = path.join(root, "apps/admin-web/dist");
const siteDist = path.join(root, "apps/site-renderer/dist");
const outputDir = path.join(root, "docs/issues/evidence/P2-T034");
const chromePath =
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";

for (const dist of [adminDist, siteDist]) {
  if (!fs.existsSync(dist)) {
    console.error(`${dist} missing. Run pnpm build first.`);
    process.exit(1);
  }
}
if (!fs.existsSync(chromePath)) {
  console.error("Chrome not found at", chromePath);
  process.exit(1);
}
fs.mkdirSync(outputDir, { recursive: true });

const ADMIN_PORT = 4173;
const SITE_PORT = 4321;
const adminBase = `http://127.0.0.1:${ADMIN_PORT}`;
const siteBase = `http://127.0.0.1:${SITE_PORT}`;

/**
 * @param {string} url
 * @param {number} [timeoutMs]
 * @returns {Promise<void>}
 */
const waitFor = async (url, timeoutMs = 20000) => {
  const start = Date.now();
  for (;;) {
    try {
      const response = await fetch(url);
      if (response.ok) return;
    } catch {
      // retry
    }
    if (Date.now() - start > timeoutMs)
      throw new Error(`Timeout waiting for ${url}`);
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
};

/**
 * Minimal static server for the Astro output (extensionless routes included).
 *
 * @param {string} directory
 * @param {number} port
 * @returns {Promise<import("node:http").Server>}
 */
const startStaticServer = (directory, port) =>
  new Promise((resolve) => {
    /** @type {Record<string, string>} */
    const types = {
      ".html": "text/html; charset=utf-8",
      ".css": "text/css; charset=utf-8",
      ".js": "text/javascript; charset=utf-8",
      ".json": "application/json; charset=utf-8",
      ".png": "image/png",
      ".svg": "image/svg+xml",
      ".txt": "text/plain; charset=utf-8",
    };
    const server = http.createServer((req, res) => {
      const urlPath = decodeURIComponent((req.url ?? "/").split("?")[0]);
      let file = path.join(directory, urlPath);
      if (!file.startsWith(directory)) {
        res.writeHead(403).end();
        return;
      }
      if (fs.existsSync(file) && fs.statSync(file).isDirectory())
        file = path.join(file, "index.html");
      if (!fs.existsSync(file)) file = path.join(directory, "404.html");
      if (!fs.existsSync(file)) {
        res.writeHead(404).end();
        return;
      }
      res.writeHead(200, {
        "content-type": types[path.extname(file)] ?? "application/octet-stream",
      });
      fs.createReadStream(file).pipe(res);
    });
    server.listen(port, "127.0.0.1", () => resolve(server));
  });

const adminProcess = spawn(
  "pnpm",
  [
    "--dir",
    "apps/admin-web",
    "preview",
    "--port",
    String(ADMIN_PORT),
    "--strictPort",
  ],
  { cwd: root, stdio: "pipe" },
);
const siteServer = await startStaticServer(siteDist, SITE_PORT);

const PROPERTIES = [
  "fontSize",
  "lineHeight",
  "fontWeight",
  "fontFamily",
  "marginTop",
  "marginRight",
  "marginBottom",
  "marginLeft",
  "paddingTop",
  "paddingRight",
  "paddingBottom",
  "paddingLeft",
  "borderTopWidth",
  "borderRightWidth",
  "borderBottomWidth",
  "borderLeftWidth",
  "borderRadius",
];

const COLOR_PROPERTIES = ["color", "backgroundColor"];

/** @typedef {Record<string, string>} StyleEntry */
/** @typedef {Record<string, StyleEntry | null>} SurfaceStyles */
/** @typedef {{selector: string, property: string, left: string | boolean, right: string | boolean}} StyleDifference */
/** @typedef {{label: string, differences: Array<StyleDifference | {message: string}>, metrics?: Record<string, number | string>}} Comparison */

/**
 * @param {import("playwright").Page} page
 * @param {string[]} selectors
 * @returns {Promise<SurfaceStyles>}
 */
const measure = (page, selectors) =>
  page.evaluate(
    ({ selectors, properties, colorProperties }) => {
      /** @type {SurfaceStyles} */
      const result = {};
      for (const selector of selectors) {
        const element = document.querySelector(selector);
        if (!element) {
          result[selector] = null;
          continue;
        }
        const style = /** @type {any} */ (getComputedStyle(element));
        /** @type {StyleEntry} */
        const entry = {};
        for (const property of [...properties, ...colorProperties])
          entry[property] = style[property];
        result[selector] = entry;
      }
      return result;
    },
    { selectors, properties: PROPERTIES, colorProperties: COLOR_PROPERTIES },
  );

const PROBE_ID = "kdoc-consistency-probe";
const PROBE_HTML = `
  <h1 class="kdoc-heading kdoc-h1">标题 1</h1>
  <h2 class="kdoc-heading kdoc-h2">标题 2</h2>
  <h3 class="kdoc-heading kdoc-h3">标题 3</h3>
  <p class="kdoc-p">正文段落 <code class="kdoc-inline-code">code</code> <mark class="kdoc-mark">高亮</mark> <a class="kdoc-link" href="#">链接</a> <span class="kdoc-text-style" style="color: #112233">样式</span> <span class="kdoc-mention" aria-label="提及">@</span></p>
  <blockquote class="kdoc-blockquote"><p class="kdoc-p">引用正文</p></blockquote>
  <hr class="kdoc-divider" />
  <ul class="kdoc-list"><li class="kdoc-list-item"><p class="kdoc-p">列表项</p></li></ul>
  <ol class="kdoc-list kdoc-list-ordered" start="1"><li class="kdoc-list-item"><p class="kdoc-p">有序列表项</p></li></ol>
  <ul class="kdoc-tasklist"><li class="kdoc-task" data-checked="false"><input type="checkbox" class="kdoc-task-checkbox" disabled aria-label="未完成"><div class="kdoc-task-body"><p class="kdoc-p">待办</p></div></li></ul>
  <ol class="kdoc-steps"><li class="kdoc-step"><p class="kdoc-p">步骤</p></li></ol>
  <aside class="kdoc-callout" data-kind="info">
    <div class="kdoc-callout-title">说明</div>
    <div class="kdoc-callout-body"><p class="kdoc-p">提示正文</p></div>
  </aside>
  <figure class="kdoc-code" data-language="ts">
    <figcaption class="kdoc-code-bar">
      <span class="kdoc-code-lang">ts</span>
      <button type="button" class="kdoc-copy" data-copy-code>复制</button>
    </figcaption>
    <pre class="kdoc-code-scroll"><code class="kdoc-code-text">const a = 1;</code></pre>
  </figure>
  <div class="kdoc-tabs">
    <section class="kdoc-tab"><h3 class="kdoc-tab-label">标签</h3><p class="kdoc-p">内容</p></section>
  </div>
  <details class="kdoc-details" open>
    <summary class="kdoc-details-summary">详情</summary>
    <p class="kdoc-p">内容</p>
  </details>
  <figure class="kdoc-image">
    <img class="kdoc-image-img" src="data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7" alt="图" />
    <figcaption class="kdoc-image-caption">说明</figcaption>
  </figure>
  <a class="kdoc-attachment" data-attachment-kind="pdf" href="#" download>
    <span class="kdoc-attachment-header">
      <span class="kdoc-attachment-icon" aria-hidden="true"></span>
      <span class="kdoc-attachment-label">附件</span>
    </span>
    <span class="kdoc-attachment-body">
      <span class="kdoc-attachment-name">guide.pdf</span>
      <span class="kdoc-attachment-meta">(application/pdf, 1.4 MB)</span>
    </span>
  </a>
  <div class="kdoc-table-scroll">
    <table class="kdoc-table">
      <tbody>
        <tr class="kdoc-tr">
          <th scope="col" class="kdoc-th"><p class="kdoc-p">表头</p></th>
          <td class="kdoc-td"><p class="kdoc-p">单元格第一段</p><p class="kdoc-p" data-probe-cell-last>单元格末段</p></td>
        </tr>
      </tbody>
    </table>
  </div>
  <div class="kdoc-snippet">
    <div class="kdoc-snippet-label">引用内容</div>
    <div class="kdoc-snippet-body"><p class="kdoc-p">片段</p></div>
  </div>
  <a class="kdoc-ref-card" href="#" data-kdoc-route="#">
    <span class="kdoc-ref-badge">相关文档</span>
    <span class="kdoc-ref-title">标题</span>
    <span class="kdoc-ref-arrow" aria-hidden="true">→</span>
  </a>
  <div class="kdoc-missing">不可用</div>
  <div data-rhythm-suite>
    <p class="kdoc-p" data-r="p-a">文本段落 A</p>
    <p class="kdoc-p" data-r="p-b">文本段落 B</p>
    <div class="kdoc-table-scroll" data-r="table">
      <table class="kdoc-table">
        <tbody><tr class="kdoc-tr"><td class="kdoc-td"><p class="kdoc-p">表</p></td></tr></tbody>
      </table>
    </div>
    <p class="kdoc-p" data-r="p-c">表格后文本段落 C</p>
    <figure class="kdoc-image" data-r="img-nocap">
      <img class="kdoc-image-img" src="data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7" alt="" />
    </figure>
    <p class="kdoc-p" data-r="p-d">无描述图片后文本段落 D</p>
    <figure class="kdoc-image" data-r="img-cap">
      <img class="kdoc-image-img" src="data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7" alt="图" />
      <figcaption class="kdoc-image-caption">有描述</figcaption>
    </figure>
    <p class="kdoc-p" data-r="p-e">有描述图片后文本段落 E</p>
  </div>
`;

/**
 * @param {import("playwright").Page} page
 * @returns {Promise<void>}
 */
const injectProbe = (page) =>
  page.evaluate(
    ({ id, html }) => {
      document.getElementById(id)?.remove();
      const probe = document.createElement("div");
      probe.id = id;
      probe.className = "kdoc-body";
      probe.style.cssText =
        "position:absolute;left:-10000px;top:0;width:800px;visibility:hidden;";
      probe.innerHTML = html;
      document.body.append(probe);
    },
    { id: PROBE_ID, html: PROBE_HTML },
  );

const PROBE_SELECTORS = [
  `#${PROBE_ID}`,
  `#${PROBE_ID} h1.kdoc-heading`,
  `#${PROBE_ID} h2.kdoc-heading`,
  `#${PROBE_ID} h3.kdoc-heading`,
  `#${PROBE_ID} > p.kdoc-p`,
  `#${PROBE_ID} > p.kdoc-p .kdoc-inline-code`,
  `#${PROBE_ID} > p.kdoc-p .kdoc-mark`,
  `#${PROBE_ID} > p.kdoc-p .kdoc-link`,
  `#${PROBE_ID} > p.kdoc-p .kdoc-text-style`,
  `#${PROBE_ID} > p.kdoc-p .kdoc-mention`,
  `#${PROBE_ID} > blockquote.kdoc-blockquote`,
  `#${PROBE_ID} > hr.kdoc-divider`,
  `#${PROBE_ID} > ul.kdoc-list`,
  `#${PROBE_ID} > ul.kdoc-list > li.kdoc-list-item`,
  `#${PROBE_ID} > ol.kdoc-list-ordered`,
  `#${PROBE_ID} > ul.kdoc-tasklist`,
  `#${PROBE_ID} > ul.kdoc-tasklist > li.kdoc-task`,
  `#${PROBE_ID} .kdoc-task-checkbox`,
  `#${PROBE_ID} .kdoc-task-body`,
  `#${PROBE_ID} > ol.kdoc-steps`,
  `#${PROBE_ID} > ol.kdoc-steps > li.kdoc-step`,
  `#${PROBE_ID} > aside.kdoc-callout`,
  `#${PROBE_ID} > aside .kdoc-callout-title`,
  `#${PROBE_ID} > aside .kdoc-callout-body`,
  `#${PROBE_ID} > figure.kdoc-code`,
  `#${PROBE_ID} > figure .kdoc-code-bar`,
  `#${PROBE_ID} > figure .kdoc-code-lang`,
  `#${PROBE_ID} > figure .kdoc-copy`,
  `#${PROBE_ID} > figure .kdoc-code-scroll`,
  `#${PROBE_ID} > figure .kdoc-code-text`,
  `#${PROBE_ID} > .kdoc-tabs`,
  `#${PROBE_ID} > .kdoc-tabs > .kdoc-tab`,
  `#${PROBE_ID} > .kdoc-tabs .kdoc-tab-label`,
  `#${PROBE_ID} > details.kdoc-details`,
  `#${PROBE_ID} > details .kdoc-details-summary`,
  `#${PROBE_ID} > figure.kdoc-image`,
  `#${PROBE_ID} > figure.kdoc-image > img.kdoc-image-img`,
  `#${PROBE_ID} > figure .kdoc-image-caption`,
  `#${PROBE_ID} > a.kdoc-attachment`,
  `#${PROBE_ID} > a .kdoc-attachment-header`,
  `#${PROBE_ID} > a .kdoc-attachment-icon`,
  `#${PROBE_ID} > a .kdoc-attachment-label`,
  `#${PROBE_ID} > a .kdoc-attachment-body`,
  `#${PROBE_ID} > a .kdoc-attachment-name`,
  `#${PROBE_ID} > a .kdoc-attachment-meta`,
  `#${PROBE_ID} > .kdoc-table-scroll > table.kdoc-table`,
  `#${PROBE_ID} .kdoc-th`,
  `#${PROBE_ID} .kdoc-td`,
  `#${PROBE_ID} > .kdoc-snippet`,
  `#${PROBE_ID} > .kdoc-snippet .kdoc-snippet-label`,
  `#${PROBE_ID} > .kdoc-snippet .kdoc-snippet-body`,
  `#${PROBE_ID} > a.kdoc-ref-card`,
  `#${PROBE_ID} > a .kdoc-ref-badge`,
  `#${PROBE_ID} > a .kdoc-ref-title`,
  `#${PROBE_ID} > a .kdoc-ref-arrow`,
  `#${PROBE_ID} > .kdoc-missing`,
];

/**
 * @param {string} label
 * @param {SurfaceStyles} left
 * @param {SurfaceStyles} right
 * @param {string[]} selectors
 * @param {{ compareColors?: boolean }} [options]
 */
const compare = (label, left, right, selectors, options = {}) => {
  const differences = [];
  for (const selector of selectors) {
    const a = left[selector];
    const b = right[selector];
    if (!a || !b) {
      differences.push({
        selector,
        property: "presence",
        left: Boolean(a),
        right: Boolean(b),
      });
      continue;
    }
    for (const property of PROPERTIES) {
      if (a[property] !== b[property])
        differences.push({
          selector,
          property,
          left: a[property],
          right: b[property],
        });
    }
    if (options.compareColors)
      for (const property of COLOR_PROPERTIES)
        if (a[property] !== b[property])
          differences.push({
            selector,
            property,
            left: a[property],
            right: b[property],
          });
  }
  return { label, differences };
};

const browser = await chromium.launch({
  executablePath: chromePath,
  headless: true,
});

try {
  await waitFor(adminBase);
  await waitFor(siteBase);
  const page = await browser.newPage({
    viewport: { width: 1440, height: 1200 },
  });
  await page.route(/fonts\.(gstatic|googleapis)\.com/, (route) =>
    route.abort(),
  );

  /** @param {string} query */
  // AuthProvider checks `hash.includes("demo=fixture")`, while WorkspaceSlot
  // reads the first `demo=` query param (`demo=editor`) for editor demo mode.
  const adminUrl = (query) =>
    `${adminBase}/#/project/airplm/documents?documentId=doc-1&demo=editor&demo=fixture&scenario=review${query}`;
  /**
   * @param {string} query
   * @param {string} selector
   */
  const openAdmin = async (query, selector) => {
    await page.goto(adminUrl(query));
    await page.waitForSelector(selector, { timeout: 15000 });
  };
  /** @param {string} name */
  const shot = async (name) => {
    await page.screenshot({
      path: path.join(outputDir, `${name}.png`),
      fullPage: true,
    });
  };
  /**
   * @param {string[]} selectors
   * @returns {Promise<{ actual: SurfaceStyles; probe: SurfaceStyles }>}
   */
  const measureWithProbe = async (selectors) => {
    await injectProbe(page);
    const actual = await measure(page, selectors);
    const probe = await measure(page, PROBE_SELECTORS);
    return { actual, probe };
  };

  const SAME_DOCUMENT_SELECTORS = [
    ".kdoc-body",
    "p.kdoc-p",
    "figure.kdoc-code",
    "pre.kdoc-code-scroll",
    "aside.kdoc-callout",
    ".kdoc-callout-title",
  ];

  await openAdmin("", '.kdoc-body[contenteditable="true"]');
  const edit = await measureWithProbe(SAME_DOCUMENT_SELECTORS);
  await shot("P2-T034-editor-edit");

  await openAdmin("&mode=preview", '.kdoc-body[contenteditable="false"]');
  const preview = await measureWithProbe(SAME_DOCUMENT_SELECTORS);
  await shot("P2-T034-editor-preview");

  await openAdmin("&mode=review&view=full", ".kdoc-body p.kdoc-p");
  const revision = await measureWithProbe(SAME_DOCUMENT_SELECTORS);
  await shot("P2-T034-revision-full");

  // Default fixture body adds a list, an image and a snippet reference.
  const EXTRA_SELECTORS = [
    "ul.kdoc-list",
    ".kdoc-image",
    "img.kdoc-image-img",
    ".kdoc-snippet",
    ".kdoc-snippet-label",
  ];
  await page.goto(
    `${adminBase}/#/project/airplm/documents?documentId=doc-1&demo=editor&demo=fixture`,
  );
  await page.waitForSelector('.kdoc-body[contenteditable="true"]', {
    timeout: 15000,
  });
  const extraEdit = await measure(page, EXTRA_SELECTORS);
  await shot("P2-T034-editor-extra-blocks");
  await page.goto(
    `${adminBase}/#/project/airplm/documents?documentId=doc-1&demo=editor&demo=fixture&mode=preview`,
  );
  await page.waitForSelector('.kdoc-body[contenteditable="false"]', {
    timeout: 15000,
  });
  const extraPreview = await measure(page, EXTRA_SELECTORS);
  await shot("P2-T034-editor-extra-preview");

  await page.goto(`${siteBase}/zh-CN/v1/create-user/`);
  await page.waitForSelector(".kdoc-body");
  const siteSelectors = [
    ".kdoc-body",
    "p.kdoc-p",
    "aside.kdoc-callout",
    ".kdoc-callout-title",
    ".kdoc-image",
    "img.kdoc-image-img",
    ".kdoc-snippet",
    ".kdoc-snippet-label",
    ".kdoc-steps",
    ".kdoc-step",
  ];
  const site = await measureWithProbe(siteSelectors);
  await shot("P2-T034-published-reader");

  /** @type {Comparison[]} */
  const comparisons = [
    compare(
      "edit-vs-preview (actual + probe)",
      { ...edit.actual, ...edit.probe },
      { ...preview.actual, ...preview.probe },
      [...SAME_DOCUMENT_SELECTORS, ...PROBE_SELECTORS],
      { compareColors: true },
    ),
    compare(
      "edit-vs-revision (actual + probe)",
      { ...edit.actual, ...edit.probe },
      { ...revision.actual, ...revision.probe },
      [...SAME_DOCUMENT_SELECTORS, ...PROBE_SELECTORS],
      { compareColors: true },
    ),
    compare("extra-edit-vs-preview", extraEdit, extraPreview, EXTRA_SELECTORS, {
      compareColors: true,
    }),
    compare(
      "preview-vs-reader (probe stylesheet contract)",
      preview.probe,
      site.probe,
      PROBE_SELECTORS,
    ),
    compare("preview-vs-reader (shared blocks)", preview.actual, site.actual, [
      "p.kdoc-p",
      "aside.kdoc-callout",
      ".kdoc-callout-title",
    ]),
    compare("extra-vs-reader (shared blocks)", extraPreview, site.actual, [
      ".kdoc-image",
      "img.kdoc-image-img",
      ".kdoc-snippet",
    ]),
  ];

  // 验证统一间距契约：文本↔文本(16px)、文本↔对象块(20px 前后对称)、单元格多段(8px, 末段 bottom=0)、无描述图片无 baseline 缝隙
  /** @param {string} label */
  const measureRhythm = async (label) => {
    const check = await page.evaluate((id) => {
      const root = document.getElementById(id);
      if (!root) return { label: "missing", issues: ["probe root missing"] };
      const suite = root.querySelector("[data-rhythm-suite]");
      if (!suite) return { label: "missing", issues: ["rhythm suite missing"] };
      /** @param {string} selector */
      const box = (selector) => {
        const element = suite.querySelector(selector);
        if (!element) throw new Error(`Missing rhythm probe: ${selector}`);
        return element.getBoundingClientRect();
      };
      /** @param {DOMRect} a @param {DOMRect} b */
      const gap = (a, b) => Number((b.top - a.bottom).toFixed(2));
      const pA = box('[data-r="p-a"]');
      const pB = box('[data-r="p-b"]');
      const tbl = box('[data-r="table"]');
      const pC = box('[data-r="p-c"]');
      const imgNoCap = box('[data-r="img-nocap"]');
      const imgNoCapImg = box('[data-r="img-nocap"] img');
      const pD = box('[data-r="p-d"]');
      const imgCap = box('[data-r="img-cap"]');
      const pE = box('[data-r="p-e"]');

      const cellPs = root.querySelectorAll(".kdoc-td > .kdoc-p");
      const cellGap =
        cellPs.length >= 2
          ? Number(
              (
                cellPs[1].getBoundingClientRect().top -
                cellPs[0].getBoundingClientRect().bottom
              ).toFixed(2),
            )
          : -1;
      const cellLastMarginBottom =
        cellPs.length >= 2 ? getComputedStyle(cellPs[1]).marginBottom : "";

      const issues = [];
      /** @param {number} actual @param {number} expected @param {string} name */
      const near = (actual, expected, name) => {
        if (Math.abs(actual - expected) > 0.5) {
          issues.push(`${name}: expected ${expected}px, got ${actual}px`);
        }
      };

      const flowGap = gap(pA, pB);
      const beforeTable = gap(pB, tbl);
      const afterTable = gap(tbl, pC);
      const beforeImgNoCap = gap(pC, imgNoCap);
      const afterImgNoCap = gap(imgNoCap, pD);
      const beforeImgCap = gap(pD, imgCap);
      const afterImgCap = gap(imgCap, pE);
      const baselineStrut = Number(
        (imgNoCap.bottom - imgNoCapImg.bottom).toFixed(2),
      );

      near(flowGap, 16, "text-to-text");
      near(beforeTable, 20, "text-to-table");
      near(afterTable, 20, "table-to-text");
      near(beforeTable - afterTable, 0, "table-before-after-symmetry");
      near(beforeImgNoCap, 20, "text-to-image(nocap)");
      near(afterImgNoCap, 20, "image(nocap)-to-text");
      near(beforeImgNoCap - afterImgNoCap, 0, "image(nocap)-symmetry");
      near(beforeImgCap, 20, "text-to-image(cap)");
      near(afterImgCap, 20, "image(cap)-to-text");
      near(beforeImgCap - afterImgCap, 0, "image(cap)-symmetry");
      near(baselineStrut, 0, "image-nocap-baseline-strut");
      near(cellGap, 8, "table-cell-multi-paragraph-gap");
      if (cellLastMarginBottom !== "0px") {
        issues.push(
          `cell-last-paragraph marginBottom: expected 0px, got ${cellLastMarginBottom}`,
        );
      }

      return {
        metrics: {
          flowGap,
          beforeTable,
          afterTable,
          beforeImgNoCap,
          afterImgNoCap,
          beforeImgCap,
          afterImgCap,
          baselineStrut,
          cellGap,
          cellLastMarginBottom,
        },
        issues,
      };
    }, PROBE_ID);
    return {
      label: `block-rhythm (${label})`,
      differences: check.issues.map((msg) => ({ message: msg })),
      metrics: check.metrics,
    };
  };

  await openAdmin("", '.kdoc-body[contenteditable="true"]');
  await injectProbe(page);
  comparisons.push(await measureRhythm("edit"));

  await openAdmin("&mode=preview", '.kdoc-body[contenteditable="false"]');
  await injectProbe(page);
  comparisons.push(await measureRhythm("preview"));

  await page.goto(`${siteBase}/zh-CN/v1/create-user/`);
  await page.waitForSelector(".kdoc-body");
  await injectProbe(page);
  comparisons.push(await measureRhythm("site"));

  const report = {
    generatedAt: new Date().toISOString(),
    surfaces: { edit, preview, revision, extraEdit, extraPreview, site },
    comparisons,
  };
  fs.writeFileSync(
    path.join(outputDir, "report.json"),
    JSON.stringify(report, null, 2) + "\n",
  );

  let failed = 0;
  for (const comparison of comparisons) {
    if (comparison.differences.length === 0) {
      console.log(`PASS ${comparison.label}`);
    } else {
      failed += 1;
      console.error(`FAIL ${comparison.label}`);
      for (const difference of comparison.differences.slice(0, 20))
        console.error("  ", JSON.stringify(difference));
    }
  }
  console.log(`Screenshots + report: ${path.relative(root, outputDir)}/`);
  process.exitCode = failed ? 1 : 0;
} finally {
  await browser.close();
  siteServer.close();
  adminProcess.kill("SIGTERM");
}
