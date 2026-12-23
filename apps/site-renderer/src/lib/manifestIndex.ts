// P8-T020: one immutable Manifest index per Publication build.
//
// Every SSR request used to re-scan the frozen manifest with O(Nav × Docs)
// `.find()` calls and re-parse the same pinned FAQ/API payloads. This module
// builds the closed lookup tables once per immutable `buildId` (or once per
// request for restricted Sites) and memoizes branch-free render helpers on top
// of it:
//
//   routeMap / legacy route aliases, document-by-(id,locale), asset/drawing/
//   snippet/FAQ/API-by-identity maps, ordered pages, nav sections, the nested
//   nav tree, breadcrumb maps and validated light FAQ/API payload objects.
//
// Restricted sources (`mode === "private"`) are never mounted in the
// process-wide build cache: their envelope is fetched with a reader's own
// credential per request, so the index stays request-scoped (WeakMap keyed by
// the source object). Public/remote builds are immutable and bounded by
// `MAX_BUILD_INDEXES`.
import type { ApiSubpageIndex } from "./api.ts";
import type {
  ApiPayload,
  AssetBinding,
  Bindings,
  DocumentBinding,
  DrawingBinding,
  FaqPayload,
  KDocNode,
  PublicationApi,
  PublicationAsset,
  PublicationBoardDocument,
  PublicationDocument,
  PublicationDrawing,
  PublicationFaq,
  PublicationFileDocument,
  PublicationManifest,
  PublicationSnippet,
  SnippetBinding,
} from "../types";

export interface ReaderPage {
  route: string;
  documentId: string;
  label: string;
}

export interface NavEntry {
  kind: "document" | "unavailable" | "group";
  /** faq/api/file/board targets carry their manifest target kind */
  targetKind?: "faq" | "api" | "file" | "board";
  documentId?: string;
  route: string | null;
  label: string;
  /** Depth inside its section; 0 is the section's first level. */
  depth: number;
}

export interface NavSection {
  id: string;
  label: string;
  entries: NavEntry[];
}

export interface ReaderCrumb {
  label: string;
  /** Frozen route for an ancestor document page; groups stay unlinked. */
  route: string | null;
}

export interface NavTreeFolder {
  kind: "folder";
  /** Frozen manifest node id; keys the per-session collapsed set. */
  id: string;
  label: string;
  children: NavTreeNode[];
}

export interface NavTreePage {
  kind: "page";
  id: string;
  label: string;
  /** Set when the target is a published document, file, or board in this Locale. */
  route: string | null;
  /** faq/api/file/board target kinds preserve icon/tooltip semantics. */
  targetKind?: "faq" | "api" | "file" | "board";
  children: NavTreeNode[];
}

export type NavTreeNode = NavTreeFolder | NavTreePage;

export interface NavTreeSection {
  id: string;
  /** null for the implicit root section (pages outside any top-level group). */
  label: string | null;
  children: NavTreeNode[];
}

export interface ManifestIndexSource {
  mode: "fixture" | "remote" | "private";
  manifest: PublicationManifest;
  publicationId: string;
  buildId: string | null;
  payloads?: Map<string, Buffer>;
}

/** Reader page props without the request/build-scoped source object. */
export interface IndexedRouteProps {
  document?: PublicationDocument;
  file?: PublicationFileDocument;
  board?: PublicationBoardDocument;
  api?: PublicationApi;
  faq?: PublicationFaq;
  faqIndex?: { locale: string; entries: PublicationFaq[] };
  apiIndex?: { locale: string; entries: PublicationApi[] };
}

export interface IndexedRoute {
  slug: string;
  props: IndexedRouteProps;
}

export interface BindingsLookup {
  assets: Map<string, AssetBinding>;
  drawings: Map<string, DrawingBinding>;
  snippets: Map<string, SnippetBinding>;
  documents: Map<string, DocumentBinding[]>;
  apis: Map<string, import("../types").ApiBinding>;
}

const identityKey = (...parts: Array<string | number>): string =>
  parts.join("\u0000");

const MAX_BUILD_INDEXES = 8;

