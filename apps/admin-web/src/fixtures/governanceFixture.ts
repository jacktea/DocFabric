/**
 * P8-T003 offline governance fixture.
 *
 * Fixture data is only for the demo console and UI evidence. It mirrors the
 * formal ProjectGovernance/GovernanceDocument/DocumentHealth shapes and the same
 * marker/filter/sort vocabulary as the server; it is never used as proof of a
 * real integration. `scenario=empty|error|health-error|health-loading` lets the
 * UI checks reach mutually exclusive states without inventing production data.
 */
import type { DocumentHealth } from "../services/editorService.ts";
import {
  governanceMatches,
  sortGovernanceDocuments,
  type CoreGovernanceDocument,
  type CoreProjectGovernance,
  type GovernanceQuery,
} from "../services/governanceModel.ts";

function utcDate(offsetDays: number): string {
  const now = new Date();
  const date = new Date(
    Date.UTC(
      now.getUTCFullYear(),
      now.getUTCMonth(),
      now.getUTCDate() + offsetDays,
    ),
  );
  return date.toISOString().slice(0, 10);
}

export const today = utcDate(0);
export const yesterday = utcDate(-1);
export const tomorrow = utcDate(1);

const marker = (
  document: Omit<
    CoreGovernanceDocument,
    "needsReview" | "expired" | "unassigned"
  >,
): CoreGovernanceDocument => ({
  ...document,
  needsReview: document.reviewDate !== null && today >= document.reviewDate,
  expired: document.expirationDate !== null && today > document.expirationDate,
  unassigned: document.ownerUserId === null,
});

export const FIXTURE_GOVERNANCE_DOCUMENTS: CoreGovernanceDocument[] = [
  marker({
    documentId: "doc-1",
    spaceId: "space-user-guide",
    ownerUserId: "user-admin",
    reviewDate: yesterday,
    expirationDate: null,
    brokenReferences: 3,
    unverifiedReferences: 1,
    variants: [
      {
        locale: "zh-CN",
        title: "用户与角色权限配置指南",
        editorialState: "in_review",
        approvedRevision: 23,
        reviewRevision: 24,
      },
    ],
  }),
  marker({
    documentId: "doc-2",
    spaceId: "space-user-guide",
    ownerUserId: null,
    reviewDate: null,
    expirationDate: yesterday,
    brokenReferences: 0,
    unverifiedReferences: 0,
    variants: [
      {
        locale: "zh-CN",
        title: "2025 年度企业服务等级协议（SLA）实施细则",
        editorialState: "approved",
        approvedRevision: 17,
        reviewRevision: null,
      },
    ],
  }),
  marker({
    documentId: "doc-3",
    spaceId: "space-dev-knowledge",
    ownerUserId: "user-editor-1",
    reviewDate: tomorrow,
    expirationDate: null,
    brokenReferences: 2,
    unverifiedReferences: 1,
    variants: [
      {
        locale: "zh-CN",
        title: "OpenAPI 3.0 网关对接指南",
        editorialState: "approved",
        approvedRevision: 12,
        reviewRevision: null,
      },
    ],
  }),
  marker({
    documentId: "doc-4",
    spaceId: "space-dev-knowledge",
    ownerUserId: null,
    reviewDate: yesterday,
    expirationDate: null,
    brokenReferences: 0,
    unverifiedReferences: 0,
    variants: [
      {
        locale: "zh-CN",
        title: "BOM 批量导出与审批工作流",
        editorialState: "draft",
        approvedRevision: null,
        reviewRevision: null,
      },
    ],
  }),
  marker({
    documentId: "doc-5",
    spaceId: "space-ops-delivery",
    ownerUserId: "user-reviewer",
    reviewDate: tomorrow,
    expirationDate: tomorrow,
    brokenReferences: 0,
    unverifiedReferences: 0,
    variants: [
      {
        locale: "zh-CN",
        title: "故障响应手册",
        editorialState: "approved",
        approvedRevision: 6,
        reviewRevision: null,
      },
    ],
  }),
  marker({
    documentId: "doc-6",
    spaceId: "space-internal-rd",
    ownerUserId: null,
    reviewDate: null,
    expirationDate: null,
    brokenReferences: 0,
    unverifiedReferences: 0,
    variants: [
      {
        locale: "zh-CN",
        title: "归档接口变更说明",
        editorialState: "archived",
        approvedRevision: 3,
        reviewRevision: null,
      },
    ],
  }),
];

