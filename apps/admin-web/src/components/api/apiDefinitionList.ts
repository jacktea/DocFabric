import type {
  CoreApiDefinition,
  CoreApiDefinitionRevisionSummary,
  CoreApiDefinitionStats,
  CoreApiDefinitionValidation,
  CoreUpdateApiDefinition,
  ApiDefinitionValidationState,
  CoreApiDefinitionImportPreflight,
} from "../../services/apiDefinitionService.ts";

export type ApiDefinitionLifecycleFilter = "all" | "active" | "archived";
export type ApiDefinitionValidationFilter =
  | "all"
  | ApiDefinitionValidationState;

export interface ApiDefinitionFilters {
  query: string;
  lifecycle: ApiDefinitionLifecycleFilter;
  validation: ApiDefinitionValidationFilter;
}

export const DEFAULT_API_DEFINITION_FILTERS: ApiDefinitionFilters = {
  query: "",
  lifecycle: "all",
  validation: "all",
};

export const VALIDATION_LABELS: Record<ApiDefinitionValidationState, string> = {
  valid: "有效",
  warning: "告警",
  invalid: "无效",
};

export function validationLabel(state: ApiDefinitionValidationState): string {
  return VALIDATION_LABELS[state];
}

/** 状态 chip 的语义色；invalid 不表示“已发布”或“已索引”。 */
export function validationTone(
  state: ApiDefinitionValidationState,
): "valid" | "warning" | "invalid" {
  return state;
}

export function lifecycleLabel(lifecycle: "active" | "archived"): string {
  return lifecycle === "active" ? "使用中" : "已归档";
}

export function latestValidationState(
  definition: CoreApiDefinition,
): ApiDefinitionValidationState | null {
  return definition.latestRevision?.validationState ?? null;
}

/**
 * 列表筛选：关键字匹配 name/slug/description；生命周期与验证状态为独立
 * 互斥筛选。计数分母始终使用本次筛选后的条目，不使用 mock 计数。
 */
export function filterDefinitions(
  items: CoreApiDefinition[],
  filters: ApiDefinitionFilters,
): CoreApiDefinition[] {
  const query = filters.query.trim().toLowerCase();
  return items.filter((item) => {
    if (filters.lifecycle !== "all" && item.lifecycle !== filters.lifecycle)
      return false;
    const state = latestValidationState(item);
    if (filters.validation !== "all" && state !== filters.validation)
      return false;
    if (!query) return true;
    return `${item.name}\n${item.slug}\n${item.description}`
      .toLowerCase()
      .includes(query);
  });
}

export function formatBytes(value: number): string {
  if (value < 1024) return `${value} B`;
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`;
  return `${(value / (1024 * 1024)).toFixed(1)} MB`;
}

export function formatDateTime(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(
    date.getDate(),
  ).padStart(2, "0")} ${String(date.getHours()).padStart(2, "0")}:${String(
    date.getMinutes(),
  ).padStart(2, "0")}`;
}

export interface StatsDelta {
  operations: number;
  tags: number;
  schemas: number;
}

/** 仅对契约已存储的 stats 求差；不解析文档、不虚构端点级 diff。 */
export function statsDelta(
  base: CoreApiDefinitionStats | null,
  candidate: CoreApiDefinitionStats | null,
): StatsDelta | null {
  if (!base || !candidate) return null;
  return {
    operations: candidate.operations - base.operations,
    tags: candidate.tags - base.tags,
    schemas: candidate.schemas - base.schemas,
  };
}

export interface ValidationDelta {
  stateChange: string;
  errorDelta: number;
  warningDelta: number;
  suggestionDelta: number;
}

export function validationDelta(
  base: CoreApiDefinitionValidation | null,
  candidate: CoreApiDefinitionValidation | null,
): ValidationDelta | null {
  if (!base || !candidate) return null;
  return {
    stateChange: `${validationLabel(base.state)} → ${validationLabel(candidate.state)}`,
    errorDelta: candidate.errorCount - base.errorCount,
    warningDelta: candidate.warningCount - base.warningCount,
    suggestionDelta: candidate.suggestionCount - base.suggestionCount,
  };
}

