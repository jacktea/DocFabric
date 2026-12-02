import type { KdocApiRefResolution } from "@docfabric/kdoc-editor/core";
import type {
  AiFaqAudience,
  AiGuideStyle,
  CommitAiApiGuideRequest,
  EditorialKDoc,
  GenerateApiGuideRequest,
  StagedApiGuidePayload,
} from "../../services/aiCrossEntityService.ts";
import type { AiJob } from "../../services/aiService.ts";
import type { ApiDefinitionContract } from "../../services/apiContractTypes.ts";
import type { CoreApiDefinitionLatestRevision } from "../../services/apiDefinitionService.ts";
import { contentSlugHint, isContentSlug } from "../../services/contentSlug.ts";
import type { Project, SpaceItem, SpaceTreeNodeItem } from "../../types.ts";
import {
  buildSpaceTree,
  nodeLabel,
  type TreeBranchNode,
} from "../spaces/spaceTreeModel.ts";

export const MIN_GUIDE_OPERATIONS = 1;
export const MAX_GUIDE_OPERATIONS = 30;
export const MAX_GUIDE_GUIDANCE_LENGTH = 500;
export const MAX_GUIDE_TITLE_LENGTH = 200;

export const GUIDE_AUDIENCE_OPTIONS: readonly AiFaqAudience[] = [
  "Public",
  "Customer",
  "Partner",
  "Internal",
  "Private",
] as const;

export interface GuideStyleOption {
  value: AiGuideStyle;
  label: string;
  description: string;
}

export const GUIDE_STYLE_OPTIONS: readonly GuideStyleOption[] = [
  {
    value: "quickstart",
    label: "快速入门 (quickstart)",
    description: "聚焦认证准备、最小调用示例与快速跑通步骤",
  },
  {
    value: "integration",
    label: "集成指南 (integration)",
    description: "涵盖典型业务串联流程、错误处理与最佳实践",
  },
  {
    value: "reference_overview",
    label: "接口概览 (reference_overview)",
    description: "结构化梳理端点分组、参数要点与响应说明",
  },
] as const;

export function filterEditableActiveSpaces(
  spaces: readonly SpaceItem[],
  options: { projectRole?: Project["role"]; demo?: boolean } = {},
): SpaceItem[] {
  return spaces.filter((space) => {
    if (space.lifecycle !== "active") return false;
    if (space.role) {
      return space.role !== "viewer";
    }
    return Boolean(options.demo && options.projectRole !== "viewer");
  });
}

export interface ApiGuideGatingInput {
  projectStatus: Project["status"];
  projectRole?: Project["role"];
  definitionLifecycle?: "active" | "archived";
  latestRevision?: CoreApiDefinitionLatestRevision | null;
  organizationAiEnabled?: boolean | null;
  authoringEnabled?: boolean | null;
  editableSpaceCount: number;
  demo?: boolean;
}

/**
 * P9-T015 门控：
 * 有效 ApiDefinitionRevision + 组织 AI 开启 + 项目 authoringEnabled +
 * 项目未归档 + API 未归档 + 非 viewer + ≥1 个未归档可写 Space。
 */
export function canUseApiGuideGeneration(input: ApiGuideGatingInput): boolean {
  if (input.projectStatus === "archived") return false;
  if (input.definitionLifecycle === "archived") return false;
  if (input.projectRole === "viewer") return false;
  if (!input.projectRole && !input.demo) return false;
  if (!input.latestRevision) return false;
  if (input.latestRevision.validationState === "invalid") return false;
  if (input.editableSpaceCount < 1) return false;
  return Boolean(input.organizationAiEnabled && input.authoringEnabled);
}

export interface SelectableContractOperation {
  operationId: string;
  method: string;
  path: string;
  summary: string;
  tags: string[];
  deprecated: boolean;
}

export function extractSelectableContractOperations(
  contract: ApiDefinitionContract | null | undefined,
): SelectableContractOperation[] {
  if (!contract?.operations) return [];
  const seen = new Set<string>();
  const out: SelectableContractOperation[] = [];
  for (const op of contract.operations) {
    const operationId = (op.operationId ?? "").trim();
    if (!operationId || seen.has(operationId)) continue;
    seen.add(operationId);
    out.push({
      operationId,
      method: (op.method ?? "GET").toUpperCase(),
      path: op.path,
      summary: (op.summary ?? op.description ?? "").trim(),
      tags: Array.isArray(op.tags) ? op.tags : [],
      deprecated: Boolean(op.deprecated),
    });
  }
  return out;
}

export function filterContractOperations(
  operations: readonly SelectableContractOperation[],
  query: string,
): SelectableContractOperation[] {
  const q = query.trim().toLowerCase();
  if (!q) return [...operations];
  return operations.filter(
    (op) =>
      op.operationId.toLowerCase().includes(q) ||
      op.method.toLowerCase().includes(q) ||
      op.path.toLowerCase().includes(q) ||
      op.summary.toLowerCase().includes(q) ||
      op.tags.some((t) => t.toLowerCase().includes(q)),
  );
}

export interface OperationSelectionValidation {
  valid: boolean;
  uniqueIds: string[];
  mode: "auto" | "subset";
  error: string | null;
}

