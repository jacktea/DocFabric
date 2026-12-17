// P3-T047 AI-Ready distribution generators (/llms.txt, /llms-full.txt, *.md)
// and static export artifact helpers (ADR-068 §D3-D4, spec §2 & §5).
//
// Everything derives strictly from the frozen Active Publication Manifest and
// verified payloads; drafts (WorkingCopy) and annotations are never accessed.
import fs from "node:fs";
import path from "node:path";
import type {
  KDocNode as RenderNode,
  KdocRenderContext,
} from "@docfabric/kdoc-renderer";
import {
  extractKdocSummary,
  renderKdocToMarkdown,
  rewriteRouteToMarkdownHref,
} from "@docfabric/kdoc-renderer/markdown";
import type {
  ApiContractOperation,
  ApiPayload,
  Bindings,
  FaqPayload,
  PublicationApi,
  PublicationDocument,
  PublicationFaq,
  PublicationManifest,
} from "../types";
import {
  buildApiSubpageIndex,
  shouldSplitApiPages,
  type ApiSubpageTarget,
  typeLabel,
} from "./api.ts";
import {
  findExcerpt,
  reachableBlockIds,
  snippetSummaryContext,
} from "./kdoc.ts";
import {
  loadApiPayload,
  loadFaqPayload,
  readerAssetUrl,
  resolveAsset,
  resolveDocumentRef,
  resolveDrawing,
  resolveSnippet,
  type ReaderSource,
} from "./loader.ts";
import {
  effectiveSiteDistribution,
  registerCacheInvalidator,
} from "./multiSiteCache.ts";
import { readerMessages, resolveUiLocale } from "./readerI18n.ts";
import {
  legacySnapshotBasePath,
  readerRouteProps,
  readerRoutes,
  withMountPrefix,
} from "./routes.ts";
import {
  buildMarkdownAlternateHref,
  buildRobotsTxt,
  buildSitemapXml,
  normalizeCanonicalBaseUrl,
} from "./seo.ts";
import { manifestIndexFor, bindingsIndex } from "./manifestIndex.ts";
import { navSections, resolveSiteAppearance } from "./site.ts";

export interface StaticRedirectRule {
  sourcePath: string;
  targetPath: string;
  statusCode: 301 | 302 | 307 | 308;
}

export interface LlmsFullResult {
  body: string;
  truncated: boolean;
  includedPages: number;
  totalPages: number;
  byteLength: number;
  /** Pages actually rendered for this request (stops at the budget boundary). */
  renderedPages: number;
  headers: {
    "x-docfabric-truncated": "true" | "false";
    "x-docfabric-included-pages": string;
    "x-docfabric-total-pages": string;
  };
}

export interface BuildLlmsFullOptions {
  /** Optional UTF-8 byte budget override (defaults to distribution.llmsFullMaxBytes). */
  maxBytes?: number;
  /** Test/diagnostic probe fired once per page actually rendered. */
  onPageRender?: (pageIndex: number) => void;
}

export function isMarkdownPagePath(innerPath: string): boolean {
  const lower = innerPath.toLowerCase();
  return lower.startsWith("/") && lower.endsWith(".md") && innerPath.length > 4;
}

export function isAiDistributionPath(innerPath: string): boolean {
  const lower = innerPath.toLowerCase();
  return (
    lower === "/llms.txt" ||
    lower === "/llms-full.txt" ||
    isMarkdownPagePath(innerPath)
  );
}

function normalizeRoutePath(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed || trimmed === "/") return "/";
  const cleaned = trimmed.replace(/^\/+|\/+$/g, "");
  return cleaned ? `/${cleaned}` : "/";
}

function manifestUpdatedAt(manifest: PublicationManifest): string | null {
  const raw = (manifest as unknown as { generatedAt?: unknown })?.generatedAt;
  return typeof raw === "string" && raw.trim() ? raw.trim() : null;
}

function formatFrontmatter(fields: {
  title: string;
  route: string;
  locale: string;
  updatedAt?: string | null;
  url?: string | null;
}): string {
  const lines = [
    "---",
    `title: ${JSON.stringify(fields.title)}`,
    `route: ${JSON.stringify(fields.route)}`,
    `locale: ${JSON.stringify(fields.locale)}`,
  ];
  if (fields.updatedAt) {
    lines.push(`updatedAt: ${JSON.stringify(fields.updatedAt)}`);
  }
  if (fields.url) {
    lines.push(`url: ${JSON.stringify(fields.url)}`);
  }
  lines.push("---");
  return lines.join("\n");
}

function canonicalOrMountedPageUrl(
  source: ReaderSource,
  route: string,
): string | null {
  const base = normalizeCanonicalBaseUrl(source.canonicalBaseUrl);
  if (!base) return null;
  const normalized = normalizeRoutePath(route);
  return normalized === "/" ? `${base}/` : `${base}${normalized}`;
}

function markdownHrefForRoute(source: ReaderSource, route: string): string {
  return (
    buildMarkdownAlternateHref({
      canonicalBaseUrl: source.canonicalBaseUrl,
      mountPrefix: source.mountPrefix,
      innerPath: route,
    }) ?? rewriteRouteToMarkdownHref(normalizeRoutePath(route))
  );
}

function internalMarkdownLink(source: ReaderSource, route: string): string {
  const mdRoute = rewriteRouteToMarkdownHref(normalizeRoutePath(route));
  return withMountPrefix(source.mountPrefix ?? "", mdRoute);
}

