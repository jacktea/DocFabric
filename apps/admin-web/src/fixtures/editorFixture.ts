import { randomId } from "../utils/randomId.ts";
import { FIXTURE_DOCUMENTS, FIXTURE_SPACES } from "./mockData.ts";
import {
  EditorError,
  MissingLocaleVariantError,
  type CreateDocumentVariantInput,
  type DuplicateDocumentInput,
  type EditorService,
  type EditorSnapshot,
  type SaveDraft,
  type SaveDraftResult,
  type Tagged,
  type WorkingCopy,
  type Editorial,
  type DocumentGovernance,
  type DocumentHealth,
  type HealthIssue,
  type ReferenceDocument,
  type ReplaceDocumentGovernance,
  type Revision,
  type EditorialReviewerCandidate,
  type EditorialReviewerCandidateList,
} from "../services/editorService.ts";
import type { KDocDocument } from "@docfabric/kdoc-tiptap";

/** Fixture governance dates stay relative so the demo keeps a stable mix of
 * due, healthy and unassigned Documents regardless of the wall clock. */
function fixtureDate(offsetDays: number): string {
  const date = new Date(Date.now() + offsetDays * 86400000);
  return date.toISOString().slice(0, 10);
}

function fixtureGovernance(
  documentId: string,
  ownerUserId: string | null,
  reviewDate: string | null,
  expirationDate: string | null,
): DocumentGovernance {
  const evaluatedOn = fixtureDate(0);
  return {
    documentId,
    ownerUserId,
    reviewDate,
    expirationDate,
    needsReview: reviewDate !== null && evaluatedOn >= reviewDate,
    expired: expirationDate !== null && evaluatedOn > expirationDate,
    evaluatedOn,
  };
}

function fixtureHealthSummary(issues: HealthIssue[], references: number) {
  return {
    references,
    broken: issues.filter((issue) => issue.status === "broken").length,
    unverified: issues.filter((issue) => issue.status === "unverified").length,
  };
}

/** Fixture health mirrors the HTTP shape. Default content is healthy; the
 * health-broken scenario adds one locatable issue per problem class so the
 * editor panel can be exercised without a real Core. */
function fixtureHealth(
  documentId: string,
  locale: string,
  approvedRevision: number | null,
  scenario: string,
): DocumentHealth {
  const issues: HealthIssue[] =
    scenario === "health-broken"
      ? [
          {
            pointer: "/content/0",
            blockId: "editor-description",
            referenceType: "document_reference",
            targetId: "doc-missing",
            targetTitle: null,
            sourceTitle: "概览说明",
            blockExcerpt: null,
            anchor: null,
            operationId: null,
            status: "broken",
            reason: "target_unavailable",
          },
          {
            pointer: "/content/1",
            blockId: "editor-asset-img",
            referenceType: "asset_reference",
            targetId: "ast-missing",
            targetTitle: null,
            sourceTitle: "概览说明",
            blockExcerpt: "系统架构图与部署拓扑说明",
            anchor: null,
            operationId: null,
            status: "broken",
            reason: "asset_missing",
          },
          {
            pointer: "/content/2/content/0/marks/0",
            blockId: "editor-snippet-disclaimer",
            referenceType: "external_link",
            targetId: "https://example.com/guide",
            targetTitle: "https://example.com/guide",
            sourceTitle: "概览说明",
            blockExcerpt: "详情请参考外部安全合规指南",
            anchor: null,
            operationId: null,
            status: "unverified",
            reason: "external_not_checked",
          },
        ]
      : [];
  const workingCopy = {
    kind: "working_copy" as const,
    locale,
    revision: null,
    issues,
    issuesTruncated: false,
    summary: fixtureHealthSummary(issues, scenario === "health-broken" ? 3 : 2),
  };
  const contexts: DocumentHealth["contexts"] = [workingCopy];
  let total = workingCopy.summary.references;
  if (approvedRevision !== null) {
    const revisionIssues =
      scenario === "health-broken" ? issues.slice(0, 1) : [];
    const revision = {
      kind: "revision" as const,
      locale,
      revision: approvedRevision,
      issues: revisionIssues,
      issuesTruncated: false,
      summary: fixtureHealthSummary(
        revisionIssues,
        scenario === "health-broken" ? 1 : 2,
      ),
    };
    contexts.push(revision);
    total += revision.summary.references;
  }
  return {
    documentId,
    evaluatedOn: fixtureDate(0),
    contexts,
    summary: fixtureHealthSummary(
      contexts.flatMap((context) => context.issues),
      total,
    ),
  };
}

function isFixtureBusinessDate(value: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return false;
  const [year, month, day] = match.slice(1).map(Number);
  if (year < 1970 || year > 9999) return false;
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
  );
}

