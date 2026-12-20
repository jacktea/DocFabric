// P8-T021: ?demo=fixture implementation. Never statically imported by the
// production graph; loaded on demand by src/fixtures/demoServices.ts.
import type { Tagged } from "../../services/editorService.ts";
import { FixtureFaqService } from "./faqServiceFixture.ts";
import { FixtureApiDefinitionService } from "./apiDefinitionServiceFixture.ts";
import type {
  OverviewService,
  CoreProject,
  OverviewAggregate,
  CoreSpace,
  CoreDocument,
  CoreSnippet,
} from "../../services/overviewService.ts";
import { buildOverviewAggregate } from "../../services/overviewService.ts";

export class FixtureOverviewService implements OverviewService {
  readonly demo = true;
  static authorization: CoreProject["authorization"] = {
    principalId: "user-admin",
    organizationId: "org-1",
    projectId: "project-airplm",
    spaceId: null,
    role: "administrator",
  };

  async load(
    _projectId: string,
    _signal?: AbortSignal,
  ): Promise<Tagged<OverviewAggregate>> {
    const spaces: CoreSpace[] = [
      {
        spaceId: "space-user-guide",
        projectId: "project-airplm",
        name: "用户指南",
        slug: "space-user-guide",
        description: "",
        defaultAudience: "Customer",
        defaultLocale: null,
        ownerTeamId: null,
        ownerUserId: null,
        lifecycle: "active",
        authorization: FixtureOverviewService.authorization,
      },
      {
        spaceId: "space-ops",
        projectId: "project-airplm",
        name: "运维交付",
        slug: "space-ops",
        description: "",
        defaultAudience: "Customer",
        defaultLocale: null,
        ownerTeamId: null,
        ownerUserId: null,
        lifecycle: "active",
        authorization: FixtureOverviewService.authorization,
      },
    ];
    const documents: CoreDocument[] = [
      fixtureDocument({
        documentId: "doc-overview-1",
        spaceId: "space-user-guide",
        locale: "zh-CN",
        title: "SSO 统一身份认证指南",
        editorialState: "in_review",
        approvedRevision: 23,
        reviewRevision: 24,
        assignedReviewerUserId: "user-admin",
        assignedReviewerDisplayName: "李文华",
        unresolvedAnnotationCount: 2,
      }),
      fixtureDocument({
        documentId: "doc-overview-2",
        spaceId: "space-user-guide",
        locale: "en",
        title: "Quick Start",
        editorialState: "in_review",
        approvedRevision: 2,
        reviewRevision: 3,
      }),
      fixtureDocument({
        documentId: "doc-overview-3",
        spaceId: "space-ops",
        locale: "zh-CN",
        title: "发布操作手册",
        editorialState: "approved",
        approvedRevision: 4,
        reviewRevision: null,
      }),
      fixtureDocument({
        documentId: "doc-overview-4",
        spaceId: "space-user-guide",
        locale: "zh-CN",
        title: "账号与权限说明",
        editorialState: "draft",
        approvedRevision: null,
        reviewRevision: null,
      }),
      fixtureDocument({
        documentId: "doc-overview-5",
        spaceId: "space-ops",
        locale: "zh-CN",
        title: "旧版巡检清单",
        editorialState: "archived",
        approvedRevision: 9,
        reviewRevision: null,
      }),
    ];
    const snippets: CoreSnippet[] = [
      {
        snippetId: "snippet-1",
        projectId: "project-airplm",
        name: "企业安全提示",
        lifecycle: "active",
        authorization: FixtureOverviewService.authorization,
      },
      {
        snippetId: "snippet-2",
        projectId: "project-airplm",
        name: "用户与角色权限配置指南",
        lifecycle: "active",
        authorization: FixtureOverviewService.authorization,
      },
    ];
    // FAQ / API 定义计数复用各自 fixture 服务：总览演示数据与演示 FAQ/API 页一致
    const [faqCount, apiDefinitionCount] = await Promise.all([
      countAllPages((cursor) =>
        new FixtureFaqService().listFaqs("project-airplm", {
          limit: 100,
          cursor: cursor ?? undefined,
        }),
      ),
      countAllPages((cursor) =>
        new FixtureApiDefinitionService().listApiDefinitions("project-airplm", {
          lifecycle: "all",
          limit: 100,
          cursor: cursor ?? undefined,
        }),
      ),
    ]);
    const project: CoreProject = {
      projectId: "project-airplm",
      organizationId: "org-1",
      name: "AirPLM",
      lifecycle: "active",
      defaultLocale: "zh-CN",
      authorization: FixtureOverviewService.authorization,
    };
    const aggregate = buildOverviewAggregate({
      project,
      spaces,
      documents,
      snippets,
      faqCount,
      apiDefinitionCount,
      assignedToMeTotal: 1,
    });
    return { value: structuredClone(aggregate), etag: '"overview-fixture"' };
  }
}

async function countAllPages<T>(
  fetchPage: (cursor: string | null) => Promise<{
    items: T[];
    nextCursor: string | null;
  }>,
): Promise<number> {
  let cursor: string | null = null;
  let total = 0;
  do {
    const page = await fetchPage(cursor);
    total += page.items.length;
    cursor = page.nextCursor;
  } while (cursor);
  return total;
}

function fixtureDocument(input: {
  documentId: string;
  spaceId: string;
  locale: string;
  title: string;
  editorialState: CoreDocument["variants"][number]["editorialState"];
  approvedRevision: number | null;
  reviewRevision: number | null;
  assignedReviewerUserId?: string | null;
  assignedReviewerDisplayName?: string | null;
  unresolvedAnnotationCount?: number;
}): CoreDocument {
  return {
    documentId: input.documentId,
    projectId: "project-airplm",
    spaceId: input.spaceId,
    parentNodeId: null,
    position: 1,
    ancestorPath: [],
    variants: [
      {
        locale: input.locale,
        title: input.title,
        editorialState: input.editorialState,
        approvedRevision: input.approvedRevision,
        reviewRevision: input.reviewRevision,
        ...(input.assignedReviewerUserId !== undefined
          ? { assignedReviewerUserId: input.assignedReviewerUserId }
          : {}),
        ...(input.assignedReviewerDisplayName !== undefined
          ? { assignedReviewerDisplayName: input.assignedReviewerDisplayName }
          : {}),
        ...(input.unresolvedAnnotationCount !== undefined
          ? { unresolvedAnnotationCount: input.unresolvedAnnotationCount }
          : {}),
      },
    ],
    authorization: FixtureOverviewService.authorization,
  };
}