function buildKdocMarkdownContext(
  source: ReaderSource,
  bindings: Bindings,
  sourceLocale: string,
  apiPayloadCache: Map<string, ApiPayload | null>,
): KdocRenderContext {
  const manifest = source.manifest;
  const mountPrefix = source.mountPrefix ?? "";
  const lookup = bindingsIndex(bindings);
  const index = manifestIndexFor(manifest);

  const loadApiEntry = (apiEntry: PublicationApi): ApiPayload | null => {
    const key = `${apiEntry.apiDefinitionId}:${apiEntry.definitionRevision}:${apiEntry.locale.target}`;
    if (apiPayloadCache.has(key)) {
      return apiPayloadCache.get(key) ?? null;
    }
    try {
      const loaded = loadApiPayload(source, apiEntry);
      apiPayloadCache.set(key, loaded);
      return loaded;
    } catch {
      apiPayloadCache.set(key, null);
      return null;
    }
  };

  return {
    resolveImage(blockId) {
      const binding = lookup.assets.get(blockId);
      if (!binding) return null;
      try {
        const { asset } = resolveAsset(manifest, binding);
        return {
          src: readerAssetUrl(source, asset.resource.path),
          alt: asset.defaultAltText,
        };
      } catch {
        return null;
      }
    },
    resolveAttachment(blockId) {
      const binding = lookup.assets.get(blockId);
      if (!binding) return null;
      try {
        const { asset } = resolveAsset(manifest, binding);
        return {
          href: readerAssetUrl(source, asset.resource.path),
          ...(asset.name ? { name: asset.name } : {}),
          mediaType: asset.resource.mediaType,
          ...(asset.byteSize !== undefined ? { byteSize: asset.byteSize } : {}),
        };
      } catch {
        return null;
      }
    },
    resolveDrawing(blockId) {
      const binding = lookup.drawings.get(blockId);
      if (!binding) return null;
      try {
        const resolved = resolveDrawing(manifest, binding);
        if (!resolved) return null;
        return {
          src: readerAssetUrl(source, resolved.drawing.resource.path),
          ...(binding.title ? { title: binding.title } : {}),
        };
      } catch {
        return null;
      }
    },
    resolveSnippet(blockId) {
      const binding = lookup.snippets.get(blockId);
      if (!binding) return null;
      try {
        const snippet = resolveSnippet(manifest, binding);
        return {
          content: snippet.body.content as RenderNode[],
          context: buildKdocMarkdownContext(
            source,
            snippet.bindings,
            snippet.locale,
            apiPayloadCache,
          ),
        };
      } catch {
        return null;
      }
    },
    resolveDocument(blockId, attrs, occurrenceId) {
      const binding = (lookup.documents.get(blockId) ?? []).find(
        (b) =>
          b.occurrenceId === occurrenceId && b.documentId === attrs.documentId,
      );
      if (!binding) return null;
      const target = resolveDocumentRef(
        manifest,
        binding,
        typeof attrs.blockId === "string" ? attrs.blockId : undefined,
      );
      return target
        ? {
            href: withMountPrefix(mountPrefix, target.route),
            title: target.title,
          }
        : null;
    },
    resolveExcerpt(blockId) {
      const excerpt = findExcerpt(manifest, sourceLocale, blockId);
      if (!excerpt) return null;
      if (!excerpt.available || !excerpt.target) return { available: false };
      const target = excerpt.target;
      const binding = (lookup.documents.get(blockId) ?? []).find(
        (b) => !b.occurrenceId,
      );
      const resolved = binding
        ? resolveDocumentRef(manifest, binding, target.blockId)
        : null;
      return {
        available: true,
        target: {
          documentId: target.documentId,
          revision: target.revision,
          locale: target.locale.target,
          title: target.title,
          blockId: target.blockId,
          content: target.content as RenderNode[],
        },
        href: resolved
          ? withMountPrefix(mountPrefix, resolved.route)
          : undefined,
      };
    },
    resolveApiRef(blockId, attrs) {
      const binding = lookup.apis.get(blockId);
      if (!binding) return null;
      const apiEntry = index.apiByIdentityKey(
        binding.apiDefinitionId,
        binding.definitionRevision,
        binding.targetLocale,
      );
      if (!apiEntry) return null;
      const payload = loadApiEntry(apiEntry);
      const opId =
        typeof attrs.operationId === "string" ? attrs.operationId : "";
      const method =
        typeof attrs.method === "string" ? attrs.method.toUpperCase() : "";
      const opPath = typeof attrs.path === "string" ? attrs.path : "";
      const op = payload?.contract.operations.find(
        (candidate) =>
          (opId && candidate.operationId === opId) ||
          (method &&
            opPath &&
            candidate.method.toUpperCase() === method &&
            candidate.path === opPath),
      );
      return {
        apiDefinitionId: binding.apiDefinitionId,
        operationId: op?.operationId ?? opId ?? "operation",
        method: op?.method ?? (method || undefined),
        path: op?.path ?? (opPath || undefined),
        summary: op?.summary ?? undefined,
        apiName: apiEntry.title,
      };
    },
  };
}

function renderDocumentMarkdown(
  source: ReaderSource,
  doc: PublicationDocument,
  apiPayloadCache: Map<string, ApiPayload | null>,
  includeFrontmatter = true,
): string {
  const manifest = source.manifest;
  const blockIds = reachableBlockIds(doc.body.content, doc.bindings, manifest);
  const body = renderKdocToMarkdown(doc.body.content as RenderNode[], {
    context: buildKdocMarkdownContext(
      source,
      doc.bindings,
      doc.locale.target,
      apiPayloadCache,
    ),
    blockHref: (blockId) => (blockIds.has(blockId) ? `#${blockId}` : undefined),
    locale: doc.locale.actual || doc.locale.target,
    documentLinkFormat: "markdown",
  }).trim();

  const header = includeFrontmatter
    ? formatFrontmatter({
        title: doc.title,
        route: doc.route,
        locale: doc.locale.actual || doc.locale.target,
        updatedAt: manifestUpdatedAt(manifest),
        url: canonicalOrMountedPageUrl(source, doc.route),
      })
    : null;

  const parts = header ? [header, `# ${doc.title}`] : [`# ${doc.title}`];
  if (body) parts.push(body);
  return `${parts.join("\n\n")}\n`;
}

function renderFaqMarkdown(
  source: ReaderSource,
  faq: PublicationFaq,
  apiPayloadCache: Map<string, ApiPayload | null>,
  includeFrontmatter = true,
): string {
  const manifest = source.manifest;
  const payload: FaqPayload = loadFaqPayload(source, faq);
  const blockIds = reachableBlockIds(
    payload.answer.content,
    payload.bindings,
    manifest,
  );
  const body = renderKdocToMarkdown(payload.answer.content as RenderNode[], {
    context: buildKdocMarkdownContext(
      source,
      payload.bindings,
      payload.locale.target,
      apiPayloadCache,
    ),
    blockHref: (blockId) => (blockIds.has(blockId) ? `#${blockId}` : undefined),
    locale: payload.locale.actual || payload.locale.target,
    documentLinkFormat: "markdown",
  }).trim();

  const seen = new Set<string>();
  const relatedLines: string[] = [];
  for (const binding of payload.bindings.documents) {
    const resolved = resolveDocumentRef(manifest, binding);
    if (!resolved || seen.has(resolved.route)) continue;
    seen.add(resolved.route);
    relatedLines.push(
      `- [${resolved.title}](${internalMarkdownLink(source, resolved.route)})`,
    );
  }

  const header = includeFrontmatter
    ? formatFrontmatter({
        title: faq.title,
        route: faq.route,
        locale: faq.locale.actual || faq.locale.target,
        updatedAt: manifestUpdatedAt(manifest),
        url: canonicalOrMountedPageUrl(source, faq.route),
      })
    : null;

  const parts = header ? [header, `# ${faq.title}`] : [`# ${faq.title}`];
  if (body) parts.push(body);
  if (relatedLines.length > 0) {
    const isZh = resolveUiLocale(faq.locale.target) === "zh-CN";
    const heading = isZh ? "## 关联文档" : "## Related Documents";
    parts.push(`${heading}\n\n${relatedLines.join("\n")}`);
  }
  return `${parts.join("\n\n")}\n`;
}