function localeUnion(manifest: PublicationManifest): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  const push = (locale: string | undefined): void => {
    if (!locale || seen.has(locale)) return;
    seen.add(locale);
    result.push(locale);
  };
  push(manifest.locales.default);
  for (const locale of manifest.locales.targets) push(locale);
  for (const document of manifest.documents) push(document.locale.target);
  if (manifest.version === 3) {
    for (const file of manifest.files ?? []) push(file.locale.target);
    for (const board of manifest.boards ?? []) push(board.locale.target);
  }
  for (const faq of manifest.faqs) push(faq.locale.target);
  for (const api of manifest.apis) push(api.locale.target);
  return result;
}

type NavContentItem = {
  documentId: string;
  route: string;
  targetKind?: "file" | "board";
};

function navigationTree(
  manifest: PublicationManifest,
  targetLocale: string,
): import("../types").NavNode[] | null {
  const tree = manifest.navigation.find(
    (entry) => entry.targetLocale === targetLocale,
  );
  return tree ? tree.items : null;
}

function buildOrderedPages(
  manifest: PublicationManifest,
  targetLocale: string,
  entryFor: (
    target: import("../types").NavNode & { kind: "page" },
    locale: string,
  ) => NavContentItem | undefined,
): ReaderPage[] {
  const pages: ReaderPage[] = [];
  const items = navigationTree(manifest, targetLocale);
  if (!items) return pages;
  const visit = (nodes: import("../types").NavNode[]): void => {
    for (const node of nodes) {
      if (node.kind === "group") {
        visit(node.children);
        continue;
      }
      const entry = entryFor(node, targetLocale);
      if (entry) {
        pages.push({
          route: entry.route,
          documentId: entry.documentId,
          label: node.label,
        });
      }
      // Wiki hierarchy: a page's own document precedes its children in
      // reading order, so prev/next follows the visible tree depth-first.
      if (node.children?.length) visit(node.children);
    }
  };
  visit(items);
  return pages;
}

function buildNavSections(
  manifest: PublicationManifest,
  targetLocale: string,
  entryFor: (
    target: import("../types").NavNode & { kind: "page" },
    locale: string,
  ) => NavContentItem | undefined,
): NavSection[] {
  const sections: NavSection[] = [];
  const documentForNode = (
    node: import("../types").NavNode,
    depth: number,
  ): NavEntry[] => {
    if (node.kind === "group") {
      // A group nested inside a document page stays inline; top-level groups
      // become their own sections below.
      return [
        { kind: "group", route: null, label: node.label, depth },
        ...node.children.flatMap((child) => documentForNode(child, depth + 1)),
      ];
    }
    let entry: NavEntry;
    const resolved = entryFor(node, targetLocale);
    if (resolved) {
      entry = {
        kind: "document",
        ...(resolved.targetKind ? { targetKind: resolved.targetKind } : {}),
        documentId: resolved.documentId,
        route: resolved.route,
        label: node.label,
        depth,
      };
    } else if (node.target.kind === "faq" || node.target.kind === "api") {
      entry = {
        kind: "unavailable",
        targetKind: node.target.kind,
        route: null,
        label: node.label,
        depth,
      };
    } else {
      entry = { kind: "unavailable", route: null, label: node.label, depth };
    }
    return [
      entry,
      ...(node.children ?? []).flatMap((child) =>
        documentForNode(child, depth + 1),
      ),
    ];
  };
  const walk = (
    label: string,
    id: string,
    nodes: import("../types").NavNode[],
  ): void => {
    const section: NavSection = { id, label, entries: [] };
    const nested: Array<{
      id: string;
      label: string;
      children: import("../types").NavNode[];
    }> = [];
    for (const node of nodes) {
      if (node.kind === "group") {
        nested.push(node);
        continue;
      }
      section.entries.push(...documentForNode(node, 0));
    }
    if (section.entries.length > 0 || nested.length === 0) {
      sections.push(section);
    }
    for (const child of nested) {
      walk(child.label, child.id, child.children);
    }
  };
  const items = navigationTree(manifest, targetLocale);
  if (items) walk("", "root", items);
  return sections.filter((section) => section.entries.length > 0);
}

