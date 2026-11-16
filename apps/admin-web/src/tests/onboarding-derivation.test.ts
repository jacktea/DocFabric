import test from "node:test";
import assert from "node:assert/strict";
import type { Site } from "../services/siteService.ts";
import type { components } from "@docfabric/core-client";
import {
  DRAFT_SCAN_WINDOW,
  activationStep,
  applySkips,
  deriveOnboardingSteps,
  draftBodyHasAssetReference,
  localStoragePreferences,
  onboardingProgress,
  pickTargetSite,
  siteConfigSteps,
  themeNonEmptyEntries,
  type CoreDocument,
  type CoreProject,
  type CoreSpace,
  type DraftScanResult,
  type OnboardingBase,
  type SiteSignals,
} from "../services/onboardingService.ts";

type Schemas = components["schemas"];

const authorization: CoreProject["authorization"] = {
  principalId: "user-1",
  organizationId: "org-1",
  projectId: "project-a",
  spaceId: null,
  role: "administrator",
};

function project(): CoreProject {
  return {
    projectId: "project-a",
    organizationId: "org-1",
    name: "AirPLM",
    lifecycle: "active",
    defaultLocale: "zh-CN",
    defaultProductVersionId: null,
    authorization,
  };
}

function space(
  id: string,
  lifecycle: "active" | "archived" = "active",
): CoreSpace {
  return {
    spaceId: id,
    projectId: "project-a",
    name: id,
    slug: id,
    description: "",
    defaultAudience: "Customer",
    defaultLocale: null,
    ownerTeamId: null,
    ownerUserId: null,
    lifecycle,
    authorization,
  };
}

function document(
  id: string,
  options: {
    editorialState?: Schemas["Document"]["variants"][number]["editorialState"];
    approvedRevision?: number | null;
  } = {},
): CoreDocument {
  return {
    documentId: id,
    projectId: "project-a",
    spaceId: "space-1",
    membership: { collectionIds: [], primaryCollectionId: null },
    variants: [
      {
        locale: "zh-CN",
        title: id,
        editorialState: options.editorialState ?? "draft",
        approvedRevision: options.approvedRevision ?? null,
        reviewRevision: null,
      },
    ],
    authorization,
  };
}

function site(overrides: Partial<Site> = {}): Site {
  return {
    siteId: "site-a",
    projectId: "project-a",
    ownerUserId: "user-1",
    lifecycle: "active",
    servingState: "serving",
    currentPublicationId: null,
    draft: {
      name: "帮助中心",
      description: "",
      basePath: "/",
      canonicalUrl: "",
      defaultLocale: "zh-CN",
      enabledLocales: ["zh-CN"],
      missingLocalePolicy: "hide",
      fallbackLocale: null,
      productVersionId: null,
      accessMode: "public",
      themePreset: "help-center",
    },
    authorization: {
      principalId: "user-1",
      organizationId: "org-1",
      projectId: "project-a",
      spaceId: "",
      role: "administrator",
    },
    ...overrides,
  };
}

function base(overrides: Partial<OnboardingBase> = {}): OnboardingBase {
  return {
    project: project(),
    spaces: [],
    documents: [],
    assets: [],
    sites: [],
    ...overrides,
  };
}

function signals(overrides: Partial<SiteSignals> = {}): SiteSignals {
  return {
    sourceCount: 0,
    navigationNodeCount: 0,
    themeOverrideTokens: 0,
    preview: null,
    publications: [],
    latestBuildStates: null,
    ...overrides,
  };
}

function scan(overrides: Partial<DraftScanResult> = {}): DraftScanResult {
  return { found: false, scanned: 0, unverifiable: 0, window: 0, ...overrides };
}

function snapshot(id: string): Schemas["PublicationSnapshot"] {
  return {
    publicationId: id,
    siteId: "site-a",
    projectId: "project-a",
    createdByUserId: "user-1",
    createdAt: "2026-10-30T00:00:00Z",
    summary: {
      rawReferences: 1,
      dedupedCandidates: 1,
      visible: 1,
      fallback: 0,
      hidden: 0,
      hiddenMissingLocale: 0,
      hiddenNoApprovedRevision: 0,
      excludedVersionMismatch: 0,
      excludedArchivedVariant: 0,
      archivedSpaces: 0,
      navDroppedPages: 0,
      navigationTrees: 1,
      snippets: 0,
      assets: 0,
    },
  };
}

