import { useEffect, useRef, useState } from "react";
import { Button, ConsoleIcon, Input } from "@docfabric/ui";
import { ConfirmAction, FormField } from "../patterns/index.ts";
import { MAX_FAQ_SOURCE_DOCUMENTS } from "../ai/faqDraftGenerationModel.ts";
import type { DocumentItem } from "../../types.ts";
import {
  EditorError,
  HttpEditorService,
} from "../../services/editorService.ts";

interface BulkFailure {
  id: string;
  title: string;
  detail: string;
}

export function DocumentBulkActionBar({
  documents,
  onClearSelection,
  onSettled,
  supported,
  canGenerateFaq = false,
  onGenerateFaq,
}: {
  documents: DocumentItem[];
  onClearSelection: () => void;
  onSettled: (failedIds: string[]) => void;
  supported: boolean;
  canGenerateFaq?: boolean;
  onGenerateFaq?: (
    docs: DocumentItem[],
    triggerEl: HTMLButtonElement | null,
  ) => void;
}) {
  const [open, setOpen] = useState(false);
  const [owner, setOwner] = useState("");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{
    succeeded: number;
    failures: BulkFailure[];
  }>();
  const submitting = useRef(false);
  const opener = useRef<HTMLButtonElement>(null);
  const faqOpener = useRef<HTMLButtonElement>(null);
  const resultRef = useRef<HTMLDivElement>(null);
  const active = useRef(false);
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);

  const updateOwners = async () => {
    if (submitting.current || !owner.trim() || !documents.length) return;
    submitting.current = true;
    setBusy(true);
    const service = new HttpEditorService();
    const failures: BulkFailure[] = [];
    let succeeded = 0;
    try {
      for (const doc of documents) {
        if (!active.current) return;
        try {
          const tagged = await service.getGovernance(doc.id);
          if (!active.current) return;
          await service.updateGovernance(
            doc.id,
            {
              ownerUserId: owner.trim(),
              reviewDate: tagged.value.reviewDate,
              expirationDate: tagged.value.expirationDate,
            },
            tagged.etag,
          );
          succeeded++;
        } catch (error) {
          const problem =
            error instanceof EditorError
              ? (error.problem as {
                  code?: string;
                  detail?: string;
                  errors?: { pointer?: string; code?: string }[];
                } | null)
              : null;
          failures.push({
            id: doc.id,
            title: doc.title,
            detail:
              error instanceof EditorError
                ? [
                    `HTTP ${error.status}`,
                    problem?.code,
                    problem?.detail,
                    ...(problem?.errors ?? []).map((issue) =>
                      [issue.pointer, issue.code].filter(Boolean).join(" "),
                    ),
                  ]
                    .filter(Boolean)
                    .join(" · ")
                : "连接中断，请刷新确认结果后重试。",
          });
          if (error instanceof EditorError && error.status === 401) return;
        }
      }
      if (!active.current) return;
      setResult({ succeeded, failures });
      setOpen(false);
      onSettled(failures.map((failure) => failure.id));
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  };

  return (
    <>
      {documents.length > 0 && (
        <div
          id="bulk-action-bar"
          className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-muted/40 px-4 py-2"
        >
          <p role="status" className="text-sm tabular-nums">
            已选定 {documents.length} 篇文档
          </p>
          <div className="flex flex-wrap items-center gap-2">
            {canGenerateFaq && onGenerateFaq && (
              <Button
                ref={faqOpener}
                variant="default"
                size="sm"
                data-testid="bulk-ai-generate-faq-btn"
                disabled={busy || documents.length > MAX_FAQ_SOURCE_DOCUMENTS}
                title={
                  documents.length > MAX_FAQ_SOURCE_DOCUMENTS
                    ? `单次最多选择 ${MAX_FAQ_SOURCE_DOCUMENTS} 篇文档`
                    : "基于所选文档正文 AI 生成 FAQ 草稿"
                }
                onClick={() => onGenerateFaq(documents, faqOpener.current)}
              >
                <ConsoleIcon name="snippet" size={16} />
                AI 生成 FAQ
              </Button>
            )}
            <Button
              ref={opener}
              variant="outline"
              size="sm"
              disabled={!supported || busy}
              onClick={() => {
                setOwner("");
                setResult(undefined);
                setOpen(true);
              }}
            >
              <ConsoleIcon name="person" size={16} />
              更改负责人
            </Button>
            <Button variant="outline" size="sm" disabled>
              调整受众
            </Button>
            <Button variant="outline" size="sm" disabled>
              归档
            </Button>
            <Button
              variant="ghost"
              size="sm"
              disabled={busy}
              onClick={onClearSelection}
            >
              取消选择
            </Button>
          </div>
          {canGenerateFaq && documents.length > MAX_FAQ_SOURCE_DOCUMENTS && (
            <p
              role="alert"
              data-testid="bulk-ai-faq-limit-hint"
              className="w-full text-xs text-warning-surface-foreground"
            >
              单次最多选择 {MAX_FAQ_SOURCE_DOCUMENTS} 篇文档（当前已选{" "}
              {documents.length} 篇），请取消多余勾选后再生成 FAQ。
            </p>
          )}
          <p className="w-full text-xs text-muted-foreground">
            批量调整受众和归档暂未开放。
          </p>
        </div>
      )}
      {result && (
        <div
          role="status"
          tabIndex={-1}
          ref={resultRef}
          className="space-y-2 border-b border-border px-4 py-3 text-sm"
        >
          <p>
            已更新 {result.succeeded} 篇，失败 {result.failures.length} 篇。
          </p>
          {result.failures.length > 0 && (
            <ul className="list-disc space-y-1 pl-5">
              {result.failures.map((failure) => (
                <li key={failure.id} className="[overflow-wrap:anywhere]">
                  {failure.title} · {failure.detail}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
      <ConfirmAction
        open={open}
        onOpenChange={setOpen}
        title="更改文档负责人"
        description={`逐篇更新已选中的 ${documents.length} 篇文档，保留各自的复审日期和过期日期。`}
        confirmLabel="应用更改"
        confirmVariant="default"
        confirming={busy}
        confirmDisabled={!owner.trim() || documents.length === 0}
        onConfirm={updateOwners}
        onCloseAutoFocus={(event) => {
          const target = opener.current ?? resultRef.current;
          if (target) {
            event.preventDefault();
            target.focus();
          }
        }}
        details={
          <FormField required id="document-bulk-owner" label="项目成员用户 ID">
            {(control) => (
              <Input
                {...control}
                value={owner}
                disabled={busy}
                onChange={(event) => setOwner(event.target.value)}
              />
            )}
          </FormField>
        }
      />
    </>
  );
}
