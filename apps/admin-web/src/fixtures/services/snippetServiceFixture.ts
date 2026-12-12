// P8-T021: ?demo=fixture implementation. Never statically imported by the
// production graph; loaded on demand by src/fixtures/demoServices.ts.
import type { KDocDocument } from "@docfabric/kdoc-tiptap";
import type { Tagged } from "../../services/editorService.ts";
import type {
  SnippetService,
  CoreSnippet,
  CoreSnippetDraft,
  CoreSnippetRevision,
  CoreSnippetReference,
  SnippetQueryOptions,
  CoreCreateSnippet,
  CoreSaveSnippetDraft,
  CoreCreateSnippetRevision,
  CoreApproveSnippetRevision,
  SnippetDisplayState,
} from "../../services/snippetService.ts";
import { snippetContentKinds } from "../../services/snippetService.ts";

export class FixtureSnippetService implements SnippetService {
  readonly demo = true;
  readonly capabilities = {
    totalCount: true,
    queryFilters: true,
    includeCounts: true,
  };
  private entries = new Map<string, FixtureSnippetEntry>();
  private versionCounter = 0;

  constructor() {
    this.initDefaultFixtures();
  }

  private static authorized(projectId: string): CoreSnippet["authorization"] {
    return {
      principalId: "user-admin",
      organizationId: "org-demo",
      projectId,
      spaceId: null,
      role: "administrator",
    };
  }