const body: KDocDocument = {
  schema: "kdoc",
  version: 1,
  type: "document",
  content: [
    {
      type: "heading",
      id: "editor-intro",
      attrs: { level: 2 },
      content: [{ type: "text", text: "配置用户与角色权限" }],
    },
    {
      type: "paragraph",
      id: "editor-description",
      content: [
        {
          type: "text",
          text: "在 AirPLM 中，知识空间承载内容归属与权限。通过以下步骤，为团队配置合适的角色与访问范围。",
        },
      ],
    },
    {
      // P8-T008 演示：长段落中部的页内锚点坏链（#editor-footnote-1 的目标块
      // 不存在），供治理「定位」演示行内高亮——闪烁窗口内只有“脚注 1”四个字
      // 被标出，而不是整段。
      type: "paragraph",
      id: "editor-anchor-note",
      content: [
        {
          type: "text",
          text: "权限矩阵的完整取值范围与空间继承规则的推导过程，统一记录在本节末尾的汇总表中；关于默认角色分配的详细说明位于",
        },
        {
          type: "text",
          text: "脚注 1",
          marks: [{ type: "link", attrs: { href: "#editor-footnote-1" } }],
        },
        {
          type: "text",
          text: "，而目录树与知识空间边界的历史沿革另见附录的对应章节。若锚点缺失，治理面板会把该链接标记为坏链，便于在发布前修复，不影响其余引用的校验结果。",
        },
      ],
    },
    {
      type: "callout",
      id: "editor-tip",
      attrs: { kind: "info" },
      content: [
        {
          type: "paragraph",
          id: "editor-tip-text",
          content: [
            {
              type: "text",
              text: "文件夹与父文档用于组织统一空间树，不形成独立权限边界。",
              marks: [{ type: "bold" }],
            },
          ],
        },
      ],
    },
    {
      type: "heading",
      id: "editor-steps",
      attrs: { level: 2 },
      content: [{ type: "text", text: "配置步骤" }],
    },
    {
      type: "bulletList",
      id: "editor-list",
      content: [
        {
          type: "listItem",
          id: "editor-item-1",
          content: [
            {
              type: "paragraph",
              id: "editor-item-text-1",
              content: [
                { type: "text", text: "在项目设置中确认成员与默认角色。" },
              ],
            },
          ],
        },
        {
          type: "listItem",
          id: "editor-item-2",
          content: [
            {
              type: "paragraph",
              id: "editor-item-text-2",
              content: [
                {
                  type: "text",
                  text: "按知识空间设置继承规则，再核对文档的有效权限。",
                },
              ],
            },
          ],
        },
      ],
    },
    {
      type: "codeBlock",
      id: "editor-code",
      attrs: { language: "shell" },
      content: [
        {
          type: "text",
          text: "# 检查文档与空间的权限范围\nGET /projects/{projectId}/permissions?documentId={documentId}",
        },
      ],
    },
    {
      type: "image",
      id: "editor-asset-img",
      attrs: {
        assetId: "ast-arch-diagram",
        altText: "AirPLM 权限架构示意图",
      },
    },
    {
      type: "snippetRef",
      id: "editor-snippet-disclaimer",
      attrs: {
        snippetId: "snp-security-disclaimer",
        revision: 3,
      },
    },
  ],
};

const SSO_BASE_BODY: KDocDocument = {
  schema: "kdoc",
  version: 1,
  type: "document",
  content: [
    {
      type: "heading",
      id: "sso-heading-1",
      attrs: { level: 2 },
      content: [
        { type: "text", text: "一、SAML 2.0 与 OIDC 统一单点登录接入配置" },
      ],
    },
    {
      type: "paragraph",
      id: "sso-desc",
      content: [
        {
          type: "text",
          text: "本文档定义了企业级多租户模式下，AirPLM 与主流企业 IdP（包括 Okta、Azure AD、Keycloak）对接 SAML 2.0 及 OIDC 协议时的凭据格式、证书信任链及断言校验规则。",
        },
      ],
    },
    {
      type: "paragraph",
      id: "sso-unchanged-1",
      content: [
        {
          type: "text",
          text: "1.1 企业单点登录架构与签名验证原则（未变更）：所有进入系统的鉴权请求均以组织专属租户域（Tenant Slug）隔离，在完成证书双向握手前，系统不接受任何非声明重定向请求。",
        },
      ],
    },
    {
      type: "paragraph",
      id: "sso-mod-1",
      content: [
        {
          type: "text",
          text: "1. 支持基于 SHA-1 或 SHA-256 签名的 IdP 元数据 XML 文件导入。 2. 断言时钟容差（Clock Skew）默认配置为 180 秒，用于容忍网络延迟。",
        },
      ],
    },
    {
      type: "paragraph",
      id: "sso-del-1",
      content: [
        {
          type: "text",
          text: "已彻底删除明文 Basic Auth 兼容模式，所有客户端必须强制通过 IdP 颁发之短期 Token 交互。",
        },
      ],
    },
  ],
};

