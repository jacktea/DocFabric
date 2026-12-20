import { useEffect, useMemo, useState } from "react";
import {
  Alert,
  AlertDescription,
  Badge,
  Button,
  ConsoleIcon,
} from "@docfabric/ui";
import { renderKdocHtml, type KDocNode } from "@docfabric/kdoc-renderer";
import "@docfabric/kdoc-renderer/styles.css";
import { AsyncState, HelpTip, ModalDialog } from "../patterns/index.ts";
import { useConsoleServices } from "../../services/consoleServices.ts";
import type {
  DocumentTemplate,
  DocumentTemplateCategoryItem,
  DocumentTemplateService,
} from "../../services/documentTemplateService.ts";
import type { SpaceItem } from "../../types.ts";
import {
  resolveTemplateCategoryLabel,
  templateWarningsSummary,
} from "./templateModels.ts";

export interface TemplatePreviewModalProps {
  projectId: string;
  templateId: string;
  spaces: readonly SpaceItem[];
  categories?: readonly DocumentTemplateCategoryItem[];
  service?: DocumentTemplateService;
  onOpenEditor?: (templateId: string) => void;
  onClose: () => void;
  fallbackFocusElement?: HTMLElement | null;
}

export function TemplatePreviewModal({
  projectId,
  templateId,
  spaces,
  categories,
  service: injectedService,
  onOpenEditor,
  onClose,
  fallbackFocusElement,
}: TemplatePreviewModalProps) {
  const services = useConsoleServices();
  const service = injectedService ?? services.documentTemplate;
  const [state, setState] = useState<{
    loading: boolean;
    template?: DocumentTemplate;
    error?: string;
  }>({ loading: true });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    setState({ loading: true });
    service
      .getTemplate(projectId, templateId, controller.signal)
      .then((tagged) => {
        if (!controller.signal.aborted) {
          setState({ loading: false, template: tagged.value });
        }
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        setState({
          loading: false,
          error: err instanceof Error ? err.message : "无法读取模板详情。",
        });
      });
    return () => controller.abort();
  }, [projectId, templateId, service, attempt]);

  const html = useMemo(() => {
    if (!state.template) return "";
    const content = (state.template.body.content ?? []) as KDocNode[];
    try {
      return renderKdocHtml(content, { emitIds: false });
    } catch {
      return "";
    }
  }, [state.template]);

  const warnings = templateWarningsSummary(state.template?.warnings);
  const spaceName = state.template?.spaceId
    ? (spaces.find((space) => space.id === state.template?.spaceId)?.name ??
      state.template.spaceId)
    : null;

  return (
    <ModalDialog
      label={`模板预览：${state.template?.name ?? templateId}`}
      title={state.template?.name ?? "模板预览"}
      titleAction={
        <HelpTip
          side="bottom"
          content={
            state.template
              ? state.template.description || "查看模板结构与元数据"
              : "查看模板结构与元数据"
          }
        />
      }
      layout="panel"
      size="3xl"
      fallbackFocusElement={fallbackFocusElement}
      onClose={onClose}
      footer={
        <>
          {onOpenEditor && state.template && (
            <Button
              type="button"
              variant="outline"
              onClick={() => {
                onClose();
                onOpenEditor(state.template!.templateId);
              }}
            >
              在独立页打开
            </Button>
          )}
          <Button type="button" onClick={onClose}>
            关闭预览
          </Button>
        </>
      }
    >
      <div className="space-y-4" data-testid="template-preview-modal">
        {state.loading && (
          <AsyncState
            state="loading"
            variant="compact"
            loadingLabel="正在读取模板内容…"
          />
        )}
        {state.error && (
          <AsyncState
            state="error"
            variant="compact"
            error={{ message: state.error, err: state }}
            primaryAction={{
              label: "重试",
              onClick: () => setAttempt((n) => n + 1),
            }}
          />
        )}
        {state.template && (
          <>
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <Badge variant="secondary">
                {state.template.source === "builtin"
                  ? "内置模板"
                  : state.template.source === "space"
                    ? "空间模板"
                    : "项目模板"}
              </Badge>
              <Badge variant="outline">
                {resolveTemplateCategoryLabel(state.template, categories)}
              </Badge>
              <Badge variant="outline">{state.template.locale}</Badge>
              <Badge variant="outline">{state.template.defaultAudience}</Badge>
              {spaceName && <Badge variant="outline">{spaceName}</Badge>}
              {state.template.source === "builtin" && (
                <span className="text-muted-foreground">
                  只读种子模板，可一键建文或克隆为自定义模板
                </span>
              )}
            </div>
            {state.template.titlePattern && (
              <p className="text-xs text-muted-foreground">
                标题模式：{state.template.titlePattern}
              </p>
            )}
            {warnings.length > 0 && (
              <Alert variant="warning" role="status">
                <ConsoleIcon name="warning" size={16} />
                <AlertDescription className="space-y-1 text-xs">
                  {warnings.map((warning, index) => (
                    <p key={`${warning}-${index}`}>{warning}</p>
                  ))}
                </AlertDescription>
              </Alert>
            )}
            <article
              className="rounded-lg border border-border bg-surface px-5 py-4"
              aria-label="模板结构化正文预览"
            >
              {html ? (
                <div
                  className="kdoc-body"
                  dangerouslySetInnerHTML={{ __html: html }}
                />
              ) : (
                <p className="text-sm text-muted-foreground">
                  模板正文为空或暂无可预览内容。
                </p>
              )}
            </article>
          </>
        )}
      </div>
    </ModalDialog>
  );
}
