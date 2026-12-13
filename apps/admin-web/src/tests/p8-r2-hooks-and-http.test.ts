import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { createRequire } from "node:module";
import * as ReactMod from "react";
import * as ReactDomClientMod from "react-dom/client";
import { createServer, type ViteDevServer } from "vite";
import {
  clearHttpCache,
  requestJson,
  setHttpPrincipal,
} from "../services/http.ts";
import type { Project } from "../types.ts";
import type {
  SiteService,
  Site,
  SiteContext,
} from "../services/siteService.ts";
import type { SiteDistributionService } from "../services/siteDistributionService.ts";
import type { PermissionService } from "../services/permissionService.ts";
import type {
  ApiDefinitionService,
  CoreApiDefinition,
} from "../services/apiDefinitionService.ts";
import type { TrashService } from "../services/trashService.ts";

const adminRoot = path.resolve(import.meta.dirname, "../..");
const uiRequire = createRequire(
  path.join(adminRoot, "../../packages/ui/package.json"),
);
const { Window } = uiRequire("happy-dom") as {
  Window: new (options?: { url?: string }) => {
    HTMLElement: typeof HTMLElement;
    [key: string]: unknown;
  };
};

function installDom() {
  const win = new Window({ url: "http://localhost:5173/" });
  if (typeof win.ResizeObserver === "undefined") {
    class MockResizeObserver {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
    win.ResizeObserver = MockResizeObserver;
  }
  const proto = win.HTMLElement.prototype as unknown as Record<string, unknown>;
  if (!proto.scrollIntoView) proto.scrollIntoView = () => {};
  if (!proto.hasPointerCapture) proto.hasPointerCapture = () => false;
  if (!proto.setPointerCapture) proto.setPointerCapture = () => {};
  if (!proto.releasePointerCapture) proto.releasePointerCapture = () => {};

  const globals = [
    "window",
    "document",
    "navigator",
    "HTMLElement",
    "HTMLButtonElement",
    "HTMLInputElement",
    "HTMLTextAreaElement",
    "HTMLSelectElement",
    "HTMLFormElement",
    "Element",
    "Node",
    "NodeFilter",
    "DocumentFragment",
    "TreeWalker",
    "DOMRect",
    "HTMLAnchorElement",
    "HTMLDivElement",
    "HTMLSpanElement",
    "SVGElement",
    "Event",
    "CustomEvent",
    "MouseEvent",
    "KeyboardEvent",
    "PointerEvent",
    "FocusEvent",
    "InputEvent",
    "MutationObserver",
    "ResizeObserver",
    "getComputedStyle",
    "requestAnimationFrame",
    "cancelAnimationFrame",
    "matchMedia",
    "localStorage",
    "FormData",
  ] as const;

  for (const key of globals) {
    const value = key === "window" ? win : win[key];
    if (value !== undefined) {
      Object.defineProperty(globalThis, key, {
        configurable: true,
        writable: true,
        value:
          typeof value === "function" && !/^[A-Z]/.test(key)
            ? (value as (...args: unknown[]) => unknown).bind(win)
            : value,
      });
    }
  }
  (
    globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true;
}

let viteServer: ViteDevServer | null = null;
let SiteManagementView: ReactMod.ComponentType<Record<string, unknown>>;
let MembersPermissionsView: ReactMod.ComponentType<Record<string, unknown>>;
let SiteSourcesTab: ReactMod.ComponentType<Record<string, unknown>>;
let ApiDefinitionManagementView: ReactMod.ComponentType<
  Record<string, unknown>
>;

before(async () => {
  installDom();
  viteServer = await createServer({
    root: adminRoot,
    server: { middlewareMode: true },
    appType: "custom",
    logLevel: "silent",
  });
  ({ SiteManagementView } = (await viteServer.ssrLoadModule(
    "/src/components/sites/SiteManagementView.tsx",
  )) as { SiteManagementView: typeof SiteManagementView });
  ({ MembersPermissionsView } = (await viteServer.ssrLoadModule(
    "/src/components/members/MembersPermissionsView.tsx",
  )) as { MembersPermissionsView: typeof MembersPermissionsView });
  ({ SiteSourcesTab } = (await viteServer.ssrLoadModule(
    "/src/components/sites/SiteSourcesTab.tsx",
  )) as { SiteSourcesTab: typeof SiteSourcesTab });
  ({ ApiDefinitionManagementView } = (await viteServer.ssrLoadModule(
    "/src/components/api/ApiDefinitionManagementView.tsx",
  )) as {
    ApiDefinitionManagementView: typeof ApiDefinitionManagementView;
  });
});

after(async () => {
  await viteServer?.close();
});

const PROJECT = {
  id: "proj-1",
  orgId: "org-1",
  code: "DF",
  name: "DocFabric Docs",
  description: "",
  team: "",
  contentCount: 0,
  sitesCount: 0,
  sites: [],
  risksCount: 0,
  membersCount: 0,
  lastVisited: "",
  lastUpdated: "",
  status: "active",
  defaultLocale: "zh-CN",
} satisfies Project;

function makeSite(siteId = "site-1"): Site {
  return {
    siteId,
    projectId: PROJECT.id,
    slug: "help-center",
    accessMode: "public",
    lifecycle: "active",
    ownerUserId: "u-admin",
    ownerDisplayName: "Admin",
    currentPublicationId: null,
    currentBuildId: null,
    currentSnapshotNo: null,
    draft: {
      name: "帮助中心",
      slug: "help-center",
      template: "help-center",
      accessMode: "public",
      canonicalUrl: "https://docs.example.com",
      themePreset: "default",
      sources: [],
    },
    entrypoints: [],
    updatedAt: "2026-12-13T00:00:00Z",
    etag: '"site-etag-1"',
  } as unknown as Site;
}

async function flushEffects() {
  await ReactMod.act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 25));
  });
}

