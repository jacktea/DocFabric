import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer, type ViteDevServer } from "vite";
import {
  clearHttpCache,
  requestJson,
  setHttpPrincipal,
} from "../services/http.ts";
import type { AiService } from "../services/aiService.ts";
import type { AssetService } from "../services/assetService.ts";
import type * as DocumentAiModalModule from "../components/editor/DocumentAiModal.tsx";
import type * as VariantTranslationModalModule from "../components/editor/VariantTranslationModal.tsx";
import type * as GenerateApiGuideModalModule from "../components/ai/GenerateApiGuideModal.tsx";

/**
 * P8 独立评审回归（2026-12-13）。
 *
 * P0：P8-T021 把三个 AI 弹窗的回退服务改成了无守卫的
 * `useMemo(() => demoServices().x(), [])`。useMemo 工厂在首次渲染必然执行，
 * 而真实（非演示）会话从不加载 demo services，于是打开「AI 写作 / 变体翻译 /
 * 生成 API 指南」即抛错，整个控制台白屏。这里用真实组件做首次渲染断言，
 * 并对全部 `demoServices()` 调用点做守卫扫描，防止同类写法再次混入。
 */

const adminRoot = path.resolve(import.meta.dirname, "../..");
const srcRoot = path.join(adminRoot, "src");

interface DemoRegistry {
  demoServicesReady(): boolean;
  loadDemoServices(): Promise<unknown>;
}

type ModalModule = {
  readonly [key: string]: unknown;
};

let viteServer: ViteDevServer | null = null;
let demoRegistry: DemoRegistry;
let documentAiModal: React.ComponentType<DocumentAiModalModule.DocumentAiModalProps>;
let variantTranslationModal: React.ComponentType<VariantTranslationModalModule.VariantTranslationModalProps>;
let generateApiGuideModal: React.ComponentType<GenerateApiGuideModalModule.GenerateApiGuideModalProps>;

function component<Props>(module: ModalModule, name: string) {
  const candidate = module[name];
  assert.equal(typeof candidate, "function", `${name} must be exported`);
  return candidate as React.ComponentType<Props>;
}

before(async () => {
  viteServer = await createServer({
    root: adminRoot,
    server: { middlewareMode: true },
    appType: "custom",
    logLevel: "silent",
  });
  // 必须走 Vite SSR 实例：组件图里的 demoServices.ts 与本文件原生 import 的
  // 不是同一个模块实例。
  demoRegistry = (await viteServer.ssrLoadModule(
    "/src/services/demoServices.ts",
  )) as DemoRegistry;
  documentAiModal = component(
    await viteServer.ssrLoadModule(
      "/src/components/editor/DocumentAiModal.tsx",
    ),
    "DocumentAiModal",
  );
  variantTranslationModal = component(
    await viteServer.ssrLoadModule(
      "/src/components/editor/VariantTranslationModal.tsx",
    ),
    "VariantTranslationModal",
  );
  generateApiGuideModal = component(
    await viteServer.ssrLoadModule(
      "/src/components/ai/GenerateApiGuideModal.tsx",
    ),
    "GenerateApiGuideModal",
  );
});

after(async () => {
  await viteServer?.close();
});

const liveAiService = {
  demo: false,
  name: "HttpAiService",
} as unknown as AiService;
const liveAssetService = {
  demo: false,
  name: "HttpAssetService",
} as unknown as AssetService;