export function formatDelta(value: number): string {
  return value > 0 ? `+${value}` : String(value);
}

export function totalDiagnostics(
  validation: CoreApiDefinitionValidation,
): number {
  return (
    validation.errorCount + validation.warningCount + validation.suggestionCount
  );
}

export type ApiDefinitionRole = CoreApiDefinition["authorization"]["role"];
export type ApiDefinitionLifecycle = CoreApiDefinition["lifecycle"];

export const API_DEFINITION_SLUG_PATTERN =
  /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
export const MAX_API_DEFINITION_DOCUMENT_BYTES = 8_388_608;

export function apiDefinitionWritable(
  role: ApiDefinitionRole,
  projectLifecycle: ApiDefinitionLifecycle,
  definitionLifecycle: ApiDefinitionLifecycle = "active",
): boolean {
  // Core 的 edit 动作覆盖 administrator/editor/reviewer；viewer 永远只读。
  return (
    role !== "viewer" &&
    projectLifecycle === "active" &&
    definitionLifecycle === "active"
  );
}

export const API_DEFINITION_DELETE_CONFIRMATION =
  "仅在无修订时可删除该定义；删除不可恢复，内部标识（slug）会被释放。已有修订或已被站点 Publication 固定的定义只能归档。";

export function apiDefinitionDeleteBlockedReason(
  role: ApiDefinitionRole,
  projectLifecycle: ApiDefinitionLifecycle,
  definition: Pick<CoreApiDefinition, "revisionCount" | "lifecycle">,
): string | null {
  if (projectLifecycle === "archived")
    return "项目已归档：新建、编辑、发布与删除均被冻结。";
  if (role === "viewer") return "当前角色为 viewer：只能查看，不能删除定义。";
  if (definition.revisionCount > 0)
    return `该定义已有 ${definition.revisionCount} 个修订（或已被站点 Publication 固定），不可删除；只能归档。`;
  // A zero-revision definition stays deletable after archiving.
  return null;
}

export interface ApiDefinitionLoadedCounts {
  total: number;
  active: number;
  archived: number;
  valid: number;
  warning: number;
  invalid: number;
  withoutRevision: number;
}

/** Counts over the loaded page only; the contract exposes no collection total. */
export function loadedDefinitionCounts(
  items: CoreApiDefinition[],
): ApiDefinitionLoadedCounts {
  const counts: ApiDefinitionLoadedCounts = {
    total: items.length,
    active: 0,
    archived: 0,
    valid: 0,
    warning: 0,
    invalid: 0,
    withoutRevision: 0,
  };
  for (const item of items) {
    if (item.lifecycle === "archived") counts.archived += 1;
    else counts.active += 1;
    const state = latestValidationState(item);
    if (!state) counts.withoutRevision += 1;
    else counts[state] += 1;
  }
  return counts;
}

export interface RevisionDiff {
  apiVersion: { from: string; to: string };
  openapiVersion: { from: string; to: string };
  sourceFormat: { from: string; to: string };
  validationState: {
    from: ApiDefinitionValidationState;
    to: ApiDefinitionValidationState;
  };
  stats: StatsDelta;
  byteSizeDelta: number;
}

/**
 * Summary-level revision difference. It never re-parses the document: stats
 * and validation state come from the stored RevisionSummary, so the overview,
 * revision list and diff always agree. Endpoint-level semantic diff needs the
 * P6-T004 normalized model.
 */
export function revisionDiff(
  base: CoreApiDefinitionRevisionSummary | null,
  target: CoreApiDefinitionRevisionSummary | null,
): RevisionDiff | null {
  if (!base || !target) return null;
  return {
    apiVersion: { from: base.apiVersion, to: target.apiVersion },
    openapiVersion: { from: base.openapiVersion, to: target.openapiVersion },
    sourceFormat: { from: base.sourceFormat, to: target.sourceFormat },
    validationState: {
      from: base.validationState,
      to: target.validationState,
    },
    stats: {
      operations: target.stats.operations - base.stats.operations,
      tags: target.stats.tags - base.stats.tags,
      schemas: target.stats.schemas - base.stats.schemas,
    },
    byteSizeDelta: target.byteSize - base.byteSize,
  };
}

