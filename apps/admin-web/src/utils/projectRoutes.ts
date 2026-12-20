/**
 * Project-scoped Hash Route Parser & Builders (ADR-056)
 *
 * 规范路由：
 * - #/projects/{projectId}/spaces
 * - #/projects/{projectId}/spaces/{spaceId}
 * - #/projects/{projectId}/spaces/{spaceId}/documents
 * - #/projects/{projectId}/spaces/{spaceId}/docs/{documentId}?locale=...
 * - #/projects/{projectId}/spaces/{spaceId}/docs/{documentId}/review?locale=...
 * - #/projects/{projectId}/spaces/{spaceId}/folders/{folderId}
 * - #/projects/{projectId}/spaces/{spaceId}/{overview|permissions|settings|trash}
 * - #/projects/{projectId}/templates
 * - #/projects/{projectId}/templates/{templateId}
 *
 * 向后兼容：
 * - #/project/{projectKey}/... 历史前缀
 * - #/projects/{projectId}/documents/{documentId}?locale=...&blockId=...&referenceType=...&targetId=...
 * - #/project/{projectId}/documents?documentId={documentId}&...
 * - #/projects/{projectId}/documents (已下线，重定向至知识空间列表或模板库)
 * - #/project/{projectId}/spaces?spaceId={spaceId}&tab={...}
 */

export type SpaceWorkspaceTab =
  "workspace" | "documents" | "overview" | "permissions" | "settings" | "trash";

export interface ParsedProjectRoute {
  scope: "org" | "project";
  projectKey: string | null;
  route: string;
  spaceId: string | null;
  spaceTab: SpaceWorkspaceTab;
  documentId: string | null;
  folderId: string | null;
  templateId: string | null;
  reviewMode: boolean;
  deepLinkDocumentId: string | null;
  queryString: string;
  query: URLSearchParams;
}