/** 与真实挂载点（EditorOverlays / ProjectAiSettingsSection / ApiDefinitionDetailView）一致的 props。 */
function modalElements(
  withLiveServices: boolean,
): Array<[string, React.ReactElement]> {
  const shared = withLiveServices ? { assetService: liveAssetService } : {};
  const documentAi: DocumentAiModalModule.DocumentAiModalProps = {
    projectId: "p1",
    documentId: "d1",
    locale: "zh-CN",
    title: "评审文档",
    currentContent: { type: "doc", content: [] },
    aiService: liveAiService,
    projectAiSettings: null,
    onApply: () => {},
    onClose: () => {},
    ...shared,
  };
  const translation: VariantTranslationModalModule.VariantTranslationModalProps =
    {
      document: {
        id: "d1",
        projectId: "p1",
        variants: [{ locale: "en" }],
      } as unknown as VariantTranslationModalModule.VariantTranslationModalProps["document"],
      currentLocale: "zh-CN",
      currentDraft: {
        title: "评审文档",
        audience: "internal",
        body: null,
        expectedApprovedRevision: null,
      } as unknown as VariantTranslationModalModule.VariantTranslationModalProps["currentDraft"],
      currentDraftEtag: '"etag-1"',
      aiService: liveAiService,
      onClose: () => {},
      onRefreshDraftBasis: async () => ({
        draft: {
          title: "评审文档",
          audience: "internal",
          body: null,
        } as unknown as VariantTranslationModalModule.VariantTranslationModalProps["currentDraft"],
        etag: '"etag-1"',
      }),
      onApplied: () => {},
      ...shared,
    };
  const guide: GenerateApiGuideModalModule.GenerateApiGuideModalProps = {
    projectId: "p1",
    apiDefinitionId: "api-airplm",
    revision: 1,
    aiCrossEntityService:
      {} as GenerateApiGuideModalModule.GenerateApiGuideModalProps["aiCrossEntityService"],
    apiDefinitionService:
      {} as GenerateApiGuideModalModule.GenerateApiGuideModalProps["apiDefinitionService"],
    spaceService:
      {} as GenerateApiGuideModalModule.GenerateApiGuideModalProps["spaceService"],
    onClose: () => {},
    ...(withLiveServices ? { snippetService: {} as never } : {}),
    ...shared,
  };
  return [
    ["DocumentAiModal", React.createElement(documentAiModal, documentAi)],
    [
      "VariantTranslationModal",
      React.createElement(variantTranslationModal, translation),
    ],
    [
      "GenerateApiGuideModal",
      React.createElement(generateApiGuideModal, guide),
    ],
  ];
}

function firstRender(element: React.ReactElement): string {
  return renderToStaticMarkup(element);
}

test("P8 评审 P0: AI 弹窗在真实（非演示）会话的首次渲染不再触碰未加载的 demo services", () => {
  assert.equal(
    demoRegistry.demoServicesReady(),
    false,
    "前置：本进程从未加载 demo services，等同真实登录会话",
  );
  for (const label of ["挂载点传入真实服务", "未传服务（走回退）"]) {
    for (const [name, element] of modalElements(label.startsWith("挂载点"))) {
      assert.doesNotThrow(
        () => firstRender(element),
        `${label}：${name} 首次渲染抛错`,
      );
    }
  }
});

test("P8 评审 P0: AI 弹窗在演示会话仍使用 fixture 回退服务", async () => {
  await demoRegistry.loadDemoServices();
  assert.equal(demoRegistry.demoServicesReady(), true);
  for (const [name, element] of modalElements(false)) {
    assert.doesNotThrow(() => firstRender(element), `${name} 首次渲染抛错`);
  }
});

// 同行没有 `demo ?` / `if (demo) return` 守卫、但由外层结构保证只在演示会话
// 执行的调用点。新增条目前先读上下文确认守卫，再按「文件: 整行文本」登记。
const STRUCTURALLY_GUARDED: Record<string, string[]> = {
  // demoSession()/demoOrganizations() 只由 AuthProvider 的 demo 分支调用。
  "auth/AuthProvider.tsx": [
    "const data = demoServices().data;",
    "return demoServices().data.organizations.map((org, index) => ({",
  ],
  // useMemo 内先 `if (!projectId || !demo) return null;`。
  "components/shell/ProjectAppShell.tsx": [
    "documents: demoServices().document(),",
    "faqs: demoServices().faq(),",
    "teams: demoServices().team(),",
    "spaces: demoServices().space(),",
    "snippets: demoServices().snippet(),",
    "assets: demoServices().asset(),",
    "apiDefinitions: demoServices().apiDefinition(),",
  ],
  // useMemo 内先 `if (!demoMode) return new HttpProjectAdminService(...)`。
  "components/api/ApiDefinitionManagementView.tsx": [
    "const fixture = demoServices().projectAdmin();",
  ],
  "components/api/ApiDefinitionDetailView.tsx": [
    "const fixture = demoServices().projectAdmin();",
  ],
  // 先 `if (permissionService) return`、`if (contractMode) return`。
  "components/spaces/SpacePermissionsTab.tsx": [
    "return demoServices().permission({",
  ],
  // 两个挂载点在真实会话都传入 liveWebhookService。
  "components/notifications/notification-parts/useNotificationsData.tsx": [
    "() => service ?? demoServices().webhook({ scope, archived }),",
  ],
};