function healthy(document: CoreGovernanceDocument): CoreGovernanceDocument {
  return {
    ...document,
    needsReview: false,
    expired: false,
    unassigned: false,
    brokenReferences: 0,
    unverifiedReferences: 0,
  };
}

function summaryOf(documents: CoreGovernanceDocument[]) {
  const summary = {
    documents: documents.length,
    affectedDocuments: 0,
    issues: 0,
    needsReview: 0,
    expired: 0,
    broken: 0,
    unassignedOwner: 0,
    brokenReferences: 0,
    unverifiedReferences: 0,
  };
  for (const document of documents) {
    const markers =
      Number(document.needsReview) +
      Number(document.expired) +
      Number(document.brokenReferences > 0) +
      Number(document.unassigned);
    if (markers > 0) summary.affectedDocuments += 1;
    if (document.needsReview) summary.needsReview += 1;
    if (document.expired) summary.expired += 1;
    if (document.brokenReferences > 0) summary.broken += 1;
    if (document.unassigned) summary.unassignedOwner += 1;
    summary.brokenReferences += document.brokenReferences;
    summary.unverifiedReferences += document.unverifiedReferences;
  }
  summary.issues =
    summary.needsReview +
    summary.expired +
    summary.broken +
    summary.unassignedOwner;
  return summary;
}

export function fixtureGovernance(
  projectId: string,
  query: GovernanceQuery = {},
  scenario = "",
): CoreProjectGovernance {
  const documents =
    scenario === "empty"
      ? FIXTURE_GOVERNANCE_DOCUMENTS.map(healthy)
      : FIXTURE_GOVERNANCE_DOCUMENTS;
  const matched = sortGovernanceDocuments(
    documents.filter((document) => governanceMatches(document, query)),
    query.sort ?? "urgency",
  );
  const limit = Math.min(Math.max(query.limit ?? 50, 1), 100);
  let offset = 0;
  if (query.cursor) {
    const match = /^fixture-offset:([0-9]+)$/.exec(query.cursor);
    if (!match) {
      const error = new Error("治理列表游标已失效，请重新加载。") as Error & {
        status: number;
        code: string;
      };
      error.status = 400;
      error.code = "INVALID_CURSOR";
      throw error;
    }
    offset = Number(match[1]);
  }
  const page = matched.slice(offset, offset + limit);
  const nextOffset = offset + page.length;
  return {
    projectId,
    evaluatedOn: today,
    summary: summaryOf(documents),
    total: matched.length,
    items: page,
    nextCursor:
      nextOffset < matched.length ? `fixture-offset:${nextOffset}` : null,
  };
}

function issue(
  pointer: string,
  blockId: string,
  referenceType:
    | "document_reference"
    | "snippet_reference"
    | "asset_reference"
    | "api_reference"
    | "block_link"
    | "external_link",
  targetId: string,
  status: "broken" | "unverified",
  reason:
    | "target_unavailable"
    | "target_archived"
    | "target_locale_missing"
    | "target_unapproved"
    | "anchor_missing"
    | "revision_missing"
    | "revision_unapproved"
    | "revision_invalid"
    | "asset_missing"
    | "operation_missing"
    | "external_not_checked",
  anchor: string | null = null,
  operationId: string | null = null,
  extras?: {
    targetTitle?: string | null;
    sourceTitle?: string | null;
    blockExcerpt?: string | null;
  },
): DocumentHealth["contexts"][number]["issues"][number] {
  return {
    pointer,
    blockId,
    referenceType,
    targetId,
    anchor,
    operationId,
    status,
    reason,
    ...(extras ?? {}),
  };
}