function safeDecode(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

export function parseProjectHash(hash: string): ParsedProjectRoute {
  const rawHash = hash.replace(/^#\/?/, "");
  const [path = "", queryString = ""] = rawHash.split("?");
  const query = new URLSearchParams(queryString);
  const parts = path.split("/").filter(Boolean);

  if (
    parts.length === 0 ||
    parts[0] === "org" ||
    parts[0] === "login" ||
    (parts[0] !== "project" && parts[0] !== "projects")
  ) {
    return {
      scope: "org",
      projectKey: null,
      route: "overview",
      spaceId: null,
      spaceTab: "workspace",
      documentId: null,
      folderId: null,
      templateId: null,
      reviewMode: false,
      deepLinkDocumentId: null,
      queryString,
      query,
    };
  }

  const projectKey = parts[1] ? safeDecode(parts[1]) : null;
  const rawRoute = parts[2] || "overview";
  const route = rawRoute === "versions" ? "overview" : rawRoute;

  let spaceId: string | null = query.get("spaceId");
  let spaceTab: SpaceWorkspaceTab = "workspace";
  let documentId: string | null = null;
  let folderId: string | null = null;
  let templateId: string | null = null;
  let reviewMode = false;
  let deepLinkDocumentId: string | null = null;

  const tabParam = query.get("tab");
  if (
    tabParam === "documents" ||
    tabParam === "overview" ||
    tabParam === "permissions" ||
    tabParam === "settings" ||
    tabParam === "trash"
  ) {
    spaceTab = tabParam;
  } else if (tabParam === "structure" || tabParam === "workspace") {
    spaceTab = "workspace";
  }

  if (route === "spaces") {
    if (parts[3]) {
      spaceId = safeDecode(parts[3]);
      const sub = parts[4];
      if (
        sub === "documents" ||
        sub === "overview" ||
        sub === "permissions" ||
        sub === "settings" ||
        sub === "trash"
      ) {
        spaceTab = sub;
      } else if (sub === "folders" && parts[5]) {
        spaceTab = "workspace";
        folderId = safeDecode(parts[5]);
      } else if (sub === "docs" && parts[5]) {
        spaceTab = "workspace";
        documentId = safeDecode(parts[5]);
        reviewMode = parts[6] === "review" || query.get("mode") === "review";
      } else {
        spaceTab = "workspace";
      }
    }
  } else if (route === "documents") {
    if (parts[3]) {
      deepLinkDocumentId = safeDecode(parts[3]);
    } else if (query.get("documentId")) {
      deepLinkDocumentId = query.get("documentId");
    }
  } else if (route === "templates") {
    if (parts[3]) {
      templateId = safeDecode(parts[3]);
    } else if (query.get("templateId")) {
      templateId = query.get("templateId");
    }
  }

  return {
    scope: "project",
    projectKey,
    route,
    spaceId,
    spaceTab,
    documentId,
    folderId,
    templateId,
    reviewMode,
    deepLinkDocumentId,
    queryString,
    query,
  };
}

export interface SpaceDocHashOptions {
  projectId: string;
  spaceId?: string | null;
  documentId: string;
  locale?: string | null;
  review?: boolean;
  preview?: boolean;
  demo?: boolean | "editor" | "fixture";
  scenario?: string | null;
  blockId?: string | null;
  referenceType?: string | null;
  targetId?: string | null;
  anchor?: string | null;
  revision?: number | string | null;
  targetRevision?: number | string | null;
  baseRevision?: number | string | null;
  view?: string | null;
  intent?: string | null;
  annotationThreadId?: string | null;
  extraQuery?: URLSearchParams;
}

function appendOptParam(
  params: URLSearchParams,
  key: string,
  val: string | number | null | undefined,
) {
  if (val !== undefined && val !== null && String(val) !== "") {
    params.set(key, String(val));
  }
}

export function buildSpaceWorkspaceHash(
  projectId: string,
  spaceId: string,
  options: {
    tab?: SpaceWorkspaceTab;
    demo?: boolean;
    locale?: string | null;
    subtree?: string | null;
    extraQuery?: URLSearchParams;
  } = {},
): string {
  const base = `/projects/${encodeURIComponent(projectId)}/spaces/${encodeURIComponent(spaceId)}`;
  const tabSegment =
    options.tab && options.tab !== "workspace" ? `/${options.tab}` : "";
  const params = new URLSearchParams(options.extraQuery ?? undefined);
  if (options.locale) params.set("locale", options.locale);
  if (options.subtree) params.set("subtree", options.subtree);
  if (options.demo) params.set("demo", "fixture");
  const qs = params.toString();
  return `${base}${tabSegment}${qs ? `?${qs}` : ""}`;
}

export function buildSpaceFolderHash(
  projectId: string,
  spaceId: string,
  folderId: string,
  options: { demo?: boolean; locale?: string | null } = {},
): string {
  const params = new URLSearchParams();
  if (options.locale) params.set("locale", options.locale);
  if (options.demo) params.set("demo", "fixture");
  const qs = params.toString();
  return `/projects/${encodeURIComponent(projectId)}/spaces/${encodeURIComponent(spaceId)}/folders/${encodeURIComponent(folderId)}${qs ? `?${qs}` : ""}`;
}

export function buildSpaceDocHash(options: SpaceDocHashOptions): string {
  const params = new URLSearchParams(options.extraQuery ?? undefined);
  // 清理旧文档路由专用参数，保留其余定位与模式参数
  params.delete("documentId");
  params.delete("spaceId");
  params.delete("tab");
  params.delete("context");

  appendOptParam(params, "locale", options.locale);
  if (options.demo === true || options.demo === "fixture") {
    params.set("demo", "fixture");
  } else if (options.demo === "editor") {
    params.set("demo", "editor");
  }
  if (options.preview) params.set("mode", "preview");
  if (options.review) params.set("mode", "review");
  appendOptParam(params, "scenario", options.scenario);
  appendOptParam(params, "blockId", options.blockId);
  appendOptParam(params, "referenceType", options.referenceType);
  appendOptParam(params, "targetId", options.targetId);
  appendOptParam(params, "anchor", options.anchor);
  appendOptParam(params, "revision", options.revision);
  appendOptParam(params, "targetRevision", options.targetRevision);
  appendOptParam(params, "baseRevision", options.baseRevision);
  appendOptParam(params, "view", options.view);
  appendOptParam(params, "intent", options.intent);
  appendOptParam(params, "annotationThreadId", options.annotationThreadId);

  const qs = params.toString();

  if (options.spaceId) {
    const reviewSeg = options.review ? "/review" : "";
    return `/projects/${encodeURIComponent(options.projectId)}/spaces/${encodeURIComponent(options.spaceId)}/docs/${encodeURIComponent(options.documentId)}${reviewSeg}${qs ? `?${qs}` : ""}`;
  }

  return `/projects/${encodeURIComponent(options.projectId)}/documents/${encodeURIComponent(options.documentId)}${qs ? `?${qs}` : ""}`;
}

export function buildAllDocumentsHash(projectId: string, demo = false): string {
  return `/projects/${encodeURIComponent(projectId)}/documents${demo ? "?demo=fixture" : ""}`;
}

export function buildTemplatesHash(
  projectId: string,
  options: { demo?: boolean; createDoc?: boolean } = {},
): string {
  const params = new URLSearchParams();
  if (options.createDoc) params.set("createDoc", "open");
  if (options.demo) params.set("demo", "fixture");
  const qs = params.toString();
  return `/projects/${encodeURIComponent(projectId)}/templates${qs ? `?${qs}` : ""}`;
}

export function buildTemplateEditorHash(
  projectId: string,
  templateId: string,
  options: { demo?: boolean } = {},
): string {
  const params = new URLSearchParams();
  if (options.demo) params.set("demo", "fixture");
  const qs = params.toString();
  return `/projects/${encodeURIComponent(projectId)}/templates/${encodeURIComponent(templateId)}${qs ? `?${qs}` : ""}`;
}

/**
 * Project 级非空间路由（snippets / faq / api / members / governance …）。
 * 统一以 `/projects/{projectId}/...` 规范前缀拼装，禁止再按项目名小写拼旧
 * `/project/{name}/...` 路径。
 */
export function buildProjectSectionHash(
  projectId: string,
  section: string,
  options: {
    demo?: boolean;
    query?: Record<string, string | number | null | undefined>;
  } = {},
): string {
  const params = new URLSearchParams();
  if (options.demo) params.set("demo", "fixture");
  for (const [key, value] of Object.entries(options.query ?? {})) {
    if (value !== undefined && value !== null && String(value) !== "") {
      params.set(key, String(value));
    }
  }
  const qs = params.toString();
  return `/projects/${encodeURIComponent(projectId)}/${section}${qs ? `?${qs}` : ""}`;
}

export function buildSpacesListHash(
  projectId: string,
  options: { demo?: boolean; create?: boolean } = {},
): string {
  const params = new URLSearchParams();
  if (options.create) params.set("create", "open");
  if (options.demo) params.set("demo", "fixture");
  const qs = params.toString();
  return `/projects/${encodeURIComponent(projectId)}/spaces${qs ? `?${qs}` : ""}`;
}