const INLINE_GUARDS = [
  /\b(?:demo|demoMode)\s*\?\s*demoServices\(\)/,
  /\b(?:demo|demoMode)\s*\?[^\n]*\?\s*demoServices\(\)/,
  /demoServicesReady\(\)\s*\?\s*demoServices\(\)/,
  /\bif\s*\(\s*demo\s*\)\s*return\s+demoServices\(\)/,
];
const CONTINUATION = /^[?:]\s*demoServices\(\)/;
// 多行三元的条件操作数：demo / demoMode / !demo / s.service.demo /
// contractMode / demoServicesReady()。
const CONDITION_TAIL =
  /(?:[\w.!)\]]*(?:[dD]emo|Mode)|demoServicesReady\(\))\s*$/;

function sourceFiles(dir: string): string[] {
  return fs
    .readdirSync(dir, { recursive: true })
    .map(String)
    .filter(
      (rel) =>
        /\.(?:ts|tsx)$/.test(rel) &&
        !rel.startsWith(`fixtures${path.sep}`) &&
        !rel.startsWith(`tests${path.sep}`) &&
        rel !== path.join("services", "demoServices.ts"),
    )
    .map((rel) => path.join(dir, rel));
}

test("P8 评审 P0: src 内每个 demoServices() 调用点都有演示守卫或已登记为结构守卫", () => {
  const unguarded: string[] = [];
  const used = new Set<string>();
  for (const file of sourceFiles(srcRoot)) {
    const rel = path.relative(srcRoot, file);
    const lines = fs.readFileSync(file, "utf8").split("\n");
    lines.forEach((line, index) => {
      const trimmed = line.trim();
      if (
        !trimmed.includes("demoServices()") ||
        trimmed.startsWith("//") ||
        trimmed.startsWith("*")
      ) {
        return;
      }
      const registered = (STRUCTURALLY_GUARDED[rel] ?? []).includes(trimmed);
      if (registered) {
        used.add(`${rel}\n${trimmed}`);
        return;
      }
      if (INLINE_GUARDS.some((guard) => guard.test(line))) return;
      if (CONTINUATION.test(trimmed)) {
        for (
          let cursor = index - 1;
          cursor >= Math.max(0, index - 6);
          cursor--
        ) {
          if (CONDITION_TAIL.test(lines[cursor])) return;
        }
      }
      unguarded.push(`${rel}:${index + 1}  ${trimmed}`);
    });
  }
  assert.deepEqual(
    unguarded,
    [],
    "demoServices() 在真实会话未加载，必须由 `demo ? … : 真实服务`、`demoServicesReady() ? … : …` 或已登记的外层结构守卫；新增结构守卫请先读上下文再登记到 STRUCTURALLY_GUARDED",
  );
  const stale = Object.entries(STRUCTURALLY_GUARDED)
    .flatMap(([rel, entries]) => entries.map((entry) => `${rel}\n${entry}`))
    .filter((key) => !used.has(key));
  assert.deepEqual(
    stale,
    [],
    "STRUCTURALLY_GUARDED 里有已不存在或已改写的数据行，请同步清理",
  );
});