const SSO_REVIEW_BODY: KDocDocument = {
  schema: "kdoc",
  version: 1,
  type: "document",
  content: [
    {
      type: "heading",
      id: "sso-heading-1",
      attrs: { level: 2 },
      content: [
        { type: "text", text: "一、SAML 2.0 与 OIDC 统一单点登录接入配置" },
      ],
    },
    {
      type: "paragraph",
      id: "sso-desc",
      content: [
        {
          type: "text",
          text: "本文档定义了企业级多租户模式下，AirPLM 与主流企业 IdP（包括 Okta、Azure AD、Keycloak）对接 SAML 2.0 及 OIDC 协议时的凭据格式、证书信任链及断言校验规则。",
        },
      ],
    },
    {
      type: "paragraph",
      id: "sso-unchanged-1",
      content: [
        {
          type: "text",
          text: "1.1 企业单点登录架构与签名验证原则（未变更）：所有进入系统的鉴权请求均以组织专属租户域（Tenant Slug）隔离，在完成证书双向握手前，系统不接受任何非声明重定向请求。",
        },
      ],
    },
    {
      type: "paragraph",
      id: "sso-mod-1",
      content: [
        {
          type: "text",
          text: "1. 强制且仅支持 SHA-256 或 SHA-512 高强度签名算法，完全停止接受弱安全算法 SHA-1。 2. 断言时钟容差（Clock Skew）硬性下调为 60 秒以内，超出阈值立即拒绝认证以防重放攻击。",
        },
      ],
    },
    {
      type: "paragraph",
      id: "sso-add-1",
      content: [
        {
          type: "text",
          text: "为支持集团统一多渠道发布体系（包括云端控制台、嵌入式工作台与移动网关），所有 SP Initiated 握手均需在 ACS (Assertion Consumer Service) URL 附带安全随机 State 校验参数。",
        },
      ],
    },
    {
      type: "codeBlock",
      id: "sso-add-code",
      attrs: { language: "http" },
      content: [
        {
          type: "text",
          text: 'POST /v3/auth/sso/callback HTTP/1.1\nHost: idp-gateway.airplm.com\nContent-Type: application/json; charset=utf-8\n\n{\n  "provider": "OIDC_ENTERPRISE",\n  "org_slug": "zhihui-tech-enterprise",\n  "assertion_jwt": "eyJhbGciOiJSUzI1NiIsInR5cCI6IkpXVCJ9...",\n  "state_context": {\n    "target_space_id": "spc_core_ops",\n    "relay_state": "/docs/sso-verification"\n  }\n}',
        },
      ],
    },
    {
      type: "callout",
      id: "sso-add-table",
      attrs: { kind: "info" },
      content: [
        {
          type: "paragraph",
          id: "sso-add-table-p",
          content: [
            {
              type: "text",
              text: "跨租户断言属性映射表：sub -> userId 全局唯一主体哈希标识 (不可变)；email -> corporateEmail 企业域工作邮箱；groups -> assignedRoles 自动同步映射至 AirPLM 项目 RBAC 角色。",
            },
          ],
        },
      ],
    },
  ],
};