function withMockFetch(
  handler: (url: string, init?: RequestInit) => Response | Promise<Response>,
) {
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input.toString();
    return handler(url, init);
  }) as typeof fetch;
  return () => {
    globalThis.fetch = original;
  };
}

test("P8 评审回归 P0: SiteManagementView 经历 loading -> list -> detail -> list 不触发 Rules of Hooks 崩溃", async () => {
  const site = makeSite();
  const context: SiteContext = {
    project: {
      id: PROJECT.id,
      name: PROJECT.name,
      slug: "docfabric-docs",
      lifecycle: "active",
      authorization: { principalId: "u-admin", role: "administrator" },
    },
    sites: [site],
    pins: { value: { siteIds: [] }, etag: '"pins-1"' },
  } as unknown as SiteContext;

  let resolveLoad!: (ctx: SiteContext) => void;
  const siteService = {
    load: () =>
      new Promise<SiteContext>((resolve) => {
        resolveLoad = resolve;
      }),
    get: async () => ({ value: site, etag: '"site-etag-1"' }),
    overview: async () => ({
      value: { counts: { builds: 0, publications: 0 } },
      etag: '"ov-1"',
    }),
  } as unknown as SiteService;

  const distributionService = {
    get: async () => ({
      value: {
        llmsTxtEnabled: false,
        llmsFullTxtEnabled: false,
        markdownEndpointsEnabled: false,
        robotsDisallowAll: false,
      },
      etag: '"dist-1"',
    }),
  } as unknown as SiteDistributionService;

  const restoreFetch = withMockFetch(() =>
    Response.json({ items: [], nextCursor: null }),
  );
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = ReactDomClientMod.createRoot(container);

  try {
    await ReactMod.act(async () => {
      root.render(
        ReactMod.createElement(SiteManagementView, {
          currentProject: PROJECT,
          service: siteService,
          distributionService,
          demo: false,
        }),
      );
    });
    assert.ok(
      container.querySelector('[aria-label="正在加载发布站点…"]'),
      "初始应渲染加载态",
    );

    await ReactMod.act(async () => {
      resolveLoad(context);
      await Promise.resolve();
    });
    await flushEffects();
    assert.ok(container.textContent?.includes("帮助中心"));

    const openBtn = [...container.querySelectorAll("button")].find((btn) =>
      btn.textContent?.includes("帮助中心"),
    );
    assert.ok(openBtn, "站点列表行打开按钮存在");
    await ReactMod.act(async () => {
      openBtn.click();
    });
    await flushEffects();

    const backBtn = [...container.querySelectorAll("button")].find((btn) =>
      btn.textContent?.includes("返回"),
    );
    assert.ok(backBtn, "站点详情返回按钮存在");
    await ReactMod.act(async () => {
      backBtn.click();
    });
    await flushEffects();
    assert.ok(container.textContent?.includes("帮助中心"));
  } finally {
    await ReactMod.act(async () => {
      root.unmount();
    });
    container.remove();
    restoreFetch();
  }
});