function preview(id: string, stale = false): Schemas["SitePreviewSummary"] {
  return {
    previewId: id,
    siteId: "site-a",
    projectId: "project-a",
    publicationId: "pub-1",
    createdAt: "2026-10-30T00:00:00Z",
    createdByUserId: "user-1",
    stale,
    staleReasons: stale ? ["content_changed"] : [],
  };
}

function stepMap(steps: ReturnType<typeof deriveOnboardingSteps>) {
  return new Map(steps.map((s) => [s.id, s]));
}

test("draft asset detection walks nested blocks for image and attachment references", () => {
  const image: Schemas["KDoc"] = {
    schema: "kdoc",
    version: 1,
    type: "document",
    content: [
      {
        type: "paragraph",
        id: "p1",
        content: [{ type: "text", text: "正文" }],
      },
      {
        type: "image",
        id: "img1",
        attrs: { assetId: "asset-1", altText: "架构图" },
      },
    ],
  };
  assert.equal(draftBodyHasAssetReference(image), true);
  const nested: Schemas["KDoc"] = {
    schema: "kdoc",
    version: 1,
    type: "document",
    content: [
      {
        type: "blockquote",
        id: "q1",
        content: [
          {
            type: "bulletList",
            id: "l1",
            content: [
              {
                type: "listItem",
                id: "li1",
                content: [
                  {
                    type: "attachment",
                    id: "att1",
                    attrs: { assetId: "asset-2" },
                  },
                ],
              },
            ],
          },
        ],
      },
    ],
  };
  assert.equal(draftBodyHasAssetReference(nested), true);
  const plain: Schemas["KDoc"] = {
    schema: "kdoc",
    version: 1,
    type: "document",
    content: [{ type: "heading", id: "h1", attrs: { level: 1 }, content: [] }],
  };
  assert.equal(draftBodyHasAssetReference(plain), false);
  assert.equal(draftBodyHasAssetReference(null), false);
  // 空 assetId 的引用不算素材引用
  const emptyAsset: Schemas["KDoc"] = {
    schema: "kdoc",
    version: 1,
    type: "document",
    content: [{ type: "image", id: "img2", attrs: { assetId: "" } }],
  };
  assert.equal(draftBodyHasAssetReference(emptyAsset), false);
});

test("empty project derives step 1 done and the rest pending without faking", () => {
  const steps = deriveOnboardingSteps(base(), null, null);
  assert.equal(steps.length, 10);
  const map = stepMap(steps);
  assert.equal(map.get("project")?.status, "done");
  for (const id of [
    "space",
    "document",
    "asset-content",
    "review",
    "site",
    "sources-navigation",
    "theme",
    "preview",
    "activate",
  ] as const) {
    assert.equal(map.get(id)?.status, "pending", id);
  }
  const progress = onboardingProgress(steps);
  assert.equal(progress.doneCount, 1);
  assert.equal(progress.complete, false);
  assert.equal(progress.current, "space");
});

test("fully realized resources derive ten real done steps", () => {
  const b = base({
    spaces: [space("space-1")],
    documents: [document("doc-1", { approvedRevision: 1 })],
    assets: [
      {
        assetId: "asset-1",
        projectId: "project-a",
        name: "diagram",
        defaultAltText: "图",
        currentVersion: 1,
        authorization,
      },
    ],
    sites: [site({ currentPublicationId: "pub-current" })],
  });
  const c = scan({ found: true, scanned: 1, window: 1 });
  const s = signals({
    sourceCount: 1,
    navigationNodeCount: 2,
    themeOverrideTokens: 3,
    preview: [preview("prev-1")],
    publications: [snapshot("pub-1")],
  });
  const steps = deriveOnboardingSteps(b, c, s);
  const progress = onboardingProgress(steps);
  assert.equal(progress.doneCount, 10);
  assert.equal(progress.complete, true);
  assert.equal(progress.current, null);
  const map = stepMap(steps);
  assert.equal(map.get("activate")?.status, "done");
  assert.match(map.get("activate")?.detail ?? "", /pub-current/);
});