function formatOperationMarkdown(op: ApiContractOperation): string {
  const lines: string[] = [];
  const deprecatedSuffix = op.deprecated ? " (Deprecated)" : "";
  lines.push(
    `### \`${op.method.toUpperCase()} ${op.path}\`${deprecatedSuffix}`,
  );

  if (op.summary) {
    lines.push("", op.summary.trim());
  }
  if (op.description && op.description.trim() !== op.summary?.trim()) {
    lines.push("", op.description.trim());
  }
  if (op.operationId) {
    lines.push("", `- Operation ID: \`${op.operationId}\``);
  }
  if (op.tags.length > 0) {
    lines.push(`- Tags: ${op.tags.join(", ")}`);
  }

  if (op.parameters.length > 0) {
    lines.push("", "**Parameters**", "");
    lines.push("| Name | In | Type | Required | Description |");
    lines.push("| --- | --- | --- | --- | --- |");
    for (const p of op.parameters) {
      const desc = (p.description ?? "")
        .replace(/\r?\n/g, " ")
        .replace(/\|/g, "\\|");
      lines.push(
        `| \`${p.name}\` | ${p.in} | \`${typeLabel(p.schema)}\` | ${p.required ? "yes" : "no"} | ${desc} |`,
      );
    }
  }

  if (op.requestBody) {
    const types =
      op.requestBody.contentTypes.length > 0
        ? op.requestBody.contentTypes.join(", ")
        : "application/json";
    lines.push(
      "",
      `**Request Body** (${op.requestBody.required ? "required" : "optional"}; \`${types}\`; schema: \`${typeLabel(op.requestBody.schema)}\`)`,
    );
    if (op.requestBody.description) {
      lines.push("", op.requestBody.description.trim());
    }
  }

  if (op.responses.length > 0) {
    lines.push("", "**Responses**", "");
    lines.push("| Status | Content Types | Schema | Description |");
    lines.push("| --- | --- | --- | --- |");
    for (const resp of op.responses) {
      const types =
        resp.contentTypes.length > 0 ? resp.contentTypes.join(", ") : "—";
      const schemaStr =
        resp.schema.type === "unknown" ? "—" : `\`${typeLabel(resp.schema)}\``;
      const desc = (resp.description ?? "")
        .replace(/\r?\n/g, " ")
        .replace(/\|/g, "\\|");
      lines.push(`| ${resp.status} | ${types} | ${schemaStr} | ${desc} |`);
    }
  }

  return lines.join("\n");
}

function renderApiPageMarkdown(
  source: ReaderSource,
  api: PublicationApi,
  includeFrontmatter = true,
  apiPage?: ApiSubpageTarget,
): { title: string; route: string; markdown: string } {
  const manifest = source.manifest;
  const payload = loadApiPayload(source, api);
  const contract = payload.contract;
  const baseTitle = payload.title || api.title;
  const splitPages = shouldSplitApiPages(contract);
  const subIndex = splitPages ? buildApiSubpageIndex(api, contract) : null;

  if (apiPage && subIndex) {
    if (apiPage.kind === "operation") {
      const op = contract.operations[apiPage.operationIndex];
      const opRoute =
        subIndex.operationRoutes[apiPage.operationIndex] ?? api.route;
      const opTitle =
        op?.summary?.trim() || op?.operationId || op?.path || baseTitle;
      const title = `${opTitle} — ${baseTitle}`;
      const header = includeFrontmatter
        ? formatFrontmatter({
            title,
            route: opRoute,
            locale: api.locale.actual || api.locale.target,
            updatedAt: manifestUpdatedAt(manifest),
            url: canonicalOrMountedPageUrl(source, opRoute),
          })
        : null;
      const sections: string[] = [
        ...(header ? [header] : []),
        `# ${baseTitle} — ${opTitle}`,
        `- API Version: ${payload.apiVersion}\n- OpenAPI Version: ${payload.openapiVersion}`,
        ...(op ? [formatOperationMarkdown(op)] : []),
      ];
      return { title, route: opRoute, markdown: `${sections.join("\n\n")}\n` };
    }
    if (apiPage.kind === "schemas") {
      const title = `Data Models — ${baseTitle}`;
      const header = includeFrontmatter
        ? formatFrontmatter({
            title,
            route: subIndex.schemasRoute,
            locale: api.locale.actual || api.locale.target,
            updatedAt: manifestUpdatedAt(manifest),
            url: canonicalOrMountedPageUrl(source, subIndex.schemasRoute),
          })
        : null;
      const schemaLines = contract.schemas.map((schema, idx) => {
        const mdHref = rewriteRouteToMarkdownHref(
          subIndex.schemaRoutes[idx] ?? subIndex.schemasRoute,
        );
        return `- [${schema.name}](${mdHref}) (\`${typeLabel(schema)}\`)`;
      });
      const sections: string[] = [
        ...(header ? [header] : []),
        `# ${title}`,
        schemaLines.join("\n"),
      ];
      return {
        title,
        route: subIndex.schemasRoute,
        markdown: `${sections.join("\n\n")}\n`,
      };
    }
    const schema = contract.schemas[apiPage.schemaIndex];
    const schemaRoute = subIndex.schemaRoutes[apiPage.schemaIndex] ?? api.route;
    const schemaName = schema?.name ?? baseTitle;
    const title = `${schemaName} — ${baseTitle}`;
    const header = includeFrontmatter
      ? formatFrontmatter({
          title,
          route: schemaRoute,
          locale: api.locale.actual || api.locale.target,
          updatedAt: manifestUpdatedAt(manifest),
          url: canonicalOrMountedPageUrl(source, schemaRoute),
        })
      : null;
    const sections: string[] = [
      ...(header ? [header] : []),
      `# ${schemaName} (\`${schema ? typeLabel(schema) : "object"}\`)`,
    ];
    if (schema?.description?.trim()) sections.push(schema.description.trim());
    if (schema && schema.properties.length > 0) {
      const propLines = [
        "| Property | Type | Required | Description |",
        "| --- | --- | --- | --- |",
        ...schema.properties.map((prop) => {
          const desc = (prop.description ?? "")
            .replace(/\r?\n/g, " ")
            .replace(/\|/g, "\\|");
          return `| \`${prop.name}\` | \`${typeLabel(prop)}\` | ${prop.required ? "yes" : "no"} | ${desc} |`;
        }),
      ];
      sections.push(propLines.join("\n"));
    }
    return {
      title,
      route: schemaRoute,
      markdown: `${sections.join("\n\n")}\n`,
    };
  }

  const header = includeFrontmatter
    ? formatFrontmatter({
        title: baseTitle,
        route: api.route,
        locale: api.locale.actual || api.locale.target,
        updatedAt: manifestUpdatedAt(manifest),
        url: canonicalOrMountedPageUrl(source, api.route),
      })
    : null;

  const sections: string[] = [
    ...(header ? [header] : []),
    `# ${baseTitle}`,
    `- API Version: ${payload.apiVersion}\n- OpenAPI Version: ${payload.openapiVersion}`,
  ];

  if (payload.description?.trim()) {
    sections.push(payload.description.trim());
  }

  if (contract.servers.length > 0) {
    const serverLines = contract.servers.map((srv) =>
      srv.description
        ? `- \`${srv.url}\` — ${srv.description}`
        : `- \`${srv.url}\``,
    );
    sections.push(`## Servers\n\n${serverLines.join("\n")}`);
  }

  if (subIndex) {
    const opLinks = contract.operations.map((op, index) => {
      const opRoute = subIndex.operationRoutes[index] ?? api.route;
      const summary = op.summary?.trim() || op.operationId || op.path;
      return `- [${op.method.toUpperCase()} ${op.path}](${rewriteRouteToMarkdownHref(opRoute)}) — ${summary}`;
    });
    if (opLinks.length > 0) {
      sections.push(`## Operations\n\n${opLinks.join("\n")}`);
    }
    if (contract.schemas.length > 0) {
      sections.push(
        `## Schemas\n\n- [Data Models (${contract.schemas.length})](${rewriteRouteToMarkdownHref(subIndex.schemasRoute)})`,
      );
    }
    return {
      title: baseTitle,
      route: api.route,
      markdown: `${sections.join("\n\n")}\n`,
    };
  }

  if (contract.operations.length > 0) {
    const opBlocks = contract.operations.map((op) =>
      formatOperationMarkdown(op),
    );
    sections.push(`## Operations\n\n${opBlocks.join("\n\n")}`);
  }

  if (contract.schemas.length > 0) {
    const schemaLines = contract.schemas.map((schema) => {
      const propNames = schema.properties
        .slice(0, 12)
        .map((prop) => `\`${prop.name}\` (${typeLabel(prop)})`)
        .join(", ");
      const suffix =
        schema.properties.length > 12
          ? `, … (+${schema.properties.length - 12})`
          : "";
      return propNames
        ? `- **${schema.name}** (\`${schema.type}\`): ${propNames}${suffix}`
        : `- **${schema.name}** (\`${schema.type}\`)`;
    });
    sections.push(`## Schemas\n\n${schemaLines.join("\n")}`);
  }

  return {
    title: baseTitle,
    route: api.route,
    markdown: `${sections.join("\n\n")}\n`,
  };
}