test("P8 评审回归 P0: MembersPermissionsView 经历 loading -> loaded 不触发 Rules of Hooks 崩溃", async () => {
  let resolvePerm!: (res: unknown) => void;
  const permService = {
    getPermissions: () =>
      new Promise((resolve) => {
        resolvePerm = resolve;
      }),
  } as unknown as PermissionService;

  const restoreFetch = withMockFetch((url) => {
    if (url.includes("/members")) {
      return Response.json({
        items: [
          {
            userId: "u-admin",
            displayName: "Admin",
            role: "administrator",
            sources: [
              {
                kind: "direct",
                scope: "project",
                scopeId: PROJECT.id,
                role: "administrator",
              },
            ],
          },
        ],
        nextCursor: null,
      });
    }
    return Response.json({ items: [], nextCursor: null });
  });

  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = ReactDomClientMod.createRoot(container);
  try {
    await ReactMod.act(async () => {
      root.render(
        ReactMod.createElement(MembersPermissionsView, {
          currentProject: PROJECT,
          service: permService,
          demo: false,
        }),
      );
    });
    assert.ok(
      container.querySelector('[aria-label="正在加载项目成员与权限…"]'),
      "初始应渲染加载态",
    );

    await ReactMod.act(async () => {
      resolvePerm({
        value: {
          scope: "project",
          scopeId: PROJECT.id,
          mode: "inherit",
          actions: ["manage_permissions"],
          effectiveRole: "administrator",
          sources: [
            {
              kind: "direct",
              scope: "project",
              scopeId: PROJECT.id,
              role: "administrator",
              inherited: false,
            },
          ],
          members: [],
          teamGrants: [],
        },
        etag: '"perm-1"',
      });
      await Promise.resolve();
    });
    await flushEffects();
    assert.ok(container.textContent?.includes("Admin"));
  } finally {
    await ReactMod.act(async () => {
      root.unmount();
    });
    container.remove();
    restoreFetch();
  }
});

test("P8 评审回归 P0: SiteSourcesTab 经历 loading -> loaded 不触发 Rules of Hooks 崩溃", async () => {
  clearHttpCache();
  setHttpPrincipal("hooks-test");
  let releaseSources!: () => void;
  const gate = new Promise<void>((resolve) => {
    releaseSources = resolve;
  });

  const restoreFetch = withMockFetch(async (url) => {
    if (url.endsWith("/sources")) {
      await gate;
      return Response.json(
        { sources: [] },
        { status: 200, headers: { etag: '"src-1"' } },
      );
    }
    if (url.endsWith("/sources/resolution")) {
      return Response.json({
        rawReferences: 0,
        dedupedCandidates: 0,
        archivedSpaces: [],
        missingLocalePolicy: "warn",
        locales: [],
        warnings: [],
        sources: [],
      });
    }
    return Response.json({ items: [], nextCursor: null });
  });

  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = ReactDomClientMod.createRoot(container);
  try {
    await ReactMod.act(async () => {
      root.render(
        ReactMod.createElement(SiteSourcesTab, {
          projectId: PROJECT.id,
          site: { value: makeSite(), etag: '"site-1"' },
        }),
      );
    });
    assert.ok(
      container.querySelector('[aria-label="正在加载内容来源…"]'),
      "初始应渲染加载态",
    );

    await ReactMod.act(async () => {
      releaseSources();
      await Promise.resolve();
    });
    await flushEffects();
    assert.ok(container.textContent?.includes("尚未配置内容来源"));
  } finally {
    await ReactMod.act(async () => {
      root.unmount();
    });
    container.remove();
    restoreFetch();
    clearHttpCache();
    setHttpPrincipal(null);
  }
});

