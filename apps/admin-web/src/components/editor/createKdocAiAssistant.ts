import type {
  KdocAiAuthoringRequest,
  KdocAiStreamHandlers,
  KdocEditorAiAssistant,
} from "@docfabric/kdoc-editor";
import type {
  AiAuthoringStreamRequest,
  AiAuthoringTargetType,
  AiService,
  OrganizationAiSettings,
  ProjectAiSettings,
} from "../../services/aiService.ts";
import { LOCALE_PRESETS } from "../common/localeCatalog.ts";

export function isOrgEmbeddingReady(
  orgAiSettings?: OrganizationAiSettings | null,
): boolean {
  if (!orgAiSettings || !orgAiSettings.enabled) return false;
  return Boolean(
    orgAiSettings.embedding !== null || orgAiSettings.envEmbeddingConfigured,
  );
}

export interface BuildKdocAiAssistantOptions {
  projectId: string;
  targetType: AiAuthoringTargetType;
  entityId: string;
  locale: string;
  aiService: AiService;
  projectAiSettings: ProjectAiSettings | null;
  orgAiSettings?: OrganizationAiSettings | null;
  writable: boolean;
  previewMode?: boolean;
  disabled?: boolean;
  disabledReason?: string;
}

/**
 * 为 Document 与 FAQ 编辑器构造统一的受控 KdocEditorAiAssistant。
 * 当组织或项目 authoringEnabled=false、只读角色、归档冻结或预览模式时，
 * 返回 undefined（使编辑器保持零 AI UI 变化）。
 */
export function buildKdocAiAssistant(
  opts: BuildKdocAiAssistantOptions,
): KdocEditorAiAssistant | undefined {
  const {
    projectId,
    targetType,
    entityId,
    locale,
    aiService,
    projectAiSettings,
    orgAiSettings,
    writable,
    previewMode = false,
    disabled = false,
    disabledReason,
  } = opts;

  const featureOn = Boolean(
    projectAiSettings?.organizationAiEnabled &&
    projectAiSettings?.authoringEnabled,
  );
  if (!featureOn || !writable || previewMode) {
    return undefined;
  }

  // 当未显式传入 orgAiSettings 时（向后兼容旧调用），保持按 projectAiSettings 判定，
  // 若已读取 orgAiSettings，则要求组织 Embedding 已就绪才点亮「参考项目知识库」。
  const embeddingReady =
    orgAiSettings === undefined ? true : isOrgEmbeddingReady(orgAiSettings);

  return {
    enabled: true,
    disabled,
    disabledReason,
    locale,
    targetLocales: LOCALE_PRESETS,
    knowledgeAssistantEnabled: Boolean(
      projectAiSettings?.knowledgeAssistantEnabled && embeddingReady,
    ),
    stream: (
      request: KdocAiAuthoringRequest,
      handlers: KdocAiStreamHandlers,
      signal: AbortSignal,
    ) =>
      aiService.streamProjectAiAuthoring(
        projectId,
        {
          targetType,
          entityId,
          locale,
          action: request.action,
          scope: request.scope ?? null,
          instruction: request.instruction ?? null,
          selectedText: request.selectedText ?? null,
          selectedKdoc:
            (request.selectedKdoc as
              AiAuthoringStreamRequest["selectedKdoc"] | undefined) ?? null,
          surroundingContext: request.surroundingContext ?? null,
          targetLocale: request.targetLocale ?? null,
          tone: request.tone ?? null,
          useProjectKnowledge: request.useProjectKnowledge ?? false,
        },
        handlers,
        signal,
      ),
  };
}