  private initDefaultFixtures() {
    const paragraph = (id: string, text: string) => ({
      type: "paragraph" as const,
      id,
      content: [{ type: "text" as const, text }],
    });
    const callout = (id: string, text: string) => ({
      type: "callout" as const,
      id,
      attrs: { kind: "warning" as const },
      content: [paragraph(`${id}-body`, text)],
    });
    const code = (id: string, language: string, text: string) => ({
      type: "codeBlock" as const,
      id,
      attrs: { language },
      // KDoc 代码块内容节点的合同类型是 text（codeText 只是 schema 的 $defs 名）。
      content: [{ type: "text" as const, text }],
    });
    const cell = (id: string, text: string) => ({
      type: "tableCell" as const,
      id,
      content: [paragraph(`${id}-p`, text)],
    });
    const slaTable = () => ({
      type: "table" as const,
      id: "snp-sla-table-block",
      content: [
        {
          type: "tableRow" as const,
          id: "snp-sla-row-head",
          content: [
            {
              type: "tableHeader" as const,
              id: "snp-sla-h1",
              content: [paragraph("snp-sla-h1-p", "级别")],
            },
            {
              type: "tableHeader" as const,
              id: "snp-sla-h2",
              content: [paragraph("snp-sla-h2-p", "响应时限")],
            },
          ],
        },
        {
          type: "tableRow" as const,
          id: "snp-sla-row-p0",
          content: [
            cell("snp-sla-c-p0", "P0 严重故障"),
            cell("snp-sla-c-p0-t", "15 分钟"),
          ],
        },
        {
          type: "tableRow" as const,
          id: "snp-sla-row-p1",
          content: [
            cell("snp-sla-c-p1", "P1 高优故障"),
            cell("snp-sla-c-p1-t", "1 小时"),
          ],
        },
      ],
    });

    const disclaimerV4: KDocDocument = {
      schema: "kdoc",
      version: 1,
      type: "document",
      content: [
        callout(
          "snp-sec-callout",
          "在执行批量用户权限变更或物料清单 (BOM) 导出前，请确保当前操作人员已取得对应业务账户的双重授权 (2FA)。任何未经授权的数据调取均将被审计日志永久固化并触发风控预警。",
        ),
        paragraph(
          "snp-sec-note",
          "本条款适用于全部生产环境操作流程；各站点按精确已批准修订解析引用。",
        ),
      ],
    };
    const disclaimerRevisions: Record<number, string> = {
      1: "合规基线：敏感操作须二次授权确认。",
      2: "合规基线：批量用户权限变更前须取得双重授权 (2FA)。",
      3: "合规基线：批量用户权限变更或数据导出前须取得双重授权 (2FA)，违规调取记入审计日志。",
      4: "在执行批量用户权限变更或物料清单 (BOM) 导出前，请确保当前操作人员已取得对应业务账户的双重授权 (2FA)。任何未经授权的数据调取均将被审计日志永久固化并触发风控预警。",
    };

    this.seed({
      snippet: {
        snippetId: "snp-security-disclaimer",
        projectId: "project-airplm",
        name: "企业安全与合规提示",
        lifecycle: "active",
        authorization: FixtureSnippetService.authorized("project-airplm"),
      },
      draft: {
        snippetId: "snp-security-disclaimer",
        locale: "zh-CN",
        workingCopyVersion: "snp-draft-sec-7",
        approvedRevision: 4,
        body: asBody(disclaimerV4),
      },
      revisions: [1, 2, 3, 4].map((n) => ({
        snippetId: "snp-security-disclaimer",
        locale: "zh-CN",
        revision: n,
        body:
          n === 4
            ? asBody(structuredClone(disclaimerV4))
            : asBody({
                schema: "kdoc",
                version: 1,
                type: "document" as const,
                content: [paragraph(`snp-sec-r${n}`, disclaimerRevisions[n])],
              }),
        approvedAt: `2026-10-1${n}T09:30:00Z`,
        approvedBy: "user-reviewer-1",
        createdAt: `2026-10-0${n}T09:00:00Z`,
      })),
      references: [
        {
          snippetId: "snp-security-disclaimer",
          snippetRevision: 3,
          documentId: "doc-1",
          locale: "zh-CN",
          source: "working_copy",
          revision: null,
          blockId: "editor-snippet-disclaimer",
          pointer: "/content/8",
        },
        {
          snippetId: "snp-security-disclaimer",
          snippetRevision: 4,
          documentId: "doc-6",
          locale: "zh-CN",
          source: "working_copy",
          revision: null,
          blockId: "blk-bom-disclaimer",
          pointer: "/content/2",
        },
        {
          snippetId: "snp-security-disclaimer",
          snippetRevision: 4,
          documentId: "doc-2",
          locale: "zh-CN",
          source: "revision",
          revision: 6,
          blockId: "blk-sso-disclaimer",
          pointer: "/content/4",
        },
        {
          snippetId: "snp-security-disclaimer",
          snippetRevision: 4,
          documentId: "doc-8",
          locale: "zh-CN",
          source: "revision",
          revision: 2,
          blockId: "blk-arch-disclaimer",
          pointer: "/content/1",
        },
      ],
    });

    const sdkDraft = {
      schema: "kdoc",
      version: 1,
      type: "document",
      content: [
        paragraph("snp-sdk-title", "多语言客户端统一 CLI 安装引导："),
        code(
          "snp-sdk-code",
          "bash",
          "npm install -g @airplm/cli\nairplm login --org zhitech",
        ),
        paragraph(
          "snp-sdk-draft-note",
          "草稿补充：v3 CLI 增加 --profile 参数（待审）。",
        ),
      ],
    };
    this.seed({
      snippet: {
        snippetId: "snp-sdk-install",
        projectId: "project-airplm",
        name: "SDK 快速安装命令 (CLI Installation Command)",
        lifecycle: "active",
        authorization: FixtureSnippetService.authorized("project-airplm"),
      },
      draft: {
        snippetId: "snp-sdk-install",
        locale: "zh-CN",
        workingCopyVersion: "snp-draft-sdk-3",
        approvedRevision: 2,
        body: asBody(sdkDraft),
      },
      revisions: [1, 2].map((n) => ({
        snippetId: "snp-sdk-install",
        locale: "zh-CN",
        revision: n,
        body: asBody({
          schema: "kdoc",
          version: 1,
          type: "document" as const,
          content: [
            paragraph("snp-sdk-r-title", "多语言客户端统一 CLI 安装引导："),
            code(
              "snp-sdk-r-code",
              "bash",
              n === 1
                ? "npm install -g @airplm/cli"
                : "npm install -g @airplm/cli\nairplm login --org zhitech",
            ),
          ],
        }),
        approvedAt: `2026-10-1${n + 1}T14:00:00Z`,
        approvedBy: "user-reviewer-1",
        createdAt: `2026-10-1${n}T11:00:00Z`,
      })),
      references: [
        {
          snippetId: "snp-sdk-install",
          snippetRevision: 2,
          documentId: "doc-4",
          locale: "zh-CN",
          source: "working_copy",
          revision: null,
          blockId: "blk-dev-install",
          pointer: "/content/1",
        },
        {
          snippetId: "snp-sdk-install",
          snippetRevision: 2,
          documentId: "doc-3",
          locale: "zh-CN",
          source: "working_copy",
          revision: null,
          blockId: "blk-gw-install",
          pointer: "/content/3",
        },
        {
          snippetId: "snp-sdk-install",
          snippetRevision: 2,
          documentId: "doc-3",
          locale: "zh-CN",
          source: "revision",
          revision: 3,
          blockId: "blk-gw-install-frozen",
          pointer: "/content/2",
        },
      ],
    });

    this.seed({
      snippet: {
        snippetId: "snp-sla-table",
        projectId: "project-airplm",
        name: "SLA 服务保障与响应时间表",
        lifecycle: "active",
        authorization: FixtureSnippetService.authorized("project-airplm"),
      },
      draft: {
        snippetId: "snp-sla-table",
        locale: "zh-CN",
        workingCopyVersion: "snp-draft-sla-2",
        approvedRevision: 3,
        body: asBody({
          schema: "kdoc",
          version: 1,
          type: "document",
          content: [
            slaTable(),
            paragraph(
              "snp-sla-note",
              "企业级最高可用保障级别说明；P0 故障 15 分钟响应，P1 故障 1 小时响应。（草稿补充说明，待审）",
            ),
          ],
        }),
      },
      revisions: [1, 2, 3].map((n) => ({
        snippetId: "snp-sla-table",
        locale: "zh-CN",
        revision: n,
        body: asBody({
          schema: "kdoc",
          version: 1,
          type: "document" as const,
          content: [slaTable(), paragraph(`snp-sla-r${n}`, `SLA 基线 v${n}。`)],
        }),
        approvedAt: `2026-10-0${n + 4}T10:00:00Z`,
        approvedBy: "user-reviewer-2",
        createdAt: `2026-10-0${n + 4}T09:00:00Z`,
      })),
      references: [
        {
          snippetId: "snp-sla-table",
          snippetRevision: 3,
          documentId: "doc-5",
          locale: "zh-CN",
          source: "working_copy",
          revision: null,
          blockId: "blk-req-sla",
          pointer: "/content/2",
        },
        {
          snippetId: "snp-sla-table",
          snippetRevision: 3,
          documentId: "doc-8",
          locale: "zh-CN",
          source: "revision",
          revision: 1,
          blockId: "blk-arch-sla",
          pointer: "/content/0",
        },
      ],
    });

    this.seed({
      snippet: {
        snippetId: "snp-oauth2-token",
        projectId: "project-airplm",
        name: "OAuth2 Token 刷新生命周期说明",
        lifecycle: "active",
        authorization: FixtureSnippetService.authorized("project-airplm"),
      },
      draft: {
        snippetId: "snp-oauth2-token",
        locale: "zh-CN",
        workingCopyVersion: "snp-draft-oa-1",
        approvedRevision: 1,
        body: asBody({
          schema: "kdoc",
          version: 1,
          type: "document",
          content: [
            paragraph(
              "snp-oa-body",
              "API 接入授权常见错操作：Access Token 有效期 2 小时，Refresh Token 单次有效；过期后须重新完成授权码交换。",
            ),
          ],
        }),
      },
      revisions: [
        {
          snippetId: "snp-oauth2-token",
          locale: "zh-CN",
          revision: 1,
          body: asBody({
            schema: "kdoc",
            version: 1,
            type: "document",
            content: [
              paragraph(
                "snp-oa-body",
                "API 接入授权常见错操作：Access Token 有效期 2 小时，Refresh Token 单次有效；过期后须重新完成授权码交换。",
              ),
            ],
          }),
          approvedAt: "2026-10-09T16:20:00Z",
          approvedBy: "user-reviewer-1",
          createdAt: "2026-10-09T15:00:00Z",
        },
      ],
      references: [
        {
          snippetId: "snp-oauth2-token",
          snippetRevision: 1,
          documentId: "doc-3",
          locale: "zh-CN",
          source: "working_copy",
          revision: null,
          blockId: "blk-gw-oauth",
          pointer: "/content/5",
        },
        {
          snippetId: "snp-oauth2-token",
          snippetRevision: 1,
          documentId: "doc-2",
          locale: "zh-CN",
          source: "working_copy",
          revision: null,
          blockId: "blk-sso-oauth",
          pointer: "/content/7",
        },
        {
          snippetId: "snp-oauth2-token",
          snippetRevision: 1,
          documentId: "doc-3",
          locale: "zh-CN",
          source: "revision",
          revision: 2,
          blockId: "blk-gw-oauth-frozen",
          pointer: "/content/3",
        },
      ],
    });

    this.seed({
      snippet: {
        snippetId: "snp-error-codes",
        projectId: "project-airplm",
        name: "通用错误状态码速查 (Common HTTP Error Codes)",
        lifecycle: "active",
        authorization: FixtureSnippetService.authorized("project-airplm"),
      },
      draft: {
        snippetId: "snp-error-codes",
        locale: "zh-CN",
        workingCopyVersion: "snp-draft-err-6",
        approvedRevision: 5,
        body: asBody({
          schema: "kdoc",
          version: 1,
          type: "document",
          content: [
            {
              type: "bulletList",
              id: "snp-err-list",
              content: [
                {
                  type: "listItem",
                  id: "snp-err-li-1",
                  content: [
                    paragraph(
                      "snp-err-li-1-p",
                      "400 参数缺失或格式非法；401 未认证。",
                    ),
                  ],
                },
                {
                  type: "listItem",
                  id: "snp-err-li-2",
                  content: [
                    paragraph(
                      "snp-err-li-2-p",
                      "403 无权限；429 触发限流；422 业务校验失败。",
                    ),
                  ],
                },
                {
                  type: "listItem",
                  id: "snp-err-li-3",
                  content: [
                    paragraph(
                      "snp-err-li-3-p",
                      "412 前置条件失败，须携带最新 If-Match 重试。",
                    ),
                  ],
                },
              ],
            },
          ],
        }),
      },
      revisions: [1, 2, 3, 4, 5].map((n) => ({
        snippetId: "snp-error-codes",
        locale: "zh-CN",
        revision: n,
        body:
          n === 5
            ? asBody({
                schema: "kdoc",
                version: 1,
                type: "document",
                content: [
                  {
                    type: "bulletList",
                    id: "snp-err-list",
                    content: [
                      {
                        type: "listItem",
                        id: "snp-err-li-1",
                        content: [
                          paragraph(
                            "snp-err-li-1-p",
                            "400 参数缺失或格式非法；401 未认证。",
                          ),
                        ],
                      },
                      {
                        type: "listItem",
                        id: "snp-err-li-2",
                        content: [
                          paragraph(
                            "snp-err-li-2-p",
                            "403 无权限；429 触发限流；422 业务校验失败。",
                          ),
                        ],
                      },
                      {
                        type: "listItem",
                        id: "snp-err-li-3",
                        content: [
                          paragraph(
                            "snp-err-li-3-p",
                            "412 前置条件失败，须携带最新 If-Match 重试。",
                          ),
                        ],
                      },
                    ],
                  },
                ],
              })
            : asBody({
                schema: "kdoc",
                version: 1,
                type: "document" as const,
                content: [paragraph("snp-err-r", `错误码速查基线 v${n}。`)],
              }),
        approvedAt: `2026-10-1${n - 1}T08:00:00Z`,
        approvedBy: "user-reviewer-2",
        createdAt: `2026-10-0${n + 2}T08:00:00Z`,
      })),
      references: [
        {
          snippetId: "snp-error-codes",
          snippetRevision: 5,
          documentId: "doc-3",
          locale: "zh-CN",
          source: "working_copy",
          revision: null,
          blockId: "blk-gw-errors",
          pointer: "/content/9",
        },
        {
          snippetId: "snp-error-codes",
          snippetRevision: 5,
          documentId: "doc-4",
          locale: "zh-CN",
          source: "working_copy",
          revision: null,
          blockId: "blk-dev-errors",
          pointer: "/content/6",
        },
        {
          snippetId: "snp-error-codes",
          snippetRevision: 4,
          documentId: "doc-7",
          locale: "zh-CN",
          source: "working_copy",
          revision: null,
          blockId: "blk-legacy-errors",
          pointer: "/content/1",
        },
        {
          snippetId: "snp-error-codes",
          snippetRevision: 5,
          documentId: "doc-6",
          locale: "zh-CN",
          source: "revision",
          revision: 4,
          blockId: "blk-bom-errors",
          pointer: "/content/4",
        },
      ],
    });

    this.seed({
      snippet: {
        snippetId: "snp-cad-naming",
        projectId: "project-airplm",
        name: "工业级物理模型命名规范说明",
        lifecycle: "active",
        authorization: FixtureSnippetService.authorized("project-airplm"),
      },
      draft: {
        snippetId: "snp-cad-naming",
        locale: "zh-CN",
        workingCopyVersion: "snp-draft-cad-1",
        approvedRevision: null,
        body: asBody({
          schema: "kdoc",
          version: 1,
          type: "document",
          content: [
            paragraph(
              "snp-cad-body",
              "CAD/PLM 格式转换指引：物理模型命名采用 <域>_<对象>_<版本> 三段式，禁止中文与特殊字符。",
            ),
          ],
        }),
      },
      revisions: [],
      references: [],
    });
  }