test("P8 评审回归 P1: ApiDefinitionManagementView 异步更新为 viewer 后禁用删除按钮", async () => {
  clearHttpCache();
  setHttpPrincipal("api-role-test");
  const def: CoreApiDefinition = {
    apiDefinitionId: "api-1",
    projectId: PROJECT.id,
    name: "Users API",
    slug: "users-api",
    description: "",
    lifecycle: "active",
    latestRevision: null,
    revisionCount: 0,
    createdAt: "2026-12-13T00:00:00Z",
    updatedAt: "2026-12-13T00:00:00Z",
  } as unknown as CoreApiDefinition;
  let resolveProject!: (res: Response) => void;
  const apiService = {
    listApiDefinitions: async () => ({ items: [def], nextCursor: null }),
  } as unknown as ApiDefinitionService;
  const trashService = {
    listProjectApiDefinitionTrash: async () => ({
      items: [],
      nextCursor: null,
    }),
  } as unknown as TrashService;

  const restoreFetch = withMockFetch((url) => {
    if (url.endsWith(`/projects/${PROJECT.id}`)) {
      return new Promise<Response>((resolve) => {
        resolveProject = resolve;
      });
    }
    return Response.json({ items: [], nextCursor: null });
  });

  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = ReactDomClientMod.createRoot(container);
  try {
    await ReactMod.act(async () => {
      root.render(
        ReactMod.createElement(ApiDefinitionManagementView, {
          currentProject: PROJECT,
          apiDefinitionService: apiService,
          trashService,
          onOpenDefinition: () => {},
        }),
      );
    });
    await ReactMod.act(async () => {
      resolveProject(
        Response.json({
          id: PROJECT.id,
          name: PROJECT.name,
          slug: "docfabric-docs",
          lifecycle: "active",
          defaultLocale: "zh-CN",
          supportedLocales: ["zh-CN"],
          authorization: { principalId: "u-viewer", role: "viewer" },
        }),
      );
      await Promise.resolve();
    });
    await flushEffects();

    const trigger = container.querySelector<HTMLButtonElement>(
      'button[aria-label="更多操作：Users API"]',
    );
    assert.ok(trigger, "存在行溢出操作按钮");
    await ReactMod.act(async () => {
      trigger.dispatchEvent(
        new window.PointerEvent("pointerdown", { bubbles: true, button: 0 }),
      );
      trigger.click();
    });
    await flushEffects();
    const deleteItem = document.querySelector<HTMLElement>(
      '[data-testid="delete-api-api-1"]',
    );
    assert.ok(deleteItem, "打开溢出菜单后渲染删除项");
    assert.equal(
      deleteItem.getAttribute("aria-disabled"),
      "true",
      "role 异步更新为 viewer 后删除菜单项必须被禁用",
    );
  } finally {
    await ReactMod.act(async () => {
      root.unmount();
    });
    container.remove();
    restoreFetch();
    clearHttpCache();
    setHttpPrincipal(null);
  }
});

test("P8 评审回归 P2: setHttpPrincipal 递增 globalEpoch 且已中止 signal 不触发 fetch", async () => {
  clearHttpCache();
  setHttpPrincipal("user-a");
  const calls: string[] = [];
  const pending: Array<(res: Response) => void> = [];
  const original = globalThis.fetch;
  globalThis.fetch = ((input: RequestInfo | URL) => {
    calls.push(String(input));
    return new Promise<Response>((resolve) => {
      pending.push(resolve);
    });
  }) as typeof fetch;

  try {
    const preAbort = new AbortController();
    preAbort.abort();
    await assert.rejects(
      requestJson("/api/v1/projects/p1/counts", { signal: preAbort.signal }),
      (error: Error) => error.name === "AbortError",
    );
    assert.equal(calls.length, 0, "已中止的 signal 不应发出网络请求");

    const inflightA = requestJson("/api/v1/projects/p1/counts", {
      cacheTtlMs: 5_000,
    });
    assert.equal(calls.length, 1);
    setHttpPrincipal("user-b");
    setHttpPrincipal("user-a");
    pending[0](Response.json({ spaces: 1 }));
    await inflightA;

    const afterSwitch = requestJson("/api/v1/projects/p1/counts", {
      cacheTtlMs: 5_000,
    });
    assert.equal(
      calls.length,
      2,
      "跨 setHttpPrincipal 切换的在途旧读不得回填缓存",
    );
    pending[1](Response.json({ spaces: 2 }));
    assert.deepEqual((await afterSwitch).data, { spaces: 2 });
  } finally {
    globalThis.fetch = original;
    clearHttpCache();
    setHttpPrincipal(null);
  }
});