test("step 4 reports the honest scan window instead of claiming full coverage", () => {
  const docs = Array.from({ length: DRAFT_SCAN_WINDOW + 4 }, (_, i) =>
    document(`doc-${i}`),
  );
  const c = scan({
    found: false,
    scanned: DRAFT_SCAN_WINDOW,
    unverifiable: 2,
    window: DRAFT_SCAN_WINDOW,
  });
  const steps = deriveOnboardingSteps(base({ documents: docs }), c, null);
  const step = stepMap(steps).get("asset-content");
  assert.equal(step?.status, "pending");
  assert.match(step?.detail ?? "", /前 10 篇/);
  assert.match(step?.detail ?? "", /2 篇无权读取/);
  // 全部无权读取 → 无法核验，不伪造
  const blocked = scan({
    found: false,
    scanned: 3,
    unverifiable: 3,
    window: 3,
  });
  const blockedSteps = deriveOnboardingSteps(
    base({ documents: docs.slice(0, 3) }),
    blocked,
    null,
  );
  assert.equal(
    stepMap(blockedSteps).get("asset-content")?.status,
    "unverifiable",
  );
});

test("skip marks pending steps without faking completion", () => {
  const steps = deriveOnboardingSteps(base(), null, null);
  const skipped = applySkips(steps, ["theme", "preview"]);
  const map = stepMap(skipped);
  assert.equal(map.get("theme")?.status, "skipped");
  assert.equal(map.get("preview")?.status, "skipped");
  assert.equal(map.get("project")?.status, "done");
  const progress = onboardingProgress(skipped);
  assert.equal(progress.doneCount, 1);
  assert.equal(progress.complete, false);
  // done 与 unverifiable 不可被跳过覆盖
  const mixed = stepMap(
    applySkips(
      deriveOnboardingSteps(
        base({ documents: [document("doc-1")], sites: [site({})] }),
        scan({ found: true, scanned: 1, window: 1 }),
        signals({ sourceCount: null, navigationNodeCount: null }),
      ),
      ["project", "asset-content", "sources-navigation"],
    ),
  );
  assert.equal(mixed.get("project")?.status, "done");
  assert.equal(mixed.get("asset-content")?.status, "done");
  assert.equal(mixed.get("sources-navigation")?.status, "unverifiable");
});

test("theme step counts explicit overrides only, not the creation template preset", () => {
  const s = site({});
  assert.equal(s.draft.themePreset, "help-center");
  const pending = deriveOnboardingSteps(
    base({ sites: [s] }),
    null,
    signals({ themeOverrideTokens: 0 }),
  );
  assert.equal(stepMap(pending).get("theme")?.status, "pending");
  const done = deriveOnboardingSteps(
    base({ sites: [s] }),
    null,
    signals({ themeOverrideTokens: 2 }),
  );
  assert.equal(stepMap(done).get("theme")?.status, "done");
  assert.equal(
    themeNonEmptyEntries({
      brandPrimary: "#4338CA",
      pageBackground: null,
      bodyText: null,
      bodyLink: null,
      sidebarBackground: null,
      mutedText: null,
      borderDivider: null,
      containerBackground: null,
    }),
    1,
  );
});