/**
 * The contract must keep a RevisionSummary and its exact Revision in sync.
 * Views refuse to render a diff if this returns false instead of silently
 * choosing one side.
 */
export function revisionSummaryMatchesDetail(
  summary: CoreApiDefinitionRevisionSummary,
  detail: {
    apiDefinitionId: string;
    revision: number;
    apiVersion: string;
    openapiVersion: string;
    sourceFormat: CoreApiDefinitionRevisionSummary["sourceFormat"];
    byteSize: number;
    sha256: string;
    stats: CoreApiDefinitionStats;
    validation: CoreApiDefinitionValidation;
    importedBy: string;
    createdAt: string;
  },
): boolean {
  return (
    summary.apiDefinitionId === detail.apiDefinitionId &&
    summary.revision === detail.revision &&
    summary.apiVersion === detail.apiVersion &&
    summary.openapiVersion === detail.openapiVersion &&
    summary.sourceFormat === detail.sourceFormat &&
    summary.byteSize === detail.byteSize &&
    summary.sha256 === detail.sha256 &&
    summary.importedBy === detail.importedBy &&
    summary.createdAt === detail.createdAt &&
    summary.validationState === detail.validation.state &&
    summary.stats.operations === detail.stats.operations &&
    summary.stats.tags === detail.stats.tags &&
    summary.stats.schemas === detail.stats.schemas
  );
}

export interface ApiDefinitionForm {
  name: string;
  description: string;
  applicableProductVersionIds: string[];
  ownerUserId: string | null;
  ownerTeamId: string | null;
}

export function apiDefinitionForm(
  definition: CoreApiDefinition,
): ApiDefinitionForm {
  return {
    name: definition.name,
    description: definition.description,
    applicableProductVersionIds: [...definition.applicableProductVersionIds],
    ownerUserId: definition.ownerUserId ?? null,
    ownerTeamId: definition.ownerTeamId ?? null,
  };
}

export function apiDefinitionUpdateDiff(
  definition: CoreApiDefinition,
  form: ApiDefinitionForm,
): CoreUpdateApiDefinition {
  const diff: CoreUpdateApiDefinition = {};
  if (form.name.trim() !== definition.name) diff.name = form.name.trim();
  if (form.description !== definition.description)
    diff.description = form.description;
  const currentVersions = [...definition.applicableProductVersionIds].sort();
  const nextVersions = [...new Set(form.applicableProductVersionIds)].sort();
  if (JSON.stringify(currentVersions) !== JSON.stringify(nextVersions))
    diff.applicableProductVersionIds = nextVersions;
  const currentOwnerUserId = definition.ownerUserId ?? null;
  const currentOwnerTeamId = definition.ownerTeamId ?? null;
  if (
    form.ownerUserId !== currentOwnerUserId ||
    form.ownerTeamId !== currentOwnerTeamId
  ) {
    // Owner is user/team metadata, never a permission grant; send the exact
    // nullable pair so clearing a former owner is explicit.
    diff.ownerUserId = form.ownerUserId;
    diff.ownerTeamId = form.ownerTeamId;
  }
  return diff;
}

export function isApiDefinitionFormDirty(
  definition: CoreApiDefinition,
  form: ApiDefinitionForm,
): boolean {
  return Object.keys(apiDefinitionUpdateDiff(definition, form)).length > 0;
}

export function apiDefinitionFormError(form: ApiDefinitionForm): string | null {
  if (!form.name.trim()) return "名称不能为空。";
  return null;
}

export function utf8ByteSize(value: string): number {
  return new TextEncoder().encode(value).length;
}

export function canImportRevision(
  preflight: CoreApiDefinitionImportPreflight | null,
  document: string,
  assessedDocument: string,
): boolean {
  if (!preflight || !preflight.canImport) return false;
  if (!document.trim() || document !== assessedDocument) return false;
  return utf8ByteSize(document) <= MAX_API_DEFINITION_DOCUMENT_BYTES;
}
