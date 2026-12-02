import type {
  AiFaqAudience,
  AiFaqDraftBasis,
  CommitAiFaqDraftItem,
  CommitAiFaqDraftsRequest,
  StagedFaqDraftsPayload,
} from "../../services/aiCrossEntityService.ts";
import { extractPlainParagraphsFromKdoc } from "../../services/aiCrossEntityService.ts";
import type { AiJob } from "../../services/aiService.ts";
import type { Project } from "../../types.ts";

export const MAX_FAQ_SOURCE_DOCUMENTS = 5;
export const MIN_FAQ_ITEMS = 1;
export const MAX_FAQ_ITEMS = 15;
export const DEFAULT_FAQ_ITEMS = 6;
export const MAX_FAQ_GUIDANCE_LENGTH = 500;
export const MAX_FAQ_QUESTION_LENGTH = 300;
export const MAX_FAQ_PARAGRAPHS = 40;
export const MAX_FAQ_PARAGRAPH_LENGTH = 5000;

export const FAQ_AUDIENCE_OPTIONS: readonly AiFaqAudience[] = [
  "Public",
  "Customer",
  "Partner",
  "Internal",
  "Private",
] as const;

export interface FaqDraftGatingInput {
  projectStatus: Project["status"];
  projectRole?: Project["role"];
  organizationAiEnabled?: boolean | null;
  authoringEnabled?: boolean | null;
  writable?: boolean;
  demo?: boolean;
}

/**
 * 严格门控：组织 AI 总开关 + 项目 authoringEnabled + 项目未归档 + 非 viewer + 可写状态。
 */
export function canUseFaqDraftGeneration(input: FaqDraftGatingInput): boolean {
  if (input.projectStatus === "archived") return false;
  if (input.writable === false) return false;
  if (input.projectRole === "viewer") return false;
  if (!input.projectRole && !input.demo) return false;
  return Boolean(input.organizationAiEnabled && input.authoringEnabled);
}

export interface SourceSelectionValidation {
  valid: boolean;
  uniqueIds: string[];
  error: string | null;
}

export function validateSourceDocumentSelection(
  ids: string[],
): SourceSelectionValidation {
  const uniqueIds = Array.from(
    new Set(ids.map((id) => id.trim()).filter(Boolean)),
  );
  if (uniqueIds.length === 0) {
    return {
      valid: false,
      uniqueIds,
      error: "请至少选择 1 篇源文档。",
    };
  }
  if (uniqueIds.length > MAX_FAQ_SOURCE_DOCUMENTS) {
    return {
      valid: false,
      uniqueIds,
      error: `单次最多选择 ${MAX_FAQ_SOURCE_DOCUMENTS} 篇文档（当前已选 ${uniqueIds.length} 篇）。`,
    };
  }
  return { valid: true, uniqueIds, error: null };
}

export interface EditableFaqDraftItem {
  draftKey: string;
  selected: boolean;
  question: string;
  answerText: string;
  answerEdited: boolean;
  originalAnswerKdoc: Record<string, unknown>;
  answerSummary: string;
  categoryIds: string[];
  audience: AiFaqAudience;
  suggestedSourceDocumentIds: string[];
}

export function toEditableFaqDraftItems(
  staged: StagedFaqDraftsPayload,
  fallbackCategoryIds: string[] = [],
  validCategoryIds?: Set<string>,
): EditableFaqDraftItem[] {
  const baseCategories =
    staged.defaultCategoryIds.length > 0
      ? staged.defaultCategoryIds
      : fallbackCategoryIds;
  const filteredBaseCategories = validCategoryIds
    ? baseCategories.filter((id) => validCategoryIds.has(id))
    : baseCategories;

  return staged.items.map((item) => {
    const paragraphs = extractPlainParagraphsFromKdoc(
      item.answerKdoc,
      item.answerSummary,
    );
    return {
      draftKey: item.draftKey,
      selected: true,
      question: item.question,
      answerText: paragraphs.join("\n\n"),
      answerEdited: false,
      originalAnswerKdoc: item.answerKdoc,
      answerSummary: item.answerSummary,
      categoryIds: [...filteredBaseCategories],
      audience: "Public",
      suggestedSourceDocumentIds: [...item.suggestedSourceDocumentIds],
    };
  });
}

export function parseAnswerParagraphs(answerText: string): string[] {
  return answerText
    .split(/\n+/)
    .map((line) => line.trim())
    .filter(Boolean);
}

export interface EditableFaqItemValidation {
  questionError: string | null;
  answerError: string | null;
  valid: boolean;
}

export function validateEditableFaqDraftItem(
  item: EditableFaqDraftItem,
): EditableFaqItemValidation {
  if (!item.selected) {
    return { questionError: null, answerError: null, valid: true };
  }
  const trimmedQ = item.question.trim();
  let questionError: string | null = null;
  if (!trimmedQ) {
    questionError = "问题不能为空";
  } else if (trimmedQ.length > MAX_FAQ_QUESTION_LENGTH) {
    questionError = `问题不能超过 ${MAX_FAQ_QUESTION_LENGTH} 个字符`;
  }

  const paragraphs = parseAnswerParagraphs(item.answerText);
  let answerError: string | null = null;
  if (paragraphs.length === 0) {
    answerError = "答案不能为空";
  } else if (paragraphs.length > MAX_FAQ_PARAGRAPHS) {
    answerError = `答案段落不能超过 ${MAX_FAQ_PARAGRAPHS} 段`;
  } else if (paragraphs.some((p) => p.length > MAX_FAQ_PARAGRAPH_LENGTH)) {
    answerError = `单个答案段落不能超过 ${MAX_FAQ_PARAGRAPH_LENGTH} 个字符`;
  }

  return {
    questionError,
    answerError,
    valid: !questionError && !answerError,
  };
}

export function buildCommitFaqDraftsPayload(
  items: EditableFaqDraftItem[],
  linkSourceDocuments: boolean,
): CommitAiFaqDraftsRequest {
  const selectedItems = items.filter((item) => item.selected);
  const commitItems: CommitAiFaqDraftItem[] = selectedItems.map((item) => {
    const paragraphs = parseAnswerParagraphs(item.answerText);
    const base: CommitAiFaqDraftItem = {
      draftKey: item.draftKey,
      question: item.question.trim(),
      categoryIds: item.categoryIds,
      audience: item.audience,
    };
    if (item.answerEdited) {
      base.answerParagraphs = paragraphs;
    } else {
      base.answerKdoc =
        item.originalAnswerKdoc as CommitAiFaqDraftItem["answerKdoc"];
    }
    return base;
  });

  return {
    items: commitItems,
    linkSourceDocuments,
  };
}

export function isFaqDraftJobReopenable(job: AiJob): boolean {
  return (
    job.jobType === "generate_faq_drafts" &&
    job.status === "succeeded" &&
    job.appliedAt === null
  );
}

export function isFaqDraftJobApplied(job: AiJob): boolean {
  return (
    job.jobType === "generate_faq_drafts" &&
    job.status === "succeeded" &&
    job.appliedAt !== null
  );
}

export function normalizeBasis(value: string): AiFaqDraftBasis {
  return value === "approved_revision" ? "approved_revision" : "working_copy";
}