function buildNavTree(
  manifest: PublicationManifest,
  targetLocale: string,
  entryFor: (
    target: import("../types").NavNode & { kind: "page" },
    locale: string,
  ) => NavContentItem | undefined,
): NavTreeSection[] {
  const items = navigationTree(manifest, targetLocale);
  if (!items) return [];
  const toNodes = (
    nodes: import("../types").NavNode[] | undefined,
  ): NavTreeNode[] => {
    const out: NavTreeNode[] = [];
    for (const node of nodes ?? []) {
      const children = toNodes(node.children);
      if (node.kind === "group") {
        if (children.length > 0) {
          out.push({
            kind: "folder",
            id: node.id,
            label: node.label,
            children,
          });
        }
        continue;
      }
      const resolved = entryFor(node, targetLocale);
      const targetKind =
        resolved?.targetKind ??
        (node.target.kind === "faq" ||
        node.target.kind === "api" ||
        node.target.kind === "file" ||
        node.target.kind === "board"
          ? node.target.kind
          : undefined);
      out.push({
        kind: "page",
        id: node.id,
        label: node.label,
        route: resolved ? resolved.route : null,
        ...(targetKind ? { targetKind } : {}),
        children,
      });
    }
    return out;
  };
  const root: NavTreeSection = { id: "root", label: null, children: [] };
  const sections: NavTreeSection[] = [];
  for (const node of items) {
    if (node.kind === "group") {
      const children = toNodes(node.children);
      if (children.length > 0) {
        sections.push({ id: node.id, label: node.label, children });
      }
    } else {
      root.children.push(...toNodes([node]));
    }
  }
  return root.children.length > 0 ? [root, ...sections] : sections;
}

function buildBreadcrumbMaps(
  manifest: PublicationManifest,
  targetLocale: string,
  entryFor: (
    target: import("../types").NavNode & { kind: "page" },
    locale: string,
  ) => NavContentItem | undefined,
): {
  labels: Map<string, string | null>;
  trails: Map<string, ReaderCrumb[]>;
} {
  const labels = new Map<string, string | null>();
  const trails = new Map<string, ReaderCrumb[]>();
  const items = navigationTree(manifest, targetLocale);
  if (!items) return { labels, trails };

  const contains = (nodes: import("../types").NavNode[]): boolean => {
    for (const node of nodes) {
      if (node.kind === "group") {
        if (contains(node.children)) return true;
        continue;
      }
      if (entryFor(node, targetLocale)) return true;
      if (node.children?.length && contains(node.children)) return true;
    }
    return false;
  };
  for (const group of items) {
    if (group.kind !== "group" || !contains(group.children)) continue;
    const stack: import("../types").NavNode[] = [...group.children];
    while (stack.length > 0) {
      const node = stack.pop()!;
      if (node.kind === "group") {
        stack.push(...node.children);
        continue;
      }
      const resolved = entryFor(node, targetLocale);
      if (resolved && !labels.has(resolved.documentId)) {
        labels.set(resolved.documentId, group.label);
      }
      if (node.children?.length) stack.push(...node.children);
    }
  }

  const routeOf = (node: import("../types").NavNode): string | null => {
    if (node.kind !== "page") return null;
    return entryFor(node, targetLocale)?.route ?? null;
  };
  const walk = (
    nodes: import("../types").NavNode[],
    trail: ReaderCrumb[],
  ): void => {
    for (const node of nodes) {
      if (node.kind === "group") {
        walk(node.children, [...trail, { label: node.label, route: null }]);
        continue;
      }
      const resolved = entryFor(node, targetLocale);
      if (resolved && !trails.has(resolved.documentId)) {
        trails.set(resolved.documentId, trail);
      }
      if (node.children?.length) {
        walk(node.children, [
          ...trail,
          { label: node.label, route: routeOf(node) },
        ]);
      }
    }
  };
  walk(items, []);
  return { labels, trails };
}

function faqIndexRouteFor(entries: PublicationFaq[]): string | null {
  const entry = entries[0];
  if (!entry) return null;
  return entry.route.replace(/\/[^/]+$/, "");
}

function apiIndexRouteFor(entries: PublicationApi[]): string | null {
  if (entries.length === 0) return null;
  const marker = "/api/";
  const first = entries[0].route;
  const position = first.indexOf(marker);
  if (position < 0) return null;
  const candidate = first.slice(0, position + marker.length - 1);
  for (const entry of entries) {
    if (!entry.route.startsWith(`${candidate}/`)) return null;
  }
  return candidate;
}

function buildLegacySnapshotBasePath(
  manifest: PublicationManifest,
  routes: readonly string[],
): string {
  if (routes.length === 0) return "";
  const firstSegments = new Set(
    routes.map((route) => route.split("/").filter(Boolean)[0] ?? ""),
  );
  if (firstSegments.size !== 1) return "";
  const first = [...firstSegments][0];
  if (!first || manifest.locales.targets.includes(first)) return "";
  if (routes.some((route) => route.split("/").filter(Boolean).length < 2)) {
    return "";
  }
  return `/${first}`;
}

