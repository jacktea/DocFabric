import type {
  RejectionTemplate,
  UnresolvedAnnotationPolicy,
} from "../../services/projectAdminService.ts";
import { randomId } from "../../utils/randomId.ts";

export const MAX_REJECTION_TEMPLATES = 20;
export const REJECTION_TEMPLATE_TITLE_MAX = 60;
export const REJECTION_TEMPLATE_BODY_MAX = 1000;

export const DEFAULT_REJECTION_TEMPLATES: readonly RejectionTemplate[] = [
  {
    id: "rej_default_factual",
    title: "补充事实与依据",
    body: "请补充关键结论的事实依据与来源，确保引用的数据、接口或行为描述可核验。",
  },
  {
    id: "rej_default_structure",
    title: "调整结构与层级",
    body: "请梳理章节层级与阅读顺序，合并重复内容，并补齐缺失的步骤或前置条件。",
  },
  {
    id: "rej_default_terminology",
    title: "统一术语与表述",
    body: "请统一全文术语、大小写与产品名表述，首次出现时补充必要定义，并与项目既有术语保持一致。",
  },
  {
    id: "rej_default_compliance",
    title: "补充边界与风险说明",
    body: "请补充适用边界、限制条件与风险提示，避免读者误用或遗漏前置条件。",
  },
];

export const UNRESOLVED_POLICY_OPTIONS: readonly {
  value: UnresolvedAnnotationPolicy;
  label: string;
  description: string;
}[] = [
  {
    value: "off",
    label: "关闭（不提示）",
    description: "批准时不检查未解决批注，直接允许批准。",
  },
  {
    value: "warn",
    label: "提示后允许（默认）",
    description:
      "存在未解决批注时弹出确认提示并显示数量，仍可由审阅人确认批准。",
  },
  {
    value: "block",
    label: "阻止批准",
    description:
      "存在未解决批注时服务端强制阻止批准，必须先解决全部未解决批注。",
  },
];

export function unresolvedPolicyLabel(
  policy: UnresolvedAnnotationPolicy | undefined,
): string {
  return (
    UNRESOLVED_POLICY_OPTIONS.find((item) => item.value === policy)?.label ??
    UNRESOLVED_POLICY_OPTIONS[1].label
  );
}

export function createRejectionTemplate(): RejectionTemplate {
  return {
    id: `rej_${
      randomId()
        .replace(/[^A-Za-z0-9_-]/g, "")
        .slice(0, 24) || "item"
    }`,
    title: "",
    body: "",
  };
}

export function defaultRejectionTemplatesForProject(): RejectionTemplate[] {
  return DEFAULT_REJECTION_TEMPLATES.map((item) => ({ ...item }));
}

export interface EditorialSettingsValidationResult {
  ok: boolean;
  error: string | null;
  normalized: RejectionTemplate[];
}

const CORE_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;

export function validateRejectionTemplates(
  templates: readonly RejectionTemplate[],
): EditorialSettingsValidationResult {
  const normalized: RejectionTemplate[] = [];
  const seen = new Set<string>();
  if (templates.length > MAX_REJECTION_TEMPLATES) {
    return {
      ok: false,
      error: `驳回意见模板最多 ${MAX_REJECTION_TEMPLATES} 条，请删除多余条目。`,
      normalized: [],
    };
  }
  for (let index = 0; index < templates.length; index += 1) {
    const item = templates[index];
    const id = (item.id ?? "").trim();
    const title = (item.title ?? "").trim();
    const body = (item.body ?? "").trim();
    if (!CORE_ID_PATTERN.test(id) || seen.has(id)) {
      return {
        ok: false,
        error: `第 ${index + 1} 条模板标识无效或重复，请删除后重新添加。`,
        normalized: [],
      };
    }
    if (title.length < 1 || title.length > REJECTION_TEMPLATE_TITLE_MAX) {
      return {
        ok: false,
        error: `第 ${index + 1} 条模板标题需为 1~${REJECTION_TEMPLATE_TITLE_MAX} 个字符。`,
        normalized: [],
      };
    }
    if (body.length < 1 || body.length > REJECTION_TEMPLATE_BODY_MAX) {
      return {
        ok: false,
        error: `第 ${index + 1} 条模板正文需为 1~${REJECTION_TEMPLATE_BODY_MAX} 个字符。`,
        normalized: [],
      };
    }
    seen.add(id);
    normalized.push({ id, title, body });
  }
  return { ok: true, error: null, normalized };
}

export function resolveRejectionTemplateOptions(
  projectTemplates: readonly RejectionTemplate[] | null | undefined,
): RejectionTemplate[] {
  if (projectTemplates && projectTemplates.length > 0) {
    return projectTemplates.map((item) => ({ ...item }));
  }
  return defaultRejectionTemplatesForProject();
}

export function isEditorialSettingsDirty(
  saved: {
    unresolvedAnnotationPolicy: UnresolvedAnnotationPolicy;
    rejectionTemplates: readonly RejectionTemplate[];
  },
  draft: {
    unresolvedAnnotationPolicy: UnresolvedAnnotationPolicy;
    rejectionTemplates: readonly RejectionTemplate[];
  },
): boolean {
  return (
    saved.unresolvedAnnotationPolicy !== draft.unresolvedAnnotationPolicy ||
    JSON.stringify(saved.rejectionTemplates) !==
      JSON.stringify(draft.rejectionTemplates)
  );
}