function renderApiMarkdown(
  source: ReaderSource,
  api: PublicationApi,
  includeFrontmatter = true,
): string {
  return renderApiPageMarkdown(source, api, includeFrontmatter).markdown;
}

function renderFaqIndexMarkdown(
  source: ReaderSource,
  locale: string,
  entries: PublicationFaq[],
  route: string,
  includeFrontmatter = true,
): string {
  const manifest = source.manifest;
  const t = readerMessages(locale);
  const header = includeFrontmatter
    ? formatFrontmatter({
        title: t.faq.title,
        route,
        locale,
        updatedAt: manifestUpdatedAt(manifest),
        url: canonicalOrMountedPageUrl(source, route),
      })
    : null;
  const lines = entries.map(
    (entry) =>
      `- [${entry.title}](${internalMarkdownLink(source, entry.route)})`,
  );
  const parts = header
    ? [header, `# ${t.faq.title}`, t.faq.sub]
    : [`# ${t.faq.title}`, t.faq.sub];
  if (lines.length > 0) {
    parts.push(lines.join("\n"));
  }
  return `${parts.join("\n\n")}\n`;
}

function renderApiIndexMarkdown(
  source: ReaderSource,
  locale: string,
  entries: PublicationApi[],
  route: string,
  includeFrontmatter = true,
): string {
  const manifest = source.manifest;
  const t = readerMessages(locale);
  const header = includeFrontmatter
    ? formatFrontmatter({
        title: t.api.reference,
        route,
        locale,
        updatedAt: manifestUpdatedAt(manifest),
        url: canonicalOrMountedPageUrl(source, route),
      })
    : null;
  const lines = entries.map(
    (entry) =>
      `- [${entry.title}](${internalMarkdownLink(source, entry.route)}) (${entry.apiVersion})`,
  );
  const parts = header
    ? [header, `# ${t.api.reference}`, t.api.catalogDesc]
    : [`# ${t.api.reference}`, t.api.catalogDesc];
  if (lines.length > 0) {
    parts.push(lines.join("\n"));
  }
  return `${parts.join("\n\n")}\n`;
}