test("P8 评审 P0: 控制台最外层有错误边界，渲染异常不再卸载根节点", () => {
  const app = fs.readFileSync(path.join(srcRoot, "App.tsx"), "utf8");
  assert.match(app, /\bErrorBoundary,\s*\n\s*ThemeProvider,/);
  const wrapped = app.match(
    /export const App: React\.FC = \(\) => \(\s*<ConsoleErrorBoundary>[\s\S]*?<ThemeProvider>[\s\S]*?<\/ThemeProvider>\s*<\/ConsoleErrorBoundary>\s*\);/,
  );
  assert.ok(
    wrapped,
    "App 必须用 ConsoleErrorBoundary 包住 ThemeProvider/AuthProvider",
  );
  assert.match(app, /window\.addEventListener\("hashchange", onReset\)/);
  assert.match(app, /window\.location\.reload\(\)/);
});

// ---------------------------------------------------------------------------
// P1：services/http.ts 在途读的去重
//
// 共享在途条目在「最后一个消费者中止」之后才真正废弃，但条目要等被中止的
// fetch rejection settle 才离开 inflight 表。StrictMode 的 setup→cleanup→setup、
// 以及 Snippet 列表「中止上一请求后立即重发」都发生在同一同步段，于是新请求
// join 了注定失败的旧条目并收到 AbortError。另外，写入提交前已在途的旧读会在
// 完成后把写前数据回填进 TTL 缓存，也会被写入后的读 join。
// ---------------------------------------------------------------------------

interface PendingFetch {
  key: string;
  resolve: (response: Response) => void;
}

/** 可控 fetch：每个请求挂起，直到测试显式应答；遵循 init.signal。 */
function controlledFetch() {
  const calls: string[] = [];
  const pending: PendingFetch[] = [];
  const original = globalThis.fetch;
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), "http://console.test");
    const key = `${(init?.method ?? "GET").toUpperCase()} ${url.pathname}${url.search}`;
    calls.push(key);
    return new Promise<Response>((resolve, reject) => {
      init?.signal?.addEventListener(
        "abort",
        () => reject(new DOMException("aborted", "AbortError")),
        { once: true },
      );
      pending.push({ key, resolve });
    });
  }) as typeof fetch;
  return {
    calls,
    pending,
    restore: () => {
      globalThis.fetch = original;
    },
  };
}

test("P8 评审 P1: 在途读只在最后一个消费者离开时废弃，废弃后不会被重新 join", async () => {
  clearHttpCache();
  setHttpPrincipal("review-user");
  const stub = controlledFetch();
  try {
    const shared = "/api/v1/projects/p1/snippets?limit=20";
    const first = new AbortController();
    const aborted = requestJson(shared, { signal: first.signal });
    const survivor = requestJson(shared);
    assert.equal(stub.calls.length, 1, "same read is shared in flight");

    // 还有消费者需要它：单个调用方中止只拒绝该调用方，共享 fetch 继续。
    first.abort();
    await assert.rejects(
      aborted,
      (error: Error) => error.name === "AbortError",
    );
    const lateJoiner = requestJson(shared);
    assert.equal(stub.calls.length, 1, "the surviving read is still shared");
    stub.pending[0].resolve(Response.json({ items: ["shared"] }));
    assert.deepEqual((await survivor).data, { items: ["shared"] });
    assert.deepEqual((await lateJoiner).data, { items: ["shared"] });

    // 最后一个消费者离开：条目立即废弃。与 StrictMode 的 setup→cleanup→setup、
    // 以及 Snippet 列表「中止上一请求后立即重发」一致，中止与重发在同一同步段，
    // 被中止条目的 rejection 尚未 settle、仍留在 inflight 表里。
    const doomedURL = "/api/v1/projects/p1/snippets?limit=40";
    const only = new AbortController();
    const doomed = requestJson(doomedURL, { signal: only.signal });
    only.abort();
    const remarried = requestJson(doomedURL);
    assert.equal(
      stub.calls.length,
      3,
      "a read issued after the abort must start fresh, not join the doomed entry",
    );
    await assert.rejects(doomed, (error: Error) => error.name === "AbortError");
    stub.pending[2].resolve(Response.json({ items: ["fresh"] }));
    assert.deepEqual((await remarried).data, { items: ["fresh"] });
  } finally {
    stub.restore();
    clearHttpCache();
    setHttpPrincipal(null);
  }
});