function buildRoutes(
  manifest: PublicationManifest,
  faqsByLocale: Map<string, PublicationFaq[]>,
  apisByLocale: Map<string, PublicationApi[]>,
): IndexedRoute[] {
  const routes: IndexedRoute[] = [];
  for (const document of manifest.documents) {
    routes.push({
      slug: document.route.replace(/^\//, ""),
      props: { document },
    });
  }
  if (manifest.version === 3) {
    for (const file of manifest.files ?? []) {
      routes.push({
        slug: file.route.replace(/^\//, ""),
        props: { file },
      });
    }
    for (const board of manifest.boards ?? []) {
      routes.push({
        slug: board.route.replace(/^\//, ""),
        props: { board },
      });
    }
  }
  for (const api of manifest.apis) {
    routes.push({
      slug: api.route.replace(/^\//, ""),
      props: { api },
    });
  }
  for (const locale of manifest.locales.targets) {
    const entries = apisByLocale.get(locale) ?? [];
    const index = apiIndexRouteFor(entries);
    if (!index) continue;
    routes.push({
      slug: index.replace(/^\//, ""),
      props: { apiIndex: { locale, entries } },
    });
  }
  for (const locale of manifest.locales.targets) {
    const entries = faqsByLocale.get(locale) ?? [];
    if (entries.length === 0) continue;
    const index = faqIndexRouteFor(entries);
    if (!index) continue;
    routes.push({
      slug: index.replace(/^\//, ""),
      props: { faqIndex: { locale, entries } },
    });
    for (const entry of entries) {
      routes.push({
        slug: entry.route.replace(/^\//, ""),
        props: { faq: entry },
      });
    }
  }
  return routes;
}

function buildBindingsLookup(bindings: Bindings): BindingsLookup {
  const assets = new Map<string, AssetBinding>();
  for (const binding of bindings.assets) {
    if (!assets.has(binding.blockId)) assets.set(binding.blockId, binding);
  }
  const drawings = new Map<string, DrawingBinding>();
  for (const binding of bindings.drawings ?? []) {
    if (!drawings.has(binding.blockId)) drawings.set(binding.blockId, binding);
  }
  const snippets = new Map<string, SnippetBinding>();
  for (const binding of bindings.snippets) {
    if (!snippets.has(binding.blockId)) snippets.set(binding.blockId, binding);
  }
  const documents = new Map<string, DocumentBinding[]>();
  for (const binding of bindings.documents) {
    const list = documents.get(binding.blockId) ?? [];
    list.push(binding);
    documents.set(binding.blockId, list);
  }
  const apis = new Map<string, import("../types").ApiBinding>();
  for (const binding of bindings.apis) {
    if (!apis.has(binding.blockId)) apis.set(binding.blockId, binding);
  }
  return { assets, drawings, snippets, documents, apis };
}

const bindingsLookups = new WeakMap<Bindings, BindingsLookup>();

/** Per-`bindings` block-id lookup cache (snippet/excerpt bodies included). */
export function bindingsIndex(bindings: Bindings): BindingsLookup {
  const cached = bindingsLookups.get(bindings);
  if (cached) return cached;
  const lookup = buildBindingsLookup(bindings);
  bindingsLookups.set(bindings, lookup);
  return lookup;
}

export class ManifestIndex {
  readonly manifest: PublicationManifest;
  readonly mode: ManifestIndexSource["mode"];
  readonly publicationId: string;
  readonly buildId: string | null;
  readonly docsByIdLocale = new Map<string, PublicationDocument>();
  readonly docsByLocale = new Map<string, PublicationDocument[]>();
  readonly filesByIdLocale = new Map<string, PublicationFileDocument>();
  readonly filesByLocale = new Map<string, PublicationFileDocument[]>();
  readonly boardsByIdLocale = new Map<string, PublicationBoardDocument>();
  readonly boardsByLocale = new Map<string, PublicationBoardDocument[]>();
  readonly assets = new Map<string, PublicationAsset>();
  readonly drawings = new Map<string, PublicationDrawing>();
  readonly snippets = new Map<string, PublicationSnippet>();
  readonly faqsByIdentity = new Map<string, PublicationFaq>();
  readonly apisByIdentity = new Map<string, PublicationApi>();
  readonly faqsByLocale = new Map<string, PublicationFaq[]>();
  readonly apisByLocale = new Map<string, PublicationApi[]>();
  readonly orderedPagesByLocale = new Map<string, ReaderPage[]>();
  readonly navSectionsByLocale = new Map<string, NavSection[]>();
  readonly navTreeByLocale = new Map<string, NavTreeSection[]>();
  readonly breadcrumbLabels = new Map<string, string | null>();
  readonly documentTrails = new Map<string, ReaderCrumb[]>();
  readonly routes: IndexedRoute[];
  readonly routeMap = new Map<string, IndexedRouteProps>();
  readonly legacyAliases = new Map<string, IndexedRouteProps>();
  readonly legacyBasePath: string;
  readonly payloadBytes = new Map<string, Buffer>();
  readonly faqPayloads = new Map<string, FaqPayload>();
  readonly apiPayloads = new Map<string, ApiPayload>();
  readonly apiSubroutes = new Map<string, ApiSubpageIndex>();

  constructor(source: ManifestIndexSource) {
    this.manifest = source.manifest;
    this.mode = source.mode;
    this.publicationId = source.publicationId;
    this.buildId = source.buildId;
    const manifest = source.manifest;

    for (const document of manifest.documents) {
      const key = identityKey(document.documentId, document.locale.target);
      if (!this.docsByIdLocale.has(key)) {
        this.docsByIdLocale.set(key, document);
      }
      const list = this.docsByLocale.get(document.locale.target) ?? [];
      list.push(document);
      this.docsByLocale.set(document.locale.target, list);
    }
    for (const asset of manifest.assets) {
      const key = identityKey(asset.assetId, asset.version);
      if (!this.assets.has(key)) this.assets.set(key, asset);
    }
    const drawings =
      manifest.version === 3 && Array.isArray(manifest.drawings)
        ? manifest.drawings
        : [];
    for (const drawing of drawings) {
      const key = identityKey(drawing.drawingId, drawing.version);
      if (!this.drawings.has(key)) this.drawings.set(key, drawing);
    }
    if (manifest.version === 3 && Array.isArray(manifest.files)) {
      for (const file of manifest.files) {
        const key = identityKey(file.documentId, file.locale.target);
        if (!this.filesByIdLocale.has(key)) this.filesByIdLocale.set(key, file);
        const list = this.filesByLocale.get(file.locale.target) ?? [];
        list.push(file);
        this.filesByLocale.set(file.locale.target, list);
      }
    }
    if (manifest.version === 3 && Array.isArray(manifest.boards)) {
      for (const board of manifest.boards) {
        const key = identityKey(board.documentId, board.locale.target);
        if (!this.boardsByIdLocale.has(key)) {
          this.boardsByIdLocale.set(key, board);
        }
        const list = this.boardsByLocale.get(board.locale.target) ?? [];
        list.push(board);
        this.boardsByLocale.set(board.locale.target, list);
      }
    }
    for (const snippet of manifest.snippets) {
      const key = identityKey(
        snippet.snippetId,
        snippet.revision,
        snippet.locale,
      );
      if (!this.snippets.has(key)) this.snippets.set(key, snippet);
    }
    for (const faq of manifest.faqs) {
      const key = identityKey(faq.faqId, faq.revision, faq.locale.target);
      if (!this.faqsByIdentity.has(key)) this.faqsByIdentity.set(key, faq);
      const list = this.faqsByLocale.get(faq.locale.target) ?? [];
      list.push(faq);
      this.faqsByLocale.set(faq.locale.target, list);
    }
    for (const api of manifest.apis) {
      const key = identityKey(
        api.apiDefinitionId,
        api.definitionRevision,
        api.locale.target,
      );
      if (!this.apisByIdentity.has(key)) this.apisByIdentity.set(key, api);
      const list = this.apisByLocale.get(api.locale.target) ?? [];
      list.push(api);
      this.apisByLocale.set(api.locale.target, list);
    }

    const entryFor = (
      node: import("../types").NavNode & { kind: "page" },
      locale: string,
    ): NavContentItem | undefined => {
      const documentId = node.target.documentId;
      if (typeof documentId !== "string" || !documentId) return undefined;
      if (node.target.kind === "document") {
        const doc = this.docsByIdLocale.get(identityKey(documentId, locale));
        return doc
          ? { documentId: doc.documentId, route: doc.route }
          : undefined;
      }
      if (node.target.kind === "file") {
        const file = this.filesByIdLocale.get(identityKey(documentId, locale));
        return file
          ? {
              documentId: file.documentId,
              route: file.route,
              targetKind: "file",
            }
          : undefined;
      }
      if (node.target.kind === "board") {
        const board = this.boardsByIdLocale.get(
          identityKey(documentId, locale),
        );
        return board
          ? {
              documentId: board.documentId,
              route: board.route,
              targetKind: "board",
            }
          : undefined;
      }
      return undefined;
    };
    for (const locale of localeUnion(manifest)) {
      this.orderedPagesByLocale.set(
        locale,
        buildOrderedPages(manifest, locale, entryFor),
      );
      this.navSectionsByLocale.set(
        locale,
        buildNavSections(manifest, locale, entryFor),
      );
      this.navTreeByLocale.set(
        locale,
        buildNavTree(manifest, locale, entryFor),
      );
      const breadcrumbs = buildBreadcrumbMaps(manifest, locale, entryFor);
      for (const [documentId, label] of breadcrumbs.labels) {
        const key = identityKey(documentId, locale);
        if (!this.breadcrumbLabels.has(key))
          this.breadcrumbLabels.set(key, label);
      }
      for (const [documentId, trail] of breadcrumbs.trails) {
        const key = identityKey(documentId, locale);
        if (!this.documentTrails.has(key)) this.documentTrails.set(key, trail);
      }
    }

    this.routes = buildRoutes(manifest, this.faqsByLocale, this.apisByLocale);
    for (const route of this.routes) {
      if (!this.routeMap.has(route.slug))
        this.routeMap.set(route.slug, route.props);
    }
    this.legacyBasePath = buildLegacySnapshotBasePath(
      manifest,
      this.routes
        .map((route) =>
          route.props.document
            ? route.props.document.route
            : route.props.file
              ? route.props.file.route
              : route.props.board
                ? route.props.board.route
                : route.props.faq
                  ? route.props.faq.route
                  : route.props.api
                    ? route.props.api.route
                    : "",
        )
        .filter(Boolean),
    );
    if (this.legacyBasePath) {
      const legacySlug = this.legacyBasePath.replace(/^\//, "");
      for (const [slug, props] of this.routeMap) {
        if (!slug.startsWith(`${legacySlug}/`)) continue;
        const alias = slug.slice(legacySlug.length + 1);
        if (!this.legacyAliases.has(alias))
          this.legacyAliases.set(alias, props);
      }
    }
  }

  document(
    documentId: string | undefined,
    targetLocale: string,
  ): PublicationDocument | undefined {
    return documentId
      ? this.docsByIdLocale.get(identityKey(documentId, targetLocale))
      : undefined;
  }

  file(
    documentId: string | undefined,
    targetLocale: string,
  ): PublicationFileDocument | undefined {
    return documentId
      ? this.filesByIdLocale.get(identityKey(documentId, targetLocale))
      : undefined;
  }

  board(
    documentId: string | undefined,
    targetLocale: string,
  ): PublicationBoardDocument | undefined {
    return documentId
      ? this.boardsByIdLocale.get(identityKey(documentId, targetLocale))
      : undefined;
  }

  asset(assetId: string, version: number): PublicationAsset | undefined {
    return this.assets.get(identityKey(assetId, version));
  }

  drawing(drawingId: string, version: number): PublicationDrawing | undefined {
    return this.drawings.get(identityKey(drawingId, version));
  }

  snippet(
    snippetId: string,
    revision: number,
    locale: string,
  ): PublicationSnippet | undefined {
    return this.snippets.get(identityKey(snippetId, revision, locale));
  }

  faqByIdentityKey(
    faqId: string,
    revision: number,
    locale: string,
  ): PublicationFaq | undefined {
    return this.faqsByIdentity.get(identityKey(faqId, revision, locale));
  }

  apiByIdentityKey(
    apiDefinitionId: string,
    definitionRevision: number,
    locale: string,
  ): PublicationApi | undefined {
    return this.apisByIdentity.get(
      identityKey(apiDefinitionId, definitionRevision, locale),
    );
  }

  orderedPages(targetLocale: string): ReaderPage[] {
    return this.orderedPagesByLocale.get(targetLocale) ?? [];
  }

  navSections(targetLocale: string): NavSection[] {
    return this.navSectionsByLocale.get(targetLocale) ?? [];
  }

  navTree(targetLocale: string): NavTreeSection[] {
    return this.navTreeByLocale.get(targetLocale) ?? [];
  }

  breadcrumbLabel(documentId: string, targetLocale: string): string | null {
    return (
      this.breadcrumbLabels.get(identityKey(documentId, targetLocale)) ?? null
    );
  }

  documentTrail(documentId: string, targetLocale: string): ReaderCrumb[] {
    return this.documentTrails.get(identityKey(documentId, targetLocale)) ?? [];
  }

  routeProps(slug: string): IndexedRouteProps | null {
    const exact = this.routeMap.get(slug);
    if (exact) return exact;
    return this.legacyAliases.get(slug) ?? null;
  }

  /** Match a subpage slug (`<api.route>/...`, including legacy basePath aliases)
   * back to its owning PublicationApi without reading any payload yet. */
  apiForSubpageSlug(
    slug: string,
  ): { api: PublicationApi; canonicalSlug: string } | null {
    const normalized = slug.replace(/^\/+|\/+$/g, "");
    if (!normalized) return null;
    for (const api of this.manifest.apis) {
      const apiSlug = api.route.replace(/^\/+|\/+$/g, "");
      if (apiSlug && normalized.startsWith(`${apiSlug}/`)) {
        return { api, canonicalSlug: normalized };
      }
      if (this.legacyBasePath) {
        const legacyPrefix = `${this.legacyBasePath.replace(/^\/+/, "")}/`;
        if (apiSlug.startsWith(legacyPrefix)) {
          const aliasApiSlug = apiSlug.slice(legacyPrefix.length);
          if (aliasApiSlug && normalized.startsWith(`${aliasApiSlug}/`)) {
            return {
              api,
              canonicalSlug: `${legacyPrefix}${normalized}`,
            };
          }
        }
      }
    }
    return null;
  }
}

const buildIndexes = new Map<string, ManifestIndex>();
const sourceIndexes = new WeakMap<object, ManifestIndex>();
const manifestIndexes = new WeakMap<PublicationManifest, ManifestIndex>();

function rememberBuildIndex(key: string, index: ManifestIndex): void {
  if (buildIndexes.size >= MAX_BUILD_INDEXES) {
    const oldest = buildIndexes.keys().next().value;
    if (oldest !== undefined) buildIndexes.delete(oldest);
  }
  buildIndexes.set(key, index);
}

/**
 * Index for one request/build source. Public builds are mounted once per
 * immutable `buildId`; a restricted source (which carries a per-reader
 * credential) only gets a request-scoped WeakMap entry.
 */
export function manifestIndex(source: ManifestIndexSource): ManifestIndex {
  if (source.buildId && source.mode !== "private") {
    const key = identityKey(
      source.mode,
      source.buildId,
      source.publicationId,
      source.manifest.site?.siteId ?? "",
    );
    const cached = buildIndexes.get(key);
    if (cached) {
      sourceIndexes.set(source, cached);
      manifestIndexes.set(source.manifest, cached);
      return cached;
    }
    const index = new ManifestIndex(source);
    rememberBuildIndex(key, index);
    sourceIndexes.set(source, index);
    manifestIndexes.set(source.manifest, index);
    return index;
  }
  // Buildless/restricted sources key their index by the request-scoped
  // source object: a bare manifest may be reused with a different payload
  // map, and verified payload bytes must never cross that boundary.
  const local = sourceIndexes.get(source);
  if (local) return local;
  const index = new ManifestIndex(source);
  sourceIndexes.set(source, index);
  return index;
}

/** Index for a bare frozen manifest (unit helpers, offline fixture helpers). */
export function manifestIndexFor(manifest: PublicationManifest): ManifestIndex {
  const cached = manifestIndexes.get(manifest);
  if (cached) return cached;
  const index = new ManifestIndex({
    mode: "fixture",
    manifest,
    publicationId: manifest.publicationId,
    buildId: null,
  });
  manifestIndexes.set(manifest, index);
  return index;
}

/** Drop mounted build indexes after a Core invalidation (bounded cache safety). */
export function clearManifestIndexes(buildId?: string): number {
  if (!buildId) {
    const count = buildIndexes.size;
    buildIndexes.clear();
    return count;
  }
  let removed = 0;
  for (const [key, index] of buildIndexes) {
    if (index.buildId === buildId) {
      buildIndexes.delete(key);
      removed += 1;
    }
  }
  return removed;
}