function renderSiteIndexMarkdown(
  source: ReaderSource,
  includeFrontmatter = true,
): string {
  const manifest = source.manifest;
  const appearance = resolveSiteAppearance(manifest);
  const defaultLocale = manifest.locales.default;
  const t = readerMessages(defaultLocale);

  const header = includeFrontmatter
    ? formatFrontmatter({
        title: manifest.site.name,
        route: "/",
        locale: defaultLocale,
        updatedAt: manifestUpdatedAt(manifest),
        url: canonicalOrMountedPageUrl(source, "/"),
      })
    : null;

  const parts: string[] = header
    ? [header, `# ${manifest.site.name}`]
    : [`# ${manifest.site.name}`];
  const subtitle = appearance.hero.subtitle || appearance.brandSubtitle;
  if (subtitle) {
    parts.push(`> ${subtitle}`);
  }

  const sections = navSections(manifest, defaultLocale);
  for (const section of sections) {
    const heading = section.label || t.nav.documentation;
    const lines: string[] = [];
    for (const entry of section.entries) {
      if (entry.kind === "document" && entry.route) {
        const indent = "  ".repeat(Math.max(0, entry.depth));
        lines.push(
          `${indent}- [${entry.label}](${internalMarkdownLink(source, entry.route)})`,
        );
      } else if (entry.kind === "group") {
        const indent = "  ".repeat(Math.max(0, entry.depth));
        lines.push(`${indent}- **${entry.label}**`);
      }
    }
    if (lines.length > 0) {
      parts.push(`## ${heading}\n\n${lines.join("\n")}`);
    }
  }

  const localeFaqs = manifest.faqs.filter(
    (faq) => faq.locale.target === defaultLocale,
  );
  if (localeFaqs.length > 0) {
    const faqLines = localeFaqs.map(
      (faq) => `- [${faq.title}](${internalMarkdownLink(source, faq.route)})`,
    );
    parts.push(`## ${t.nav.faq}\n\n${faqLines.join("\n")}`);
  }

  const localeApis = manifest.apis.filter(
    (api) => api.locale.target === defaultLocale,
  );
  if (localeApis.length > 0) {
    const apiLines = localeApis.map(
      (api) => `- [${api.title}](${internalMarkdownLink(source, api.route)})`,
    );
    parts.push(`## ${t.nav.api}\n\n${apiLines.join("\n")}`);
  }

  return `${parts.join("\n\n")}\n`;
}

export interface RenderedPageMarkdown {
  kind: "index" | "document" | "faq" | "api" | "faq_index" | "api_index";
  title: string;
  route: string;
  locale: string;
  updatedAt?: string;
  markdown: string;
}

/**
 * Render one page from the frozen Active Publication into Markdown together
 * with its reader-safe metadata (never exposing internal identifiers).
 * Accepts either a canonical inner route (`/en/v1/guide`) or a `.md` endpoint
 * path (`/en/v1/guide.md`, `/index.md`), optionally carrying `source.mountPrefix`.
 */
export function renderMarkdownPageDetails(
  source: ReaderSource,
  routeOrPath: string,
  options: { includeFrontmatter?: boolean } = {},
): RenderedPageMarkdown | null {
  const includeFrontmatter = options.includeFrontmatter !== false;
  let normalizedTarget = normalizeRoutePath(routeOrPath);
  const mountPrefix = normalizeRoutePath(source.mountPrefix ?? "");
  if (
    mountPrefix !== "/" &&
    (normalizedTarget === mountPrefix ||
      normalizedTarget.startsWith(`${mountPrefix}/`))
  ) {
    const rest = normalizedTarget.slice(mountPrefix.length);
    normalizedTarget = rest ? normalizeRoutePath(rest) : "/";
  }
  if (normalizedTarget.toLowerCase().endsWith(".md")) {
    const stripped = normalizedTarget.slice(0, -3);
    normalizedTarget = stripped ? normalizeRoutePath(stripped) : "/";
  }

  const updatedAt = manifestUpdatedAt(source.manifest);
  if (normalizedTarget === "/index" || normalizedTarget === "/") {
    return {
      kind: "index",
      title: source.manifest.site.name,
      route: "/",
      locale: source.manifest.locales.default,
      ...(updatedAt ? { updatedAt } : {}),
      markdown: renderSiteIndexMarkdown(source, includeFrontmatter),
    };
  }

  const props = readerRouteProps(source, normalizedTarget);
  if (!props) return null;

  const apiPayloadCache = new Map<string, ApiPayload | null>();
  if (props.document) {
    return {
      kind: "document",
      title: props.document.title,
      route: props.document.route,
      locale: props.document.locale.actual || props.document.locale.target,
      ...(updatedAt ? { updatedAt } : {}),
      markdown: renderDocumentMarkdown(
        source,
        props.document,
        apiPayloadCache,
        includeFrontmatter,
      ),
    };
  }
  if (props.faq) {
    return {
      kind: "faq",
      title: props.faq.title,
      route: props.faq.route,
      locale: props.faq.locale.actual || props.faq.locale.target,
      ...(updatedAt ? { updatedAt } : {}),
      markdown: renderFaqMarkdown(
        source,
        props.faq,
        apiPayloadCache,
        includeFrontmatter,
      ),
    };
  }
  if (props.api) {
    const rendered = renderApiPageMarkdown(
      source,
      props.api,
      includeFrontmatter,
      props.apiPage,
    );
    return {
      kind: "api",
      title: rendered.title,
      route: rendered.route,
      locale: props.api.locale.actual || props.api.locale.target,
      ...(updatedAt ? { updatedAt } : {}),
      markdown: rendered.markdown,
    };
  }
  if (props.faqIndex) {
    const t = readerMessages(props.faqIndex.locale);
    return {
      kind: "faq_index",
      title: t.faq.title,
      route: normalizedTarget,
      locale: props.faqIndex.locale,
      ...(updatedAt ? { updatedAt } : {}),
      markdown: renderFaqIndexMarkdown(
        source,
        props.faqIndex.locale,
        props.faqIndex.entries,
        normalizedTarget,
        includeFrontmatter,
      ),
    };
  }
  if (props.apiIndex) {
    const t = readerMessages(props.apiIndex.locale);
    return {
      kind: "api_index",
      title: t.api.reference,
      route: normalizedTarget,
      locale: props.apiIndex.locale,
      ...(updatedAt ? { updatedAt } : {}),
      markdown: renderApiIndexMarkdown(
        source,
        props.apiIndex.locale,
        props.apiIndex.entries,
        normalizedTarget,
        includeFrontmatter,
      ),
    };
  }
  return null;
}

/**
 * Render one single-page Markdown endpoint (`<page>.md`, including `/index.md`)
 * from the frozen Active Publication. Returns `null` when no active route
 * matches (supporting historical `basePath` normalization via `readerRouteProps`).
 */
export function renderMarkdownPage(
  source: ReaderSource,
  innerPath: string,
): string | null {
  if (!isMarkdownPagePath(innerPath)) return null;
  return (
    renderMarkdownPageDetails(source, innerPath, {
      includeFrontmatter: true,
    })?.markdown ?? null
  );
}

/**
 * Render the Markdown representation for a known page route (shared with the
 * "Copy as Markdown" button so browser copies match `<page>.md` verbatim).
 */
export function renderPageMarkdownForRoute(
  source: ReaderSource,
  route: string,
): string | null {
  return renderMarkdownPage(source, rewriteRouteToMarkdownHref(route));
}