test("P8 评审 P1: 写入提交前已在途的旧读不回填缓存，也不被写后的读 join", async () => {
  clearHttpCache();
  setHttpPrincipal("review-user");
  const stub = controlledFetch();
  try {
    const list = "/api/v1/projects/p1/snippets?limit=20";
    const stale = requestJson(list, { cacheTtlMs: 5_000 });
    assert.equal(stub.calls.length, 1);

    const write = requestJson("/api/v1/projects/p1/snippets", {
      method: "POST",
      body: "{}",
    });
    stub.pending[1].resolve(Response.json({ id: "s-new" }, { status: 201 }));
    await write;

    const fresh = requestJson(list, { cacheTtlMs: 5_000 });
    assert.equal(
      stub.calls.length,
      3,
      "a read issued after the write must not join the pre-write read",
    );

    stub.pending[0].resolve(Response.json({ items: ["before"] }));
    stub.pending[2].resolve(Response.json({ items: ["after"] }));
    assert.deepEqual((await stale).data, { items: ["before"] });
    assert.deepEqual((await fresh).data, { items: ["after"] });

    const cached = await requestJson(list, { cacheTtlMs: 5_000 });
    assert.equal(stub.calls.length, 3, "the post-write read is cached");
    assert.deepEqual(
      cached.data,
      { items: ["after"] },
      "the pre-write payload must never reach the TTL cache",
    );
  } finally {
    stub.restore();
    clearHttpCache();
    setHttpPrincipal(null);
  }
});

// ---------------------------------------------------------------------------
// P2：行级 memo 的两个前提被打破
// ---------------------------------------------------------------------------

test("P8 评审 P2: DataTable 调用点的 getRowProps 是稳定引用，不再被内联函数击穿行级 memo", () => {
  // DataTableRowView 的比较器要求 prev.getRowProps === next.getRowProps；渲染里内联
  // 的箭头函数每次都是新引用，会让该表格的所有行在每次渲染时重绘。
  const offenders: string[] = [];
  for (const file of sourceFiles(srcRoot)) {
    if (!file.endsWith(".tsx")) continue;
    fs.readFileSync(file, "utf8")
      .split("\n")
      .forEach((line, index) => {
        if (!line.includes("getRowProps={")) return;
        if (/getRowProps=\{\s*[A-Za-z_$][\w$]*\s*\}/.test(line)) return;
        offenders.push(
          `${path.relative(srcRoot, file)}:${index + 1}  ${line.trim()}`,
        );
      });
  }
  assert.deepEqual(
    offenders,
    [],
    "getRowProps 必须传模块级常量或 useCallback，不能在 JSX 里内联",
  );
});

test("P8 评审 P2: 通知页两个列定义 memo 的依赖覆盖闭包读取的状态", () => {
  // 列数组被 memo 后，cell 闭包拿到的是 memo 上次执行时的状态：投递表的渠道/订阅名
  // 读不到异步加载的 subscriptions，订阅表的最近投递与行内 busy 状态永远停在初值。
  const source = fs.readFileSync(
    path.join(
      srcRoot,
      "components/notifications/notification-parts/useNotificationsData.tsx",
    ),
    "utf8",
  );
  const depsOf = (name: string): string => {
    const match = source.match(
      new RegExp(
        `const ${name}:[^=]*=\\s+useMemo<[\\s\\S]*?\\n\\s+(\\[[^\\]]*\\]),\\s*\\n\\s*\\);`,
      ),
    );
    assert.ok(match, `${name} must stay a useMemo column definition`);
    return match[1];
  };
  assert.equal(
    depsOf("subscriptionColumns"),
    "[archivedReadOnly, busySubscriptionId, deliveries]",
  );
  assert.equal(depsOf("deliveryColumns"), "[subscriptions]");
  assert.match(
    source,
    /subscriptionActions\.current\.toggleEnabled\(subscription\)/,
  );
  assert.match(source, /subscriptionActions\.current\.runTest\(subscription\)/);
});