/** Explicit in-memory demo only. Production errors never fall back to this service. */
export class FixtureEditorService implements EditorService {
  readonly demo = true;
  snapshot: EditorSnapshot | null = null;
  revisions: Revision[] = [];
  readonly scenario: string;
  private documents = JSON.parse(
    JSON.stringify(FIXTURE_DOCUMENTS),
  ) as typeof FIXTURE_DOCUMENTS;
  private customDrafts = new Map<string, Tagged<WorkingCopy>>();
  private customEditorials = new Map<string, Tagged<Editorial>>();
  constructor(scenario = "") {
    this.scenario = scenario;
  }
  private buildCoreDocument(
    d: (typeof FIXTURE_DOCUMENTS)[number],
    locale: string,
    isReview: boolean,
  ): ReferenceDocument {
    return {
      slug: d.slug,
      documentId: d.id,
      projectId: d.projectId,
      spaceId: d.spaceId,
      spaceLifecycle: d.spaceLifecycle ?? "active",
      parentNodeId: d.parentNodeId,
      position: d.position,
      ancestorPath: d.ancestorPath.map((a) => ({
        nodeId: a.nodeId,
        kind: a.kind,
        title: a.title,
        slug: a.slug,
      })),
      ownerUserId: d.ownerUserId,
      variants: d.variants.map((v) => ({
        ...v,
        title:
          isReview && v.locale === locale
            ? "SSO 统一身份认证与 SAML 规范"
            : v.title,
        audience: v.audience as WorkingCopy["audience"],
      })),
      authorization: {
        principalId: "demo-user",
        organizationId: "demo-org",
        projectId: d.projectId,
        spaceId: d.spaceId,
        role:
          this.scenario === "viewer" || this.scenario === "review_viewer"
            ? "viewer"
            : "editor",
      },
    };
  }
  async load(id: string, locale: string): Promise<EditorSnapshot> {
    if (this.scenario === "loading" || this.scenario === "review-loading")
      await new Promise((resolve) => setTimeout(resolve, 10000));
    if (this.scenario === "error" || this.scenario === "review-error")
      throw new EditorError(503, null);
    if (
      this.scenario === "unauthorized" ||
      this.scenario === "review-unauthorized"
    )
      throw new EditorError(401, null);
    if (
      this.snapshot &&
      this.snapshot.document.documentId === id &&
      this.snapshot.draft.value.locale === locale
    ) {
      const approved = this.snapshot.editorial.value.approvedRevision;
      this.snapshot.approvedRevisionSnapshot =
        approved !== null
          ? ((await this.getRevision(id, locale, approved)) ?? null)
          : null;
      return structuredClone(this.snapshot);
    }
    const d = this.documents.find((doc) => doc.id === id);
    if (!d) throw new EditorError(404, null);
    const isReview = this.scenario.startsWith("review");
    const frozen =
      this.scenario === "archived" || d.editorialState === "archived";
    const actions =
      this.scenario === "viewer" || this.scenario === "review_viewer"
        ? ["read"]
        : isReview
          ? ["read", "edit", "submit_review", "approve"]
          : ["read", "edit", "submit_review"];
    const variant = d.variants.find((v) => v.locale === locale);
    if (!variant) {
      const space = FIXTURE_SPACES.find((s) => s.id === d.spaceId);
      throw new MissingLocaleVariantError({
        document: this.buildCoreDocument(d, locale, isReview),
        documentEtag: '"demo-doc-v1"',
        requestedLocale: locale,
        defaultLocale: space?.defaultLocale ?? d.variants[0]?.locale ?? "zh-CN",
        spaceName: d.spaceName,
        actions,
        frozen,
      });
    }

    if (isReview && this.revisions.length === 0) {
      this.revisions = [
        {
          documentId: id,
          locale,
          revision: 23,
          sourceWorkingCopyVersion: "demo-wc-rev23",
          title: "SSO 统一身份认证与 SAML 规范",
          audience: "Customer",
          body: structuredClone(SSO_BASE_BODY) as WorkingCopy["body"],
        },
        {
          documentId: id,
          locale,
          revision: 24,
          sourceWorkingCopyVersion: "demo-wc-rev24",
          title: "SSO 统一身份认证与 SAML 规范",
          audience: "Customer",
          body: structuredClone(SSO_REVIEW_BODY) as WorkingCopy["body"],
        },
      ];
    }

    const customKey = `${id}|${locale}`;
    const storedDraft = this.customDrafts.get(customKey);
    const storedEditorial = this.customEditorials.get(customKey);

    const draft: WorkingCopy = storedDraft
      ? structuredClone(storedDraft.value)
      : {
          documentId: id,
          locale,
          title: isReview ? "SSO 统一身份认证与 SAML 规范" : variant.title,
          audience: (variant.audience as WorkingCopy["audience"]) ?? "Customer",
          workingCopyVersion: isReview ? "demo-wc-rev24" : "demo-v1",
          approvedRevision: isReview ? 23 : variant.approvedRevision,
          body: (this.scenario === "empty"
            ? { ...body, content: [] }
            : isReview
              ? structuredClone(SSO_REVIEW_BODY)
              : structuredClone(body)) as WorkingCopy["body"],
        };
    const blockAnnotations =
      this.scenario === "review_block_annotations" ||
      this.scenario === "review_block";
    const warnAnnotations =
      this.scenario === "review_warn_annotations" ||
      this.scenario === "review_warn";
    const unresolvedAnnotationCount =
      blockAnnotations || warnAnnotations ? 1 : 0;
    const unresolvedAnnotationPolicy = blockAnnotations
      ? "block"
      : warnAnnotations
        ? "warn"
        : "warn";
    const reviewAssignedId = variant.assignedReviewerUserId ?? "user-reviewer";
    const reviewAssignedName = variant.assignedReviewerDisplayName ?? "陈静";
    const editorial: Editorial = storedEditorial
      ? structuredClone(storedEditorial.value)
      : {
          documentId: id,
          locale,
          editorialState: frozen
            ? "archived"
            : isReview
              ? "in_review"
              : variant.editorialState,
          reviewRevision: isReview ? 24 : variant.reviewRevision,
          approvedRevision: isReview ? 23 : variant.approvedRevision,
          decisions: isReview
            ? [
                {
                  sequence: 1,
                  action: "approve",
                  revision: 23,
                  actorId: "admin-user",
                  reason: "初始版本审核通过，可供后续发布选取",
                  createdAt: "2026-10-17T09:00:00.000Z",
                },
                {
                  sequence: 2,
                  action: "submit",
                  revision: 24,
                  actorId: "wangmin",
                  reviewerUserId: reviewAssignedId,
                  reason: "升级 SAML 2.0 算法至 SHA-256 并引入回调验证契约",
                  createdAt: "2026-10-17T10:15:00.000Z",
                },
              ]
            : [],
          ...(isReview || variant.editorialState === "in_review"
            ? {
                assignedReviewerUserId: reviewAssignedId,
                assignedReviewerDisplayName: reviewAssignedName,
                assignedAt: variant.assignedAt ?? "2026-10-17T10:15:00.000Z",
              }
            : {
                assignedReviewerUserId: null,
                assignedReviewerDisplayName: null,
                assignedAt: null,
              }),
          unresolvedAnnotationCount,
          unresolvedAnnotationPolicy,
        };
    this.snapshot = {
      document: this.buildCoreDocument(d, locale, isReview),
      documentEtag: '"demo-doc-v1"',
      draft: {
        value: draft,
        etag: storedDraft?.etag ?? '"demo-v1"',
      },
      editorial: {
        value: editorial,
        etag: storedEditorial?.etag ?? '"demo-e1"',
      },
      approvedRevisionSnapshot:
        editorial.approvedRevision !== null
          ? ((await this.getRevision(id, locale, editorial.approvedRevision)) ??
            null)
          : null,
      governance: {
        value: fixtureGovernance(
          id,
          d.ownerUserId,
          id === "doc-1" ? fixtureDate(-3) : fixtureDate(30),
          id === "doc-1" ? fixtureDate(30) : null,
        ),
        etag: '"demo-gov-v1"',
      },
      actions,
      frozen,
      spaceName: d.spaceName,
      projectDefaultLocale: "zh-CN",
    };
    return structuredClone(this.snapshot!);
  }
  async createVariant(
    documentId: string,
    input: CreateDocumentVariantInput,
    _key: string,
  ): Promise<Tagged<ReferenceDocument>> {
    const d = this.documents.find((doc) => doc.id === documentId);
    if (!d) throw new EditorError(404, null);
    if (this.scenario === "archived" || d.editorialState === "archived") {
      throw new EditorError(409, { code: "ARCHIVED" });
    }
    if (
      d.variants.some(
        (v) => v.locale.toLowerCase() === input.locale.toLowerCase(),
      )
    ) {
      throw new EditorError(409, { code: "VARIANT_ALREADY_EXISTS" });
    }

    const sourceVariant = input.copyFromLocale
      ? d.variants.find((v) => v.locale === input.copyFromLocale)
      : undefined;
    if (input.copyFromLocale && !sourceVariant) {
      throw new EditorError(422, null);
    }
    if (
      input.copyFromLocale &&
      input.copyBasis === "approved_revision" &&
      sourceVariant?.approvedRevision == null
    ) {
      throw new EditorError(422, {
        code: "VALIDATION_FAILED",
        errors: [{ pointer: "/copyBasis" }],
      });
    }

    const sourceDraft = input.copyFromLocale
      ? this.customDrafts.get(`${documentId}|${input.copyFromLocale}`)?.value
      : undefined;

    const title =
      input.title?.trim() ||
      sourceDraft?.title ||
      sourceVariant?.title ||
      `${d.title} (${input.locale})`;
    const audience =
      input.audience ??
      sourceDraft?.audience ??
      (sourceVariant?.audience as WorkingCopy["audience"]) ??
      "Customer";
    const nextBody: WorkingCopy["body"] = input.copyFromLocale
      ? structuredClone(sourceDraft?.body ?? (body as WorkingCopy["body"]))
      : (input.body ?? {
          schema: "kdoc",
          version: 1,
          type: "document",
          content: [
            {
              type: "paragraph",
              id: `b_${Date.now().toString(36)}`,
              content: [{ type: "text", text: "" }],
            },
          ],
        });

    d.variants = [
      ...d.variants,
      {
        locale: input.locale,
        title,
        editorialState: "draft",
        approvedRevision: null,
        reviewRevision: null,
        audience,
      },
    ];
    d.locales = d.variants.map((v) => v.locale);

    const wcVer = `demo-${randomId()}`;
    this.customDrafts.set(`${documentId}|${input.locale}`, {
      value: {
        documentId,
        locale: input.locale,
        title,
        audience,
        workingCopyVersion: wcVer,
        approvedRevision: null,
        body: nextBody,
      },
      etag: `"${wcVer}"`,
    });
    this.customEditorials.set(`${documentId}|${input.locale}`, {
      value: {
        documentId,
        locale: input.locale,
        editorialState: "draft",
        reviewRevision: null,
        approvedRevision: null,
        decisions: [],
      },
      etag: `"demo-e-${randomId()}"`,
    });

    const coreDoc = this.buildCoreDocument(d, input.locale, false);
    const nextEtag = `"demo-doc-${randomId()}"`;
    if (this.snapshot && this.snapshot.document.documentId === documentId) {
      this.snapshot.document = structuredClone(coreDoc);
      this.snapshot.documentEtag = nextEtag;
    }
    return { value: coreDoc, etag: nextEtag };
  }
  async duplicateDocument(
    documentId: string,
    input: DuplicateDocumentInput,
    _key: string,
  ): Promise<Tagged<ReferenceDocument>> {
    const source = this.documents.find((doc) => doc.id === documentId);
    if (!source) throw new EditorError(404, null);
    const targetSpaceId = input.targetSpaceId ?? source.spaceId;
    const targetSpace = FIXTURE_SPACES.find((s) => s.id === targetSpaceId);
    if (!targetSpace || targetSpace.lifecycle === "archived") {
      throw new EditorError(409, { code: "ARCHIVED" });
    }
    const variantsToCopy =
      input.localeMode === "single"
        ? source.variants.filter(
            (v) => v.locale === (input.sourceLocale ?? source.locales[0]),
          )
        : source.variants;
    const newId = `d_${Date.now().toString(36)}`;
    const titleOverride = input.title?.trim();
    const copiedVariants = (
      variantsToCopy.length > 0 ? variantsToCopy : [source.variants[0]]
    ).map((v, idx) => ({
      ...v,
      title:
        titleOverride && (idx === 0 || input.localeMode === "single")
          ? titleOverride
          : `${v.title}（副本）`,
      editorialState: "draft" as const,
      approvedRevision: null,
      reviewRevision: null,
    }));
    const duplicated = {
      ...structuredClone(source),
      id: newId,
      slug: source.slug ? `${source.slug}-copy` : undefined,
      spaceId: targetSpaceId,
      spaceName: targetSpace.name,
      parentNodeId:
        input.parentNodeId !== undefined
          ? input.parentNodeId
          : targetSpaceId === source.spaceId
            ? source.parentNodeId
            : null,
      position: input.position ?? source.position + 1,
      title: copiedVariants[0]?.title ?? `${source.title}（副本）`,
      editorialState: "draft" as const,
      revisionText: "初稿草稿",
      approvedRevision: null,
      reviewRevision: null,
      variants: copiedVariants,
      locales: copiedVariants.map((v) => v.locale),
      ownerUserId: input.copyGovernanceOwner ? source.ownerUserId : null,
      ownerName: input.copyGovernanceOwner ? source.ownerName : "未分配",
    };
    this.documents.push(duplicated);
    for (const v of copiedVariants) {
      const wcVer = `demo-${randomId()}`;
      this.customDrafts.set(`${newId}|${v.locale}`, {
        value: {
          documentId: newId,
          locale: v.locale,
          title: v.title,
          audience: (v.audience as WorkingCopy["audience"]) ?? "Customer",
          workingCopyVersion: wcVer,
          approvedRevision: null,
          body: structuredClone(body) as WorkingCopy["body"],
        },
        etag: `"${wcVer}"`,
      });
    }
    return {
      value: this.buildCoreDocument(
        duplicated,
        copiedVariants[0]?.locale ?? "zh-CN",
        false,
      ),
      etag: `"demo-doc-${randomId()}"`,
    };
  }
  async getDocument(id: string): Promise<Tagged<EditorSnapshot["document"]>> {
    if (!this.snapshot || this.snapshot.document.documentId !== id)
      throw new EditorError(404, null);
    return {
      value: structuredClone(this.snapshot.document),
      etag: this.snapshot.documentEtag,
    };
  }
  async getGovernance(id: string): Promise<Tagged<DocumentGovernance>> {
    if (!this.snapshot || this.snapshot.document.documentId !== id)
      throw new EditorError(404, null);
    return {
      value: structuredClone(this.snapshot.governance.value),
      etag: this.snapshot.governance.etag,
    };
  }
  async getHealth(id: string): Promise<DocumentHealth> {
    if (!this.snapshot || this.snapshot.document.documentId !== id)
      throw new EditorError(404, null);
    if (this.scenario === "health-loading")
      return new Promise<DocumentHealth>(() => {});
    if (this.scenario === "health-error") throw new EditorError(503, null);
    return fixtureHealth(
      id,
      this.snapshot.draft.value.locale,
      this.snapshot.draft.value.approvedRevision,
      this.scenario,
    );
  }
  async updateGovernance(
    id: string,
    input: ReplaceDocumentGovernance,
    etag: string,
  ): Promise<Tagged<DocumentGovernance>> {
    if (!this.snapshot || this.snapshot.document.documentId !== id)
      throw new EditorError(404, null);
    if (this.snapshot.frozen) throw new EditorError(409, null);
    if (this.scenario === "conflict" || etag !== this.snapshot.governance.etag)
      throw new EditorError(412, null);
    for (const value of [input.reviewDate, input.expirationDate]) {
      if (value !== null && !isFixtureBusinessDate(value))
        throw new EditorError(422, null);
    }
    const allowedOwners = new Set([
      "user-admin",
      "user-editor-1",
      "user-reviewer",
      "user-viewer",
      "user-lf",
      "user-wm",
      "user-cc",
      "user-rd",
      "user-lw",
    ]);
    if (input.ownerUserId !== null && !allowedOwners.has(input.ownerUserId))
      throw new EditorError(422, null);
    const current = this.snapshot.governance.value;
    if (
      current.ownerUserId === input.ownerUserId &&
      current.reviewDate === input.reviewDate &&
      current.expirationDate === input.expirationDate
    ) {
      return {
        value: structuredClone(current),
        etag: this.snapshot.governance.etag,
      };
    }
    const next = fixtureGovernance(
      id,
      input.ownerUserId,
      input.reviewDate,
      input.expirationDate,
    );
    const nextEtag = `"demo-gov-${randomId()}"`;
    this.snapshot.governance = { value: next, etag: nextEtag };
    this.snapshot.document = {
      ...this.snapshot.document,
      ownerUserId: input.ownerUserId,
    };
    return { value: structuredClone(next), etag: nextEtag };
  }
  async save(
    _id: string,
    _locale: string,
    input: SaveDraft,
    etag: string,
  ): Promise<SaveDraftResult> {
    if (!this.snapshot || this.snapshot.frozen)
      throw new EditorError(409, null);
    if (this.scenario === "conflict" || etag !== this.snapshot.draft.etag)
      throw new EditorError(412, null);
    const version = `demo-${randomId()}`;
    const newDocEtag = `"demo-doc-${randomId()}"`;
    const newGovEtag = `"demo-gov-${randomId()}"`;
    this.snapshot.draft = {
      value: {
        ...this.snapshot.draft.value,
        title: input.title,
        audience: input.audience,
        body: structuredClone(input.body),
        workingCopyVersion: version,
      },
      etag: `"${version}"`,
    };
    this.snapshot.documentEtag = newDocEtag;
    this.snapshot.governance = {
      ...this.snapshot.governance,
      etag: newGovEtag,
    };
    this.snapshot.document = {
      ...this.snapshot.document,
      variants: this.snapshot.document.variants.map((v) =>
        v.locale === _locale
          ? {
              ...v,
              title: input.title,
              audience: input.audience,
            }
          : v,
      ),
    };
    return {
      ...structuredClone(this.snapshot.draft),
      documentEtag: newDocEtag,
      governanceEtag: newGovEtag,
    };
  }
  async freeze(
    _id: string,
    _locale: string,
    input: {
      expectedWorkingCopyVersion: string;
      expectedApprovedRevision: number | null;
    },
    _key: string,
  ) {
    if (
      !this.snapshot ||
      this.snapshot.frozen ||
      input.expectedWorkingCopyVersion !==
        this.snapshot.draft.value.workingCopyVersion
    )
      throw new EditorError(409, null);
    const {
      workingCopyVersion,
      approvedRevision: _approved,
      ...content
    } = this.snapshot.draft.value;
    const revision = {
      ...structuredClone(content),
      sourceWorkingCopyVersion: workingCopyVersion,
      revision:
        (this.snapshot.editorial.value.approvedRevision ?? 0) +
        this.revisions.length +
        1,
    };
    this.revisions.push(revision);
    return structuredClone(revision);
  }
  async decide(
    _id: string,
    _locale: string,
    input: {
      action: string;
      revision: number | null;
      expectedApprovedRevision?: number | null;
      reason?: string;
      reviewerUserId?: string | null;
    },
    etag: string,
    _key: string,
  ): Promise<Tagged<Editorial>> {
    if (
      !this.snapshot ||
      etag !== this.snapshot.editorial.etag ||
      this.snapshot.frozen ||
      this.scenario === "conflict" ||
      this.scenario === "review_stale"
    )
      throw new EditorError(412, null);

    const ed = this.snapshot.editorial.value;
    let nextState = ed.editorialState;
    let nextReview = ed.reviewRevision;
    let nextApproved = ed.approvedRevision;
    let nextAssignedId: string | null | undefined = ed.assignedReviewerUserId;
    let nextAssignedName: string | null | undefined =
      ed.assignedReviewerDisplayName;
    let nextAssignedAt: string | null | undefined = ed.assignedAt;
    let decisionReviewerId: string | null | undefined;

    if (input.action === "approve") {
      if (
        ed.editorialState !== "in_review" ||
        input.revision !== ed.reviewRevision
      ) {
        throw new EditorError(409, null);
      }
      if (
        ed.unresolvedAnnotationPolicy === "block" &&
        (ed.unresolvedAnnotationCount ?? 0) > 0
      ) {
        throw new EditorError(409, {
          code: "UNRESOLVED_ANNOTATIONS_BLOCK_APPROVAL",
          unresolvedCount: ed.unresolvedAnnotationCount ?? 1,
        });
      }
      nextState = "approved";
      nextApproved = input.revision;
      nextReview = null;
      nextAssignedId = null;
      nextAssignedName = null;
      nextAssignedAt = null;
    } else if (input.action === "return") {
      if (
        ed.editorialState !== "in_review" ||
        input.revision !== ed.reviewRevision
      ) {
        throw new EditorError(409, null);
      }
      if (!input.reason || !input.reason.trim()) {
        throw new EditorError(422, null);
      }
      nextState = "draft";
      nextReview = null;
      nextAssignedId = null;
      nextAssignedName = null;
      nextAssignedAt = null;
    } else if (input.action === "submit") {
      const requested = input.reviewerUserId?.trim() || null;
      if (requested) {
        const candidate = this.fixtureReviewerCandidates().find(
          (item) => item.userId === requested,
        );
        if (!candidate) {
          throw new EditorError(422, {
            code: "VALIDATION_FAILED",
            errors: [{ pointer: "/reviewerUserId" }],
          });
        }
        nextAssignedId = candidate.userId;
        nextAssignedName = candidate.displayName;
        nextAssignedAt = new Date().toISOString();
        decisionReviewerId = candidate.userId;
      } else {
        nextAssignedId = null;
        nextAssignedName = null;
        nextAssignedAt = null;
      }
      nextState = "in_review";
      nextReview = input.revision;
    } else if (input.action === "archive") {
      nextState = "archived";
      nextReview = null;
      nextAssignedId = null;
      nextAssignedName = null;
      nextAssignedAt = null;
      this.snapshot.frozen = true;
    }

    const decision: Editorial["decisions"][number] = {
      sequence: ed.decisions.length + 1,
      action: input.action as any,
      revision: input.revision,
      actorId: "demo-user",
      reason: input.reason ?? null,
      createdAt: new Date().toISOString(),
      ...(decisionReviewerId ? { reviewerUserId: decisionReviewerId } : {}),
    };

    this.snapshot.editorial = {
      value: {
        ...ed,
        editorialState: nextState,
        reviewRevision: nextReview,
        approvedRevision: nextApproved,
        ...(nextAssignedId !== undefined
          ? { assignedReviewerUserId: nextAssignedId }
          : {}),
        ...(nextAssignedName !== undefined
          ? { assignedReviewerDisplayName: nextAssignedName }
          : {}),
        ...(nextAssignedAt !== undefined ? { assignedAt: nextAssignedAt } : {}),
        decisions: [...ed.decisions, decision],
      },
      etag: `"demo-e-${randomId()}"`,
    };
    if (this.snapshot.document.documentId === _id) {
      this.customEditorials.set(`${_id}|${_locale}`, {
        value: structuredClone(this.snapshot.editorial.value),
        etag: this.snapshot.editorial.etag,
      });
    }
    if (nextApproved !== null) {
      this.snapshot.approvedRevisionSnapshot =
        (await this.getRevision(_id, _locale, nextApproved)) ??
        this.snapshot.approvedRevisionSnapshot ??
        null;
    }
    return structuredClone(this.snapshot.editorial);
  }
  private fixtureReviewerCandidates(): EditorialReviewerCandidate[] {
    return [
      {
        userId: "user-reviewer",
        displayName: "陈静",
        username: "chenjing",
      },
      {
        userId: "user-admin",
        displayName: "李文华",
        username: "liwenhua",
      },
      {
        userId: "demo-user",
        displayName: "李文华",
        username: "wenhua",
      },
    ];
  }
  async listEditorialReviewerCandidates(
    _documentId: string,
    query: { q?: string; limit?: number; cursor?: string } = {},
    signal?: AbortSignal,
  ): Promise<EditorialReviewerCandidateList> {
    signal?.throwIfAborted();
    const q = (query.q ?? "").trim().toLowerCase();
    const limit = Math.min(Math.max(query.limit ?? 50, 1), 100);
    const filtered = this.fixtureReviewerCandidates().filter(
      (item) =>
        !q ||
        item.displayName.toLowerCase().includes(q) ||
        item.userId.toLowerCase().includes(q) ||
        (item.username ?? "").toLowerCase().includes(q),
    );
    return {
      items: filtered.slice(0, limit),
      nextCursor: filtered.length > limit ? `fixture:${limit}` : null,
    };
  }
  async assignEditorialReviewer(
    documentId: string,
    locale: string,
    input: { reviewerUserId: string | null },
    etag: string,
    _idempotencyKey: string,
  ): Promise<Tagged<Editorial>> {
    if (!this.snapshot || this.snapshot.document.documentId !== documentId) {
      throw new EditorError(404, null);
    }
    if (
      this.snapshot.frozen ||
      this.scenario === "archived" ||
      this.snapshot.editorial.value.editorialState === "archived"
    ) {
      throw new EditorError(409, { code: "ARCHIVED" });
    }
    if (etag !== this.snapshot.editorial.etag) {
      throw new EditorError(412, null);
    }
    const ed = this.snapshot.editorial.value;
    if (ed.editorialState !== "in_review") {
      throw new EditorError(409, { code: "EDITORIAL_CONFLICT" });
    }
    const nextId = input.reviewerUserId?.trim() || null;
    let nextName: string | null = null;
    if (nextId) {
      const candidate = this.fixtureReviewerCandidates().find(
        (item) => item.userId === nextId,
      );
      if (!candidate) {
        throw new EditorError(422, {
          code: "VALIDATION_FAILED",
          errors: [{ pointer: "/reviewerUserId" }],
        });
      }
      nextName = candidate.displayName;
    }
    const currentId = ed.assignedReviewerUserId ?? null;
    if (currentId === nextId) {
      return structuredClone(this.snapshot.editorial);
    }
    const now = new Date().toISOString();
    const decision: Editorial["decisions"][number] = {
      sequence: ed.decisions.length + 1,
      action: "assign_reviewer",
      revision: ed.reviewRevision,
      actorId: "demo-user",
      reviewerUserId: nextId,
      reason: null,
      createdAt: now,
    };
    this.snapshot.editorial = {
      value: {
        ...ed,
        assignedReviewerUserId: nextId,
        assignedReviewerDisplayName: nextName,
        assignedAt: nextId ? now : null,
        decisions: [...ed.decisions, decision],
      },
      etag: `"demo-e-${randomId()}"`,
    };
    this.customEditorials.set(`${documentId}|${locale}`, {
      value: structuredClone(this.snapshot.editorial.value),
      etag: this.snapshot.editorial.etag,
    });
    return structuredClone(this.snapshot.editorial);
  }
  async history(_id?: string, _locale?: string) {
    // P2-T044 review-state fixture: the editor gate loads first, so the
    // review workspace's own loading/error/401 states are driven from the
    // revision-history read instead of the initial document load.
    if (this.scenario === "review-history-loading")
      await new Promise((resolve) => setTimeout(resolve, 5000));
    if (this.scenario === "review-history-error")
      throw new EditorError(503, null);
    if (this.scenario === "review-history-unauthorized")
      throw new EditorError(401, null);
    return structuredClone(this.revisions);
  }
  async getWorkingCopy(id: string, locale: string): Promise<WorkingCopy> {
    if (
      this.snapshot &&
      this.snapshot.document.documentId === id &&
      this.snapshot.draft.value.locale === locale
    ) {
      return structuredClone(this.snapshot.draft.value);
    }
    const d = FIXTURE_DOCUMENTS.find((doc) => doc.id === id);
    const variant = d?.variants.find((v) => v.locale === locale);
    if (!d || !variant) throw new EditorError(404, null);
    const isReview = this.scenario.startsWith("review");
    return {
      documentId: id,
      locale,
      title: isReview ? "SSO 统一身份认证与 SAML 规范" : variant.title,
      audience: (variant.audience as WorkingCopy["audience"]) ?? "Customer",
      workingCopyVersion: isReview ? "demo-wc-rev24" : "demo-v1",
      approvedRevision: isReview ? 23 : variant.approvedRevision,
      body: (this.scenario === "empty"
        ? { ...body, content: [] }
        : isReview
          ? structuredClone(SSO_REVIEW_BODY)
          : structuredClone(body)) as WorkingCopy["body"],
    };
  }
  async getRevision(
    id: string,
    locale: string,
    revision: number,
  ): Promise<Revision | null> {
    const found = this.revisions.find(
      (r) =>
        r.revision === revision &&
        (r.documentId === id || !r.documentId) &&
        (r.locale === locale || !r.locale),
    );
    return found ? structuredClone(found) : null;
  }
  async getEditorial(_id: string, _locale: string): Promise<Tagged<Editorial>> {
    if (!this.snapshot) throw new EditorError(404, null);
    return structuredClone(this.snapshot.editorial);
  }
}