function orderedLocales(manifest: PublicationManifest): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  const push = (loc: string | undefined) => {
    if (!loc || seen.has(loc)) return;
    seen.add(loc);
    result.push(loc);
  };
  push(manifest.locales.default);
  for (const loc of manifest.locales.targets) {
    push(loc);
  }
  for (const doc of manifest.documents) push(doc.locale.target);
  for (const faq of manifest.faqs) push(faq.locale.target);
  for (const api of manifest.apis) push(api.locale.target);
  return result;
}

function orderedDocumentsForDistribution(
  manifest: PublicationManifest,
  index = manifestIndexFor(manifest),
): PublicationDocument[] {
  const seenRoutes = new Set<string>();
  const ordered: PublicationDocument[] = [];
  for (const locale of orderedLocales(manifest)) {
    const navDocs = index.orderedPages(locale);
    for (const page of navDocs) {
      const doc = index.document(page.documentId, locale);
      if (doc && doc.route === page.route && !seenRoutes.has(doc.route)) {
        seenRoutes.add(doc.route);
        ordered.push(doc);
      }
    }
    for (const doc of index.docsByLocale.get(locale) ?? []) {
      if (!seenRoutes.has(doc.route)) {
        seenRoutes.add(doc.route);
        ordered.push(doc);
      }
    }
  }
  return ordered;
}

function orderedFaqsForDistribution(
  manifest: PublicationManifest,
  index = manifestIndexFor(manifest),
): PublicationFaq[] {
  const seenRoutes = new Set<string>();
  const ordered: PublicationFaq[] = [];
  for (const locale of orderedLocales(manifest)) {
    for (const faq of index.faqsByLocale.get(locale) ?? []) {
      if (!seenRoutes.has(faq.route)) {
        seenRoutes.add(faq.route);
        ordered.push(faq);
      }
    }
  }
  return ordered;
}

function orderedApisForDistribution(
  manifest: PublicationManifest,
  index = manifestIndexFor(manifest),
): PublicationApi[] {
  const seenRoutes = new Set<string>();
  const ordered: PublicationApi[] = [];
  for (const locale of orderedLocales(manifest)) {
    for (const api of index.apisByLocale.get(locale) ?? []) {
      if (!seenRoutes.has(api.route)) {
        seenRoutes.add(api.route);
        ordered.push(api);
      }
    }
  }
  return ordered;
}

function truncateUtf8ToBytes(value: string, maxBytes: number): string {
  if (Buffer.byteLength(value, "utf8") <= maxBytes) return value;
  const buf = Buffer.from(value, "utf8");
  let end = Math.max(0, Math.min(maxBytes, buf.length));
  // Back up past UTF-8 continuation bytes (10xxxxxx) so we never cut a multibyte char.
  while (end > 0 && (buf[end] & 0xc0) === 0x80) {
    end -= 1;
  }
  return buf.subarray(0, end).toString("utf8");
}

function llmsHeader(source: ReaderSource): string {
  const manifest = source.manifest;
  const appearance = resolveSiteAppearance(manifest);
  const subtitle = (
    appearance.hero.subtitle ||
    appearance.brandSubtitle ||
    ""
  ).trim();
  const base = normalizeCanonicalBaseUrl(source.canonicalBaseUrl);
  const lines: string[] = [`# ${manifest.site.name}`];
  if (subtitle) {
    lines.push("", `> ${subtitle}`);
  }
  lines.push("");
  if (base) {
    lines.push(`- Base URL: ${base}`);
  }
  lines.push(`- Default Locale: ${manifest.locales.default}`);
  return lines.join("\n");
}

/** Generate `/llms.txt` index from the Active Publication Manifest (spec §5.1). */
export function buildLlmsTxt(source: ReaderSource): string {
  const manifest = source.manifest;
  const sections: string[] = [llmsHeader(source)];

  const docs = orderedDocumentsForDistribution(manifest);
  if (docs.length > 0) {
    const docLines = docs.map((doc) => {
      const href = markdownHrefForRoute(source, doc.route);
      const summary = extractKdocSummary(doc.body.content as RenderNode[], {
        maxLength: 140,
        context: snippetSummaryContext(manifest, doc.bindings),
      });
      return summary
        ? `- [${doc.title}](${href}): ${summary}`
        : `- [${doc.title}](${href})`;
    });
    sections.push(`## Documents\n\n${docLines.join("\n")}`);
  }

  const faqs = orderedFaqsForDistribution(manifest);
  if (faqs.length > 0) {
    const faqLines = faqs.map(
      (faq) => `- [${faq.title}](${markdownHrefForRoute(source, faq.route)})`,
    );
    sections.push(`## FAQs\n\n${faqLines.join("\n")}`);
  }

  const apis = orderedApisForDistribution(manifest);
  if (apis.length > 0) {
    const apiLines = apis.map(
      (api) => `- [${api.title}](${markdownHrefForRoute(source, api.route)})`,
    );
    sections.push(`## API Reference\n\n${apiLines.join("\n")}`);
  }

  return `${sections.join("\n\n")}\n`;
}

/**
 * Generate `/llms-full.txt` by concatenating full page Markdown in
 * `defaultLocale-first -> nav tree -> documents -> FAQs -> APIs` order,
 * checking UTF-8 byte length strictly at document boundaries (spec §5.2).
 *
 * P8-T020: pages are rendered lazily and the byte budget is tracked with one
 * linear counter per appended segment. Once the next complete page (plus the
 * truncation footer) would leave the budget, generation stops: pages after the
 * boundary are never rendered or traversed.
 */