  private seed(input: {
    snippet: CoreSnippet;
    draft: CoreSnippetDraft;
    revisions: CoreSnippetRevision[];
    references: CoreSnippetReference[];
  }) {
    const drafts = new Map<string, CoreSnippetDraft>([
      [input.draft.locale, input.draft],
    ]);
    const draftEtags = new Map<string, string>([
      [
        input.draft.locale,
        `"snp-draft-etag-${input.snippet.snippetId}-${input.draft.locale}-${input.draft.workingCopyVersion}"`,
      ],
    ]);
    this.entries.set(input.snippet.snippetId, {
      snippet: input.snippet,
      drafts,
      etags: new Map([
        [
          "identity",
          `"snp-etag-${input.snippet.snippetId}-${input.snippet.lifecycle}"`,
        ],
      ]),
      draftEtags,
      revisions: input.revisions,
      references: input.references,
    });
  }

  private entry(snippetId: string): FixtureSnippetEntry {
    const entry = this.entries.get(snippetId);
    if (!entry) throw httpError(404, "Snippet not found");
    return entry;
  }

  private draftOr404(entry: FixtureSnippetEntry, locale: string) {
    const draft = entry.drafts.get(locale);
    if (!draft) throw httpError(404, "Snippet draft not found for locale");
    return draft;
  }

