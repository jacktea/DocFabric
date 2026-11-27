import type {
  AiAskFinishReason,
  AiCitation,
} from "../../services/aiService.ts";
import { buildEditorHash } from "../spaces/structureActions.ts";

export const ADMIN_QA_MAX_ROUNDS = 5;
export const ADMIN_QA_MAX_QUERY_CHARS = 1000;

export interface ProjectKnowledgeMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
  citations?: AiCitation[];
  finishReason?: AiAskFinishReason;
  error?: {
    status?: number;
    code?: string;
    message: string;
    retryAfterSeconds?: number;
  };
}

export function adminQaStorageKey(projectId: string): string {
  return `docfabric:admin:qa:v1:${projectId || "default"}`;
}

export function trimAdminQaMessages(
  messages: readonly ProjectKnowledgeMessage[],
): ProjectKnowledgeMessage[] {
  const maxMessages = ADMIN_QA_MAX_ROUNDS * 2;
  const cleaned = messages.filter(
    (item) =>
      item &&
      (item.role === "user" || item.role === "assistant") &&
      typeof item.id === "string" &&
      typeof item.content === "string",
  );
  if (cleaned.length <= maxMessages) return [...cleaned];
  return cleaned.slice(cleaned.length - maxMessages);
}

export function loadAdminQaSession(
  projectId: string,
): ProjectKnowledgeMessage[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = window.sessionStorage.getItem(adminQaStorageKey(projectId));
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed)
      ? trimAdminQaMessages(parsed as ProjectKnowledgeMessage[])
      : [];
  } catch {
    return [];
  }
}

export function saveAdminQaSession(
  projectId: string,
  messages: readonly ProjectKnowledgeMessage[],
): void {
  if (typeof window === "undefined") return;
  try {
    const trimmed = trimAdminQaMessages(messages);
    if (trimmed.length === 0) {
      window.sessionStorage.removeItem(adminQaStorageKey(projectId));
    } else {
      window.sessionStorage.setItem(
        adminQaStorageKey(projectId),
        JSON.stringify(trimmed),
      );
    }
  } catch {
    // Ignore private-mode storage restrictions.
  }
}

export function adminCitationHref(
  projectId: string,
  citation: AiCitation,
  defaultLocale: string,
  demo: boolean,
): string | undefined {
  if (citation.kind === "document") {
    return `#${buildEditorHash({
      projectId,
      documentId: citation.id,
      locale: defaultLocale || "zh-CN",
      blockId: citation.blockId ?? undefined,
      demo,
    })}`;
  }
  const params = new URLSearchParams();
  if (citation.kind === "faq") {
    params.set("faqId", citation.id);
    if (demo) params.set("demo", "fixture");
    return `#/projects/${encodeURIComponent(projectId)}/faq?${params.toString()}`;
  }
  if (citation.kind === "api_contract") {
    params.set("apiDefinitionId", citation.id);
    if (demo) params.set("demo", "fixture");
    return `#/projects/${encodeURIComponent(projectId)}/api?${params.toString()}`;
  }
  return undefined;
}