export function buildLlmsFullTxt(
  source: ReaderSource,
  options: BuildLlmsFullOptions = {},
): LlmsFullResult {
  const manifest = source.manifest;
  const dist = effectiveSiteDistribution(source.distribution);
  const maxBytes =
    typeof options.maxBytes === "number" &&
    Number.isInteger(options.maxBytes) &&
    options.maxBytes > 0
      ? options.maxBytes
      : dist.llmsFullMaxBytes;

  const apiPayloadCache = new Map<string, ApiPayload | null>();
  const index = manifestIndexFor(manifest);
  const entries: Array<{
    title: string;
    mdHref: string;
    render: () => string;
  }> = [];

  for (const doc of orderedDocumentsForDistribution(manifest, index)) {
    entries.push({
      title: doc.title,
      mdHref: markdownHrefForRoute(source, doc.route),
      render: () =>
        renderDocumentMarkdown(source, doc, apiPayloadCache).trimEnd(),
    });
  }
  for (const faq of orderedFaqsForDistribution(manifest, index)) {
    entries.push({
      title: faq.title,
      mdHref: markdownHrefForRoute(source, faq.route),
      render: () => renderFaqMarkdown(source, faq, apiPayloadCache).trimEnd(),
    });
  }
  for (const api of orderedApisForDistribution(manifest, index)) {
    entries.push({
      title: api.title,
      mdHref: markdownHrefForRoute(source, api.route),
      render: () => renderApiMarkdown(source, api).trimEnd(),
    });
  }

  const totalPages = entries.length;
  const header = llmsHeader(source);
  const base = normalizeCanonicalBaseUrl(source.canonicalBaseUrl);
  const llmsTxtHref = base
    ? `${base}/llms.txt`
    : withMountPrefix(source.mountPrefix ?? "", "/llms.txt");
  let renderedPages = 0;

  if (totalPages === 0) {
    const body = `${header}\n`;
    const byteLength = Buffer.byteLength(body, "utf8");
    return {
      body,
      truncated: false,
      includedPages: 0,
      totalPages: 0,
      byteLength,
      renderedPages: 0,
      headers: {
        "x-docfabric-truncated": "false",
        "x-docfabric-included-pages": "0",
        "x-docfabric-total-pages": "0",
      },
    };
  }

  const separator = "\n\n---\n\n";
  const separatorBytes = Buffer.byteLength(separator, "utf8");
  const newlineBytes = Buffer.byteLength("\n", "utf8");
  const truncationHead = (included: number): string =>
    `${separator}## Truncated\n\nOutput truncated at document boundary (${included} of ${totalPages} pages included; limit ${maxBytes} bytes). Remaining pages:\n`;
  const moreLine = (count: number): string =>
    `- ... and ${count} more pages (see ${llmsTxtHref})\n`;

  let current = header;
  let currentBytes = Buffer.byteLength(current, "utf8");
  let includedPages = 0;

  for (let i = 0; i < totalPages; i += 1) {
    const body = entries[i].render();
    renderedPages += 1;
    options.onPageRender?.(i);
    const bodyBytes = Buffer.byteLength(body, "utf8");
    const remainingCount = totalPages - (i + 1);
    const bodyStart = currentBytes + separatorBytes + bodyBytes;
    if (remainingCount === 0) {
      if (bodyStart + newlineBytes <= maxBytes) {
        current += `${separator}${body}`;
        currentBytes = bodyStart;
        includedPages = i + 1;
      }
      break;
    }
    const minFooterBytes =
      Buffer.byteLength(truncationHead(i + 1), "utf8") +
      Buffer.byteLength(moreLine(remainingCount), "utf8");
    if (bodyStart + minFooterBytes <= maxBytes) {
      current += `${separator}${body}`;
      currentBytes = bodyStart;
      includedPages = i + 1;
    } else {
      break;
    }
  }

  if (includedPages === totalPages) {
    const body = `${current}\n`;
    const byteLength = currentBytes + newlineBytes;
    return {
      body,
      truncated: false,
      includedPages: totalPages,
      totalPages,
      byteLength,
      renderedPages,
      headers: {
        "x-docfabric-truncated": "false",
        "x-docfabric-included-pages": String(totalPages),
        "x-docfabric-total-pages": String(totalPages),
      },
    };
  }

  let footer = truncationHead(includedPages);
  let footerBytes = Buffer.byteLength(footer, "utf8");
  let remainingAppended = 0;

  for (let idx = includedPages; idx < totalPages; idx += 1) {
    const entry = entries[idx];
    const line = `- [${entry.title}](${entry.mdHref})\n`;
    const lineBytes = Buffer.byteLength(line, "utf8");
    const leftAfter = totalPages - (idx + 1);
    const reserveBytes =
      leftAfter > 0 ? Buffer.byteLength(moreLine(leftAfter), "utf8") : 0;
    if (currentBytes + footerBytes + lineBytes + reserveBytes <= maxBytes) {
      footer += line;
      footerBytes += lineBytes;
      remainingAppended += 1;
    } else {
      break;
    }
  }

  const omittedLinks = totalPages - includedPages - remainingAppended;
  if (omittedLinks > 0) {
    const fallbackNote = moreLine(omittedLinks);
    const fallbackBytes = Buffer.byteLength(fallbackNote, "utf8");
    if (currentBytes + footerBytes + fallbackBytes <= maxBytes) {
      footer += fallbackNote;
      footerBytes += fallbackBytes;
    }
  }

  let body = current + footer;
  if (Buffer.byteLength(body, "utf8") > maxBytes) {
    // Fallback when even header + footer exceeds a synthetic tiny maxBytes:
    // keep strictly within maxBytes without splitting any included document.
    const minimal = `${header}\n\n<!-- Truncated: ${includedPages}/${totalPages} pages; see ${llmsTxtHref} -->\n`;
    body =
      Buffer.byteLength(minimal, "utf8") <= maxBytes
        ? minimal
        : truncateUtf8ToBytes(`${header}\n`, maxBytes);
  }

  const byteLength = Buffer.byteLength(body, "utf8");
  return {
    body,
    truncated: true,
    includedPages,
    totalPages,
    byteLength,
    renderedPages,
    headers: {
      "x-docfabric-truncated": "true",
      "x-docfabric-included-pages": String(includedPages),
      "x-docfabric-total-pages": String(totalPages),
    },
  };
}

export interface AiDistributionResult {
  status: 200 | 404;
  body?: string;
  contentType?: string;
  extraHeaders?: Record<string, string>;
}

/**
 * P8-T020: `/llms.txt` and `/llms-full.txt` are pure functions of an immutable
 * build id (plus the canonical base, mount prefix and byte budget). A warm
 * build never re-renders every page for the same text surface again.
 */
export interface AiDistributionCacheOptions {
  /** Test probe: reports whether this call hit the build cache. */
  onCache?: (hit: boolean) => void;
}

const AI_DISTRIBUTION_CACHE_MAX = 16;
const aiDistributionCache = new Map<string, AiDistributionResult>();

function aiCacheKey(source: ReaderSource, innerPath: string): string {
  const dist = effectiveSiteDistribution(source.distribution);
  return [
    source.mode,
    source.buildId ?? source.publicationId,
    source.manifest.site?.siteId ?? "",
    innerPath.toLowerCase(),
    source.canonicalBaseUrl ?? "",
    source.mountPrefix ?? "",
    String(dist.llmsFullMaxBytes),
  ].join("\u0000");
}

/**
 * Route-scoped AI distribution builder with an immutable-build result cache.
 * `*.md` pages are not cached as a whole site surface; they are already one
 * page each in the build.
 */