export function fixtureGovernanceHealth(
  documentId: string,
  scenario = "",
): DocumentHealth {
  if (scenario === "health-error") {
    const error = new Error("依赖健康检测暂不可用，请稍后重试。") as Error & {
      status: number;
    };
    error.status = 503;
    throw error;
  }
  const document = FIXTURE_GOVERNANCE_DOCUMENTS.find(
    (entry) => entry.documentId === documentId,
  );
  if (!document) {
    const error = new Error("文档不存在或不可见") as Error & { status: number };
    error.status = 404;
    throw error;
  }
  const locale = document.variants[0]?.locale ?? "zh-CN";
  const approved = document.variants[0]?.approvedRevision ?? null;
  if (documentId === "doc-1") {
    return {
      documentId,
      evaluatedOn: today,
      contexts: [
        {
          kind: "working_copy",
          locale,
          revision: null,
          issues: [
            issue(
              "/content/3",
              "editor-ref-doc",
              "document_reference",
              "doc-archived",
              "broken",
              "target_unavailable",
              null,
              null,
              {
                targetTitle: null,
                sourceTitle: "用户与角色权限配置指南",
                blockExcerpt: null,
              },
            ),
            issue(
              // P8-T008 演示：长段落中部的页内锚点坏链，指针精确到 link mark；
              // 编辑器 fixture 的 editor-anchor-note 段内“脚注 1”携带对应 href。
              "/content/2/content/1/marks/0",
              "editor-anchor-note",
              "block_link",
              "editor-footnote-1",
              "broken",
              "anchor_missing",
            ),
            issue(
              "/content/5",
              "editor-ref-asset",
              "asset_reference",
              "asset-missing",
              "broken",
              "asset_missing",
              null,
              null,
              {
                targetTitle: null,
                sourceTitle: "用户与角色权限配置指南",
                blockExcerpt: "参见角色授权矩阵示意图",
              },
            ),
            issue(
              "/content/7/content/0/marks/0",
              "editor-ref-external",
              "external_link",
              "https://example.com/guide",
              "unverified",
              "external_not_checked",
              null,
              null,
              {
                targetTitle: "https://example.com/guide",
                sourceTitle: "用户与角色权限配置指南",
                blockExcerpt: "外部合规参考文档链接",
              },
            ),
          ],
          issuesTruncated: false,
          summary: { references: 6, broken: 3, unverified: 1 },
        },
        {
          kind: "revision",
          locale,
          revision: approved,
          issues: [],
          issuesTruncated: false,
          summary: { references: 4, broken: 0, unverified: 0 },
        },
      ],
      summary: { references: 10, broken: 3, unverified: 1 },
    };
  }
  if (documentId === "doc-3") {
    return {
      documentId,
      evaluatedOn: today,
      contexts: [
        {
          kind: "working_copy",
          locale,
          revision: null,
          issues: [
            issue(
              "/content/2",
              "editor-api-consumers",
              "api_reference",
              "api-gateway",
              "broken",
              "operation_missing",
              null,
              "getLegacy",
            ),
            issue(
              "/content/4",
              "editor-doc-anchor",
              "document_reference",
              "doc-release-notes",
              "broken",
              "anchor_missing",
              "v2-removed",
            ),
            issue(
              "/content/6/content/0/marks/0",
              "editor-external",
              "external_link",
              "https://status.example.com",
              "unverified",
              "external_not_checked",
            ),
          ],
          issuesTruncated: false,
          summary: { references: 6, broken: 2, unverified: 1 },
        },
      ],
      summary: { references: 6, broken: 2, unverified: 1 },
    };
  }
  return {
    documentId,
    evaluatedOn: today,
    contexts: [
      {
        kind: "working_copy",
        locale,
        revision: null,
        issues: [],
        issuesTruncated: false,
        summary: { references: 3, broken: 0, unverified: 0 },
      },
    ],
    summary: { references: 3, broken: 0, unverified: 0 },
  };
}