test("activation derives from the exact pointer and honest serving state", () => {
  const active = activationStep(
    site({ currentPublicationId: "pub-9" }),
    [],
    [],
  );
  assert.equal(active.status, "done");
  assert.match(active.detail, /pub-9/);
  const deactivated = activationStep(
    site({ currentPublicationId: "pub-9", servingState: "deactivated" }),
    [],
    [],
  );
  assert.equal(deactivated.status, "done");
  assert.match(deactivated.detail, /已停用/);
  assert.match(deactivated.detail, /无恢复入口/);
  // 无指针 + 有成功构建 → 进行中
  const built = activationStep(
    site({}),
    [snapshot("pub-1")],
    ["succeeded", "failed"],
  );
  assert.equal(built.status, "partial");
  assert.match(built.detail, /构建成功/);
  // 无指针 + 无构建 → 进行中（快照已生成）
  const unbuilt = activationStep(site({}), [snapshot("pub-1")], null);
  assert.equal(unbuilt.status, "partial");
  assert.match(unbuilt.detail, /尚无成功构建/);
  // 读取被拒 → 无法核验
  const blocked = activationStep(site({}), null, null);
  assert.equal(blocked.status, "unverifiable");
  // 空列表 → 未开始
  assert.equal(activationStep(site({}), [], null).status, "pending");
});

test("site config steps surface unverifiable reads and the target site name", () => {
  const s = site({});
  assert.equal(pickTargetSite([s]), s);
  const steps = siteConfigSteps(
    s,
    signals({
      sourceCount: null,
      navigationNodeCount: 1,
      preview: null,
    }),
  );
  const map = stepMap(steps);
  assert.equal(map.get("sources-navigation")?.status, "unverifiable");
  assert.equal(map.get("preview")?.status, "unverifiable");
  assert.equal(map.get("theme")?.status, "pending");
  assert.match(map.get("theme")?.detail ?? "", /帮助中心/);
  // 停用站点在站点步骤如实呈现
  const deactivatedSite = site({ servingState: "deactivated" });
  const siteStep = stepMap(
    deriveOnboardingSteps(base({ sites: [deactivatedSite] }), null, null),
  ).get("site");
  assert.match(siteStep?.detail ?? "", /已停用/);
});

test("preview step derives from summary records: none pending, any done, stale noted", () => {
  const s = site({});
  const none = siteConfigSteps(s, signals({ preview: [] }));
  const noneStep = stepMap(none).get("preview");
  assert.equal(noneStep?.status, "pending");
  assert.match(noneStep?.detail ?? "", /尚未生成草稿预览/);
  const fresh = siteConfigSteps(s, signals({ preview: [preview("p1")] }));
  const freshStep = stepMap(fresh).get("preview");
  assert.equal(freshStep?.status, "done");
  assert.match(freshStep?.detail ?? "", /1 条草稿预览记录/);
  assert.match(freshStep?.detail ?? "", /基于当前内容/);
  const staleOnly = siteConfigSteps(
    s,
    signals({ preview: [preview("p1", true), preview("p2", true)] }),
  );
  const staleStep = stepMap(staleOnly).get("preview");
  assert.equal(staleStep?.status, "done");
  assert.match(staleStep?.detail ?? "", /均已过期/);
});

test("partial config derives in-progress sources step", () => {
  const steps = siteConfigSteps(site({}), signals({ sourceCount: 1 }));
  const map = stepMap(steps);
  assert.equal(map.get("sources-navigation")?.status, "partial");
});

test("preferences store skip and pause per project without touching business state", () => {
  const store = new Map<string, string>();
  const fakeStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
  } as Storage;
  const prefs = localStoragePreferences("project-a", fakeStorage);
  assert.deepEqual(prefs.skipped(), []);
  assert.equal(prefs.paused(), false);
  prefs.skip("theme");
  prefs.skip("theme");
  assert.deepEqual(prefs.skipped(), ["theme"]);
  prefs.pause();
  assert.equal(prefs.paused(), true);
  const reloaded = localStoragePreferences("project-a", fakeStorage);
  assert.deepEqual(reloaded.skipped(), ["theme"]);
  assert.equal(reloaded.paused(), true);
  reloaded.unskip("theme");
  assert.deepEqual(reloaded.skipped(), []);
  reloaded.resume();
  assert.equal(reloaded.paused(), false);
  // 非法存储内容被安全忽略
  store.set("docfabric-onboarding-skip-project-a", "not-json");
  assert.deepEqual(
    localStoragePreferences("project-a", fakeStorage).skipped(),
    [],
  );
});