export function buildAiDistribution(
  source: ReaderSource,
  innerPath: string,
): AiDistributionResult {
  const dist = effectiveSiteDistribution(source.distribution);
  const lower = innerPath.toLowerCase();
  if (lower === "/llms.txt") {
    return dist.llmsTxtEnabled
      ? {
          status: 200,
          body: buildLlmsTxt(source),
          contentType: "text/plain; charset=utf-8",
        }
      : { status: 404 };
  }
  if (lower === "/llms-full.txt") {
    if (!dist.llmsFullTxtEnabled) {
      return { status: 404 };
    }
    const full = buildLlmsFullTxt(source);
    return {
      status: 200,
      body: full.body,
      contentType: "text/plain; charset=utf-8",
      extraHeaders: full.headers,
    };
  }
  if (isMarkdownPagePath(innerPath)) {
    if (dist.markdownEndpointsEnabled) {
      const markdown = renderMarkdownPage(source, innerPath);
      if (markdown !== null) {
        return {
          status: 200,
          body: markdown,
          contentType: "text/markdown; charset=utf-8",
        };
      }
    }
    return { status: 404 };
  }
  return { status: 404 };
}

export function buildAiDistributionCached(
  source: ReaderSource,
  innerPath: string,
  options: AiDistributionCacheOptions = {},
): AiDistributionResult {
  const lower = innerPath.toLowerCase();
  const cacheable = lower === "/llms.txt" || lower === "/llms-full.txt";
  const key = cacheable ? aiCacheKey(source, innerPath) : "";
  if (cacheable) {
    const cached = aiDistributionCache.get(key);
    if (cached) {
      options.onCache?.(true);
      return cached;
    }
  }
  const result = buildAiDistribution(source, innerPath);
  options.onCache?.(false);
  if (cacheable && result.status === 200) {
    if (aiDistributionCache.size >= AI_DISTRIBUTION_CACHE_MAX) {
      const oldest = aiDistributionCache.keys().next().value;
      if (oldest !== undefined) aiDistributionCache.delete(oldest);
    }
    aiDistributionCache.set(key, result);
  }
  return result;
}

/** Drop cached text surfaces for one build and/or site (Core invalidation). */
export function clearAiDistributionCache(
  buildId?: string,
  siteId?: string,
): number {
  if (!buildId && !siteId) {
    const count = aiDistributionCache.size;
    aiDistributionCache.clear();
    return count;
  }
  let removed = 0;
  for (const key of aiDistributionCache.keys()) {
    const parts = key.split("\u0000");
    if ((buildId && parts[1] === buildId) || (siteId && parts[2] === siteId)) {
      aiDistributionCache.delete(key);
      removed += 1;
    }
  }
  return removed;
}

registerCacheInvalidator(({ buildId, siteId }) => {
  clearAiDistributionCache(buildId, siteId);
});

/** Format Cloudflare Pages / Netlify `_redirects` lines (spec §3.2). */
export function formatStaticRedirectsFile(
  redirects: readonly StaticRedirectRule[],
  mountPrefix = "",
): string {
  if (redirects.length === 0) {
    return "# DocFabric static redirects (none configured)\n";
  }
  const lines = redirects.map((rule) => {
    const source = withMountPrefix(mountPrefix, rule.sourcePath);
    const target = rule.targetPath.startsWith("/")
      ? withMountPrefix(mountPrefix, rule.targetPath)
      : rule.targetPath;
    return `${source} ${target} ${rule.statusCode}`;
  });
  return `${lines.join("\n")}\n`;
}

export interface StaticExportArtifactsOptions {
  outDir: string;
  source: ReaderSource;
  redirects?: readonly StaticRedirectRule[];
}

export interface StaticExportArtifactsSummary {
  files: string[];
}

function writeInsideOutDir(
  outDir: string,
  relativePath: string,
  content: string,
): string {
  const cleanRel = relativePath.replace(/^\/+/, "");
  const root = path.resolve(outDir);
  const destination = path.resolve(root, cleanRel);
  if (destination !== root && !destination.startsWith(`${root}${path.sep}`)) {
    throw new Error(`Unsafe static export path: ${relativePath}`);
  }
  fs.mkdirSync(path.dirname(destination), { recursive: true });
  fs.writeFileSync(destination, content, "utf8");
  return cleanRel;
}

/**
 * Emit all SEO & AI-Ready static artifacts for `DOCFABRIC_RENDERER_MODE=export`:
 * `robots.txt`, `sitemap.xml` (only when `DOCFABRIC_SITE_BASE_URL` is valid),
 * `llms.txt`, `llms-full.txt`, `*.md` (including `index.md`), and `_redirects`.
 */
export function writeStaticExportArtifacts(
  options: StaticExportArtifactsOptions,
): StaticExportArtifactsSummary {
  const { outDir, source, redirects = [] } = options;
  const dist = effectiveSiteDistribution(source.distribution);
  const accessMode = source.manifest.site?.access?.mode ?? "public";
  const mountPrefix = source.mountPrefix ?? "";
  const written: string[] = [];

  const robotsTxt = buildRobotsTxt({
    accessMode,
    distribution: dist,
    canonicalBaseUrl: source.canonicalBaseUrl,
  });
  written.push(writeInsideOutDir(outDir, "robots.txt", robotsTxt));

  const sitemapXml = buildSitemapXml({
    manifest: source.manifest,
    accessMode,
    distribution: dist,
    canonicalBaseUrl: source.canonicalBaseUrl,
    excludedInnerPaths: redirects.map((rule) => rule.sourcePath),
  });
  if (sitemapXml) {
    written.push(writeInsideOutDir(outDir, "sitemap.xml", sitemapXml));
  }

  if (dist.llmsTxtEnabled) {
    written.push(writeInsideOutDir(outDir, "llms.txt", buildLlmsTxt(source)));
  }

  if (dist.llmsFullTxtEnabled) {
    const llmsFull = buildLlmsFullTxt(source);
    written.push(writeInsideOutDir(outDir, "llms-full.txt", llmsFull.body));
  }

  if (dist.markdownEndpointsEnabled) {
    const indexMd = renderMarkdownPage(source, "/index.md");
    if (indexMd) {
      written.push(writeInsideOutDir(outDir, "index.md", indexMd));
    }
    for (const route of readerRoutes(source)) {
      if (!route.slug) continue;
      const mdPath = `/${route.slug}.md`;
      const mdBody = renderMarkdownPage(source, mdPath);
      if (mdBody) {
        written.push(writeInsideOutDir(outDir, `${route.slug}.md`, mdBody));
      }
    }
  }

  written.push(
    writeInsideOutDir(
      outDir,
      "_redirects",
      formatStaticRedirectsFile(redirects, mountPrefix),
    ),
  );

  return { files: written };
}