export function validateGuideOperationSelection(
  operationIds: readonly string[],
): OperationSelectionValidation {
  const uniqueIds = Array.from(
    new Set(operationIds.map((id) => id.trim()).filter(Boolean)),
  );
  if (uniqueIds.length === 0) {
    return {
      valid: true,
      uniqueIds: [],
      mode: "auto",
      error: null,
    };
  }
  if (uniqueIds.length > MAX_GUIDE_OPERATIONS) {
    return {
      valid: false,
      uniqueIds,
      mode: "subset",
      error: `单次最多选择 ${MAX_GUIDE_OPERATIONS} 个操作（当前已选 ${uniqueIds.length} 个）。`,
    };
  }
  return {
    valid: true,
    uniqueIds,
    mode: "subset",
    error: null,
  };
}

export interface GuideParentOption {
  nodeId: string;
  label: string;
  kind: "folder" | "document";
  depth: number;
}

export function buildGuideParentOptions(
  nodes: SpaceTreeNodeItem[],
): GuideParentOption[] {
  const out: GuideParentOption[] = [];
  const branches = buildSpaceTree(nodes);
  const walk = (list: TreeBranchNode[]) => {
    for (const branch of list) {
      if (branch.depth < 10) {
        out.push({
          nodeId: branch.node.nodeId,
          label: nodeLabel(branch.node),
          kind: branch.node.kind,
          depth: branch.depth,
        });
        walk(branch.children);
      }
    }
  };
  walk(branches);
  return out;
}

export interface GuideCommitValidation {
  titleError: string | null;
  slugError: string | null;
  spaceError: string | null;
  valid: boolean;
}

export function validateGuideCommitInput(input: {
  title: string;
  slug: string;
  targetSpaceId: string;
}): GuideCommitValidation {
  const trimmedTitle = input.title.trim();
  let titleError: string | null = null;
  if (!trimmedTitle) {
    titleError = "文档标题不能为空";
  } else if (trimmedTitle.length > MAX_GUIDE_TITLE_LENGTH) {
    titleError = `文档标题不能超过 ${MAX_GUIDE_TITLE_LENGTH} 个字符`;
  }

  const trimmedSlug = input.slug.trim();
  let slugError: string | null = null;
  if (trimmedSlug && !isContentSlug(trimmedSlug)) {
    slugError = contentSlugHint;
  }

  let spaceError: string | null = null;
  if (!input.targetSpaceId.trim()) {
    spaceError = "请选择目标知识空间";
  }

  return {
    titleError,
    slugError,
    spaceError,
    valid: !titleError && !slugError && !spaceError,
  };
}

export function buildGenerateApiGuidePayload(input: {
  targetSpaceId: string;
  parentNodeId: string | null;
  locale: string;
  operationIds: readonly string[];
  guideStyle: AiGuideStyle;
  guidance: string;
}): GenerateApiGuideRequest {
  const selection = validateGuideOperationSelection(input.operationIds);
  const trimmedGuidance = input.guidance.trim();
  return {
    targetSpaceId: input.targetSpaceId.trim(),
    parentNodeId: input.parentNodeId ? input.parentNodeId : null,
    locale: input.locale.trim(),
    ...(selection.uniqueIds.length > 0
      ? { operationIds: selection.uniqueIds }
      : {}),
    guideStyle: input.guideStyle,
    ...(trimmedGuidance ? { guidance: trimmedGuidance } : {}),
  };
}

export function buildCommitApiGuidePayload(input: {
  title: string;
  slug: string;
  audience: AiFaqAudience;
  targetSpaceId: string;
  parentNodeId: string | null;
  staged: StagedApiGuidePayload;
}): CommitAiApiGuideRequest {
  const trimmedSlug = input.slug.trim();
  return {
    title: input.title.trim(),
    ...(trimmedSlug ? { slug: trimmedSlug } : {}),
    audience: input.audience,
    targetSpaceId: input.targetSpaceId.trim(),
    parentNodeId: input.parentNodeId ? input.parentNodeId : null,
    body: input.staged.body as unknown as EditorialKDoc,
  };
}

export function isApiGuideJobReopenable(job: AiJob): boolean {
  return (
    job.jobType === "generate_api_guide" &&
    job.status === "succeeded" &&
    job.appliedAt === null
  );
}

export function isApiGuideJobApplied(job: AiJob): boolean {
  return (
    job.jobType === "generate_api_guide" &&
    job.status === "succeeded" &&
    job.appliedAt !== null
  );
}

export function resolveApiRefFromContract(
  contract: ApiDefinitionContract | null | undefined,
  apiDefinitionId: string,
  operationId: string,
  apiName?: string,
): KdocApiRefResolution | null {
  if (!apiDefinitionId || !operationId) return null;
  const matched = contract?.operations.find(
    (op) => (op.operationId ?? "").trim() === operationId,
  );
  if (!matched) {
    if (!contract) {
      return {
        apiDefinitionId,
        operationId,
        apiName,
      };
    }
    return null;
  }
  return {
    apiDefinitionId,
    operationId,
    method: matched.method,
    path: matched.path,
    summary: matched.summary ?? matched.description ?? undefined,
    apiName,
  };
}