  async listSnippets(
    projectId: string,
    options: SnippetQueryOptions = {},
    _signal?: AbortSignal,
  ): Promise<{
    items: CoreSnippet[];
    nextCursor: string | null;
    totalCount: number;
  }> {
    const list: CoreSnippet[] = [];
    for (const entry of this.entries.values()) {
      if (entry.snippet.projectId !== projectId) continue;
      if (
        options.lifecycle &&
        options.lifecycle !== "all" &&
        entry.snippet.lifecycle !== options.lifecycle
      )
        continue;
      if (options.search) {
        const query = options.search.toLowerCase();
        const matchName = entry.snippet.name.toLowerCase().includes(query);
        const matchId = entry.snippet.snippetId.toLowerCase().includes(query);
        const matchBody = [...entry.drafts.values()].some((d) =>
          JSON.stringify(d.body).toLowerCase().includes(query),
        );
        if (!matchName && !matchId && !matchBody) continue;
      }
      if (options.usage === "referenced" && entry.references.length === 0)
        continue;
      if (options.usage === "unreferenced" && entry.references.length > 0)
        continue;
      list.push(
        options.includeCounts
          ? {
              ...entry.snippet,
              referenceCount: entry.references.length,
              ...(entry.revisions.length
                ? {
                    latestRevision: Math.max(
                      ...entry.revisions.map((r) => r.revision),
                    ),
                  }
                : {}),
              ...(entry.revisions.some((r) => r.approvedAt !== null)
                ? {
                    approvedRevision: Math.max(
                      ...entry.revisions
                        .filter((r) => r.approvedAt !== null)
                        .map((r) => r.revision),
                    ),
                  }
                : {}),
              hasUnapprovedChanges: [...entry.drafts.values()].some(
                (d) =>
                  d.approvedRevision === null ||
                  !entry.revisions.some(
                    (r) =>
                      r.revision === d.approvedRevision &&
                      r.approvedAt !== null &&
                      JSON.stringify(r.body) === JSON.stringify(d.body),
                  ),
              ),
              locales: [...entry.drafts.keys()].sort(),
            }
          : { ...entry.snippet },
      );
    }
    list.sort((a, b) => {
      if (options.sort === "name") return a.name.localeCompare(b.name);
      return a.snippetId.localeCompare(b.snippetId);
    });
    if (options.order === "desc") list.reverse();

    let filtered = list;
    if (options.status && options.status !== "all") {
      const checked: CoreSnippet[] = [];
      for (const snippet of filtered) {
        const state = await this.getSnippetDisplayState(
          snippet.snippetId,
          "zh-CN",
        );
        if (options.status === "archived") {
          if (state.lifecycle === "archived") checked.push(snippet);
        } else if (state.lifecycle !== "archived") {
          if (options.status === "approved" && !state.draftDirty)
            checked.push(snippet);
          if (options.status === "draft" && state.draftDirty)
            checked.push(snippet);
        }
      }
      filtered = checked;
    }

    const totalCount = filtered.length;
    const limit = options.limit ?? 50;
    const offset = options.cursor ? parseInt(options.cursor, 10) : 0;
    const pageItems = filtered.slice(offset, offset + limit);
    const nextOffset = offset + limit;
    const nextCursor = nextOffset < totalCount ? String(nextOffset) : null;
    return { items: pageItems, nextCursor, totalCount };
  }

  async getSnippet(snippetId: string): Promise<Tagged<CoreSnippet>> {
    const entry = this.entry(snippetId);
    return {
      value: { ...entry.snippet },
      etag: entry.etags.get("identity") ?? `"snp-etag-${snippetId}"`,
    };
  }

  async getSnippetSummary(
    _projectId: string,
    snippetId: string,
  ): Promise<CoreSnippet | null> {
    const entry = this.entries.get(snippetId);
    if (!entry) return null;
    return {
      ...entry.snippet,
      referenceCount: entry.references.length,
      approvedRevision: entry.revisions.some((r) => r.approvedAt !== null)
        ? Math.max(
            ...entry.revisions
              .filter((r) => r.approvedAt !== null)
              .map((r) => r.revision),
          )
        : undefined,
      latestRevision: entry.revisions.length
        ? Math.max(...entry.revisions.map((r) => r.revision))
        : undefined,
      locales: [...entry.drafts.keys()].sort(),
    };
  }

  async createSnippet(
    projectId: string,
    input: CoreCreateSnippet,
  ): Promise<CoreSnippet> {
    const snippetId = `snp-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    const snippet: CoreSnippet = {
      snippetId,
      projectId,
      name: input.name,
      lifecycle: "active",
      authorization: FixtureSnippetService.authorized(projectId),
    };
    const draft: CoreSnippetDraft = {
      snippetId,
      locale: input.locale,
      workingCopyVersion: `snp-draft-${snippetId}-1`,
      approvedRevision: null,
      body: structuredClone(input.body),
    };
    this.entries.set(snippetId, {
      snippet,
      drafts: new Map([[input.locale, draft]]),
      etags: new Map([["identity", `"snp-etag-${snippetId}-active"`]]),
      draftEtags: new Map([
        [input.locale, `"snp-draft-etag-${snippetId}-${input.locale}-1"`],
      ]),
      revisions: [],
      references: [],
    });
    return { ...snippet };
  }

  async getSnippetDraft(
    snippetId: string,
    locale: string,
  ): Promise<Tagged<CoreSnippetDraft>> {
    const entry = this.entry(snippetId);
    const draft = this.draftOr404(entry, locale);
    return {
      value: structuredClone(draft),
      etag: entry.draftEtags.get(locale)!,
    };
  }

  async saveSnippetDraft(
    snippetId: string,
    locale: string,
    input: CoreSaveSnippetDraft,
    etag: string,
  ): Promise<Tagged<CoreSnippetDraft>> {
    const entry = this.entry(snippetId);
    // Archive freezes draft writes in every Locale before any basis check.
    if (entry.snippet.lifecycle === "archived")
      throw httpError(409, "ARCHIVED: snippet archived");
    const draft = this.draftOr404(entry, locale);
    const current = entry.draftEtags.get(locale)!;
    if (etag !== current) throw httpError(412, "Stale snippet draft ETag");
    if (input.expectedApprovedRevision !== draft.approvedRevision)
      throw httpError(409, "EDITORIAL_CONFLICT: approved basis changed");
    draft.body = structuredClone(input.body);
    draft.workingCopyVersion = `snp-draft-${snippetId}-${++this.versionCounter}`;
    // Every successful save rotates the actor-bound strong token, even on
    // identical input (ADR-018).
    entry.draftEtags.set(
      locale,
      `"snp-draft-etag-${snippetId}-${locale}-${draft.workingCopyVersion}"`,
    );
    return {
      value: structuredClone(draft),
      etag: entry.draftEtags.get(locale)!,
    };
  }

  async listSnippetRevisions(
    snippetId: string,
    locale: string,
    _signal?: AbortSignal,
  ): Promise<CoreSnippetRevision[]> {
    const entry = this.entry(snippetId);
    return entry.revisions
      .filter((r) => r.locale === locale)
      .map((r) => structuredClone(r));
  }

  async getSnippetRevision(
    snippetId: string,
    locale: string,
    revision: number,
    _signal?: AbortSignal,
  ): Promise<CoreSnippetRevision | null> {
    const entry = this.entry(snippetId);
    const found = entry.revisions.find(
      (r) => r.locale === locale && r.revision === revision,
    );
    return found ? structuredClone(found) : null;
  }

  async createSnippetRevision(
    snippetId: string,
    locale: string,
    input: CoreCreateSnippetRevision,
  ): Promise<CoreSnippetRevision> {
    const entry = this.entry(snippetId);
    if (entry.snippet.lifecycle === "archived")
      throw httpError(409, "ARCHIVED: snippet archived");
    const draft = this.draftOr404(entry, locale);
    if (input.expectedWorkingCopyVersion !== draft.workingCopyVersion)
      throw httpError(409, "EDITORIAL_CONFLICT: stale saved draft basis");
    if (input.expectedApprovedRevision !== draft.approvedRevision)
      throw httpError(409, "EDITORIAL_CONFLICT: approved basis changed");
    const revision =
      entry.revisions.reduce((max, r) => Math.max(max, r.revision), 0) + 1;
    const created: CoreSnippetRevision = {
      snippetId,
      locale,
      revision,
      body: structuredClone(draft.body),
      approvedAt: null,
      approvedBy: null,
      createdAt: new Date().toISOString(),
    };
    entry.revisions.push(created);
    return structuredClone(created);
  }

  async approveSnippetRevision(
    snippetId: string,
    locale: string,
    revision: number,
    input: CoreApproveSnippetRevision,
    etag: string,
  ): Promise<CoreSnippetRevision> {
    const entry = this.entry(snippetId);
    if (entry.snippet.lifecycle === "archived")
      throw httpError(409, "ARCHIVED: snippet archived");
    const identityEtag = entry.etags.get("identity")!;
    if (etag !== identityEtag) throw httpError(412, "Stale snippet ETag");
    const target = entry.revisions.find(
      (r) => r.locale === locale && r.revision === revision,
    );
    if (!target) throw httpError(404, "Snippet revision not found");
    // One-time approval pair; re-approval under a new key is 409. (Protocol
    // exact replay of the original request is a Core protocol layer, not
    // modeled in this fixture.)
    if (target.approvedAt !== null)
      throw httpError(
        409,
        "EDITORIAL_CONFLICT: already approved under a new key",
      );
    if (
      input.expectedApprovedRevision !==
      this.draftOr404(entry, locale).approvedRevision
    )
      throw httpError(409, "EDITORIAL_CONFLICT: approved basis changed");
    if (target.approvedAt === null) {
      target.approvedAt = new Date().toISOString();
      target.approvedBy = "user-reviewer-1";
    }
    // The per-Locale approved pointer moves to this exact target.
    const draft = this.draftOr404(entry, locale);
    draft.approvedRevision = target.revision;
    entry.etags.set(
      "identity",
      `"snp-etag-${snippetId}-${++this.versionCounter}"`,
    );
    return structuredClone(target);
  }

  async archiveSnippet(
    snippetId: string,
    etag: string,
  ): Promise<Tagged<CoreSnippet>> {
    const entry = this.entry(snippetId);
    const identityEtag = entry.etags.get("identity")!;
    if (etag !== identityEtag && entry.snippet.lifecycle !== "archived")
      throw httpError(412, "Stale snippet ETag");
    if (entry.snippet.lifecycle !== "archived") {
      entry.snippet.lifecycle = "archived";
      entry.etags.set(
        "identity",
        `"snp-etag-${snippetId}-archived-${++this.versionCounter}"`,
      );
    }
    // One-way archive; exact replay returns the archived representation.
    return { value: { ...entry.snippet }, etag: entry.etags.get("identity")! };
  }

  async listSnippetReferences(
    snippetId: string,
    _signal?: AbortSignal,
  ): Promise<CoreSnippetReference[]> {
    const entry = this.entries.get(snippetId);
    if (!entry) return [];
    // Document ID, Locale, source, revision (null first), pointer order.
    return [...entry.references]
      .sort((a, b) =>
        `${a.documentId}|${a.locale}|${a.source}|${a.revision ?? ""}|${a.pointer}`.localeCompare(
          `${b.documentId}|${b.locale}|${b.source}|${b.revision ?? ""}|${b.pointer}`,
        ),
      )
      .map((r) => structuredClone(r));
  }

  async getSnippetDisplayState(
    snippetId: string,
    locale: string,
  ): Promise<SnippetDisplayState> {
    const entry = this.entry(snippetId);
    const approved = entry.revisions
      .filter((r) => r.locale === locale && r.approvedAt !== null)
      .map((r) => r.revision);
    const latestApprovedRevision = approved.length
      ? Math.max(...approved)
      : null;
    const draft = this.draftOr404(entry, locale);
    const approvedBody =
      draft.approvedRevision !== null
        ? entry.revisions.find(
            (r) =>
              r.locale === locale &&
              r.revision === draft.approvedRevision &&
              r.approvedAt !== null,
          )?.body
        : undefined;
    const draftDirty =
      draft.approvedRevision === null ||
      approvedBody === undefined ||
      JSON.stringify(approvedBody) !== JSON.stringify(draft.body);
    return {
      lifecycle: entry.snippet.lifecycle,
      approvedRevision: draft.approvedRevision,
      latestApprovedRevision,
      draftDirty,
      contentKinds: snippetContentKinds(draft.body),
    };
  }
}

function httpError(status: number, message: string): Error {
  const err = new Error(message);
  (err as Error & { status: number }).status = status;
  return err;
}

const asBody = (b: unknown): SnippetBody => b as SnippetBody;

export type SnippetBody = CoreSnippetDraft["body"];

interface FixtureSnippetEntry {
  snippet: CoreSnippet;
  drafts: Map<string, CoreSnippetDraft>;
  etags: Map<string, string>;
  draftEtags: Map<string, string>;
  revisions: CoreSnippetRevision[];
  references: CoreSnippetReference[];
}
