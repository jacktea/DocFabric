import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  Button,
  ConsoleIcon,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  toast,
} from "@docfabric/ui";
import {
  createTransferIdempotencyKey,
  emitOpenTransferDrawer,
  emitTransferJobsChanged,
  pollTransferJobUntilSettled,
  triggerBrowserDownload,
  type DocumentExportFormat,
  type DocumentExportSource,
  type TransferService,
} from "../../services/transferService.ts";
import { useConsoleServices } from "../../services/consoleServices.ts";
import { ensureMermaidCacheForScope } from "../../services/mermaidExportCache.ts";
import {
  exportWarningLabel,
  formatTransferFailureReason,
} from "./transferLabels.ts";

export interface DocumentExportMenuProps {
  projectId: string;
  documentId: string;
  documentTitle?: string;
  locale: string;
  source: DocumentExportSource;
  revision?: number | null;
  disabled?: boolean;
  demo?: boolean;
  transferService?: TransferService;
  variant?: "ghost" | "outline";
  size?: "xs" | "sm";
  label?: string;
  testId?: string;
  ariaLabel?: string;
  onOpenTransferDrawer?: (jobId?: string) => void;
}

export const DocumentExportMenu: React.FC<DocumentExportMenuProps> = ({
  projectId,
  documentId,
  documentTitle,
  locale,
  source,
  revision = null,
  disabled = false,
  demo = false,
  transferService: injectedService,
  variant = "ghost",
  size = "xs",
  label = "导出",
  testId = "document-export-menu",
  ariaLabel,
  onOpenTransferDrawer,
}) => {
  const consoleServices = useConsoleServices(demo);
  const service = useMemo(
    () => injectedService ?? consoleServices.transfer,
    [injectedService, consoleServices],
  );
  const [busyFormat, setBusyFormat] = useState<
    DocumentExportFormat | "pdf" | null
  >(null);
  const abortRef = useRef<AbortController | null>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      abortRef.current?.abort();
      abortRef.current = null;
    };
  }, []);

  const openDrawer = (jobId?: string) => {
    if (onOpenTransferDrawer) {
      onOpenTransferDrawer(jobId);
    } else {
      emitOpenTransferDrawer({ projectId, jobId });
    }
  };

  const handleSyncExport = async (format: DocumentExportFormat) => {
    if (busyFormat || disabled) return;
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setBusyFormat(format);
    try {
      if (format === "docx") {
        await ensureMermaidCacheForScope(
          service,
          projectId,
          {
            documentId,
            locale,
            source,
            revision: source === "revision" ? revision : null,
          },
          controller.signal,
        );
      }
      const result = await service.exportDocumentSync(
        documentId,
        {
          format,
          locale,
          source,
          revision: source === "revision" ? revision : null,
        },
        controller.signal,
      );
      if (!mountedRef.current || controller.signal.aborted) return;
      triggerBrowserDownload(result.blob, result.filename);
      const formatLabel = format === "docx" ? "Word (.docx)" : "Markdown";
      if (result.warningCodes.length > 0) {
        const warningSummary = result.warningCodes
          .map(exportWarningLabel)
          .join("；");
        toast.warning(`已导出 ${formatLabel}：${result.filename}`, {
          description: `存在降级或提示项：${warningSummary}`,
        });
      } else {
        toast.success(`已导出 ${formatLabel}：${result.filename}`);
      }
    } catch (err) {
      if (controller.signal.aborted) return;
      const msg =
        err instanceof Error ? err.message : "单篇导出失败，请稍后重试。";
      toast.error(msg);
    } finally {
      if (mountedRef.current) {
        setBusyFormat(null);
      }
    }
  };

  const handlePdfExport = async () => {
    if (busyFormat || disabled) return;
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setBusyFormat("pdf");
    try {
      await ensureMermaidCacheForScope(
        service,
        projectId,
        {
          documentId,
          locale,
          source,
          revision: source === "revision" ? revision : null,
        },
        controller.signal,
      );
      const job = await service.createDocumentExportJob(
        documentId,
        {
          locale,
          source,
          revision: source === "revision" ? revision : null,
          pdfOptions: {
            paperSize: "A4",
            includeCover: false,
            includeToc: false,
            numberSections: false,
          },
        },
        createTransferIdempotencyKey("docpdf"),
        controller.signal,
      );
      if (!mountedRef.current || controller.signal.aborted) return;
      emitTransferJobsChanged({ projectId, job });
      toast.info("已提交单篇 PDF 导出任务，正在生成…", {
        action: {
          label: "查看任务",
          onClick: () => openDrawer(job.jobId),
        },
      });

      const { job: finalJob, timedOut } = await pollTransferJobUntilSettled(
        service,
        job.jobId,
        {
          intervalMs: 1200,
          maxAttempts: 75,
          signal: controller.signal,
          onUpdate: (updated) => {
            emitTransferJobsChanged({ projectId, job: updated });
          },
        },
      );
      if (!mountedRef.current || controller.signal.aborted) return;
      emitTransferJobsChanged({ projectId, job: finalJob });

      if (finalJob.status === "succeeded") {
        const artifact = await service.downloadTransferJobArtifact(
          finalJob.jobId,
          finalJob.artifact?.filename ?? `${documentId}.pdf`,
          controller.signal,
        );
        if (!mountedRef.current || controller.signal.aborted) return;
        triggerBrowserDownload(artifact.blob, artifact.filename);
        if (finalJob.warnings.length > 0) {
          const summary = finalJob.warnings
            .map((w) => exportWarningLabel(w.code))
            .join("；");
          toast.warning(`PDF 已就绪并开始下载：${artifact.filename}`, {
            description: `包含提示项：${summary}`,
          });
        } else {
          toast.success(`PDF 已就绪并开始下载：${artifact.filename}`);
        }
      } else if (finalJob.status === "failed") {
        toast.error(formatTransferFailureReason(finalJob));
      } else if (finalJob.status === "cancelled") {
        toast.info("PDF 导出任务已取消。");
      } else if (finalJob.status === "expired") {
        toast.error("导出制品已超过 24 小时留存期。");
      } else if (timedOut) {
        toast.info("PDF 仍在后台生成中，请前往「导入导出任务」抽屉下载。", {
          action: {
            label: "打开抽屉",
            onClick: () => openDrawer(finalJob.jobId),
          },
        });
      }
    } catch (err) {
      if (controller.signal.aborted) return;
      const msg =
        err instanceof Error ? err.message : "提交 PDF 导出任务失败。";
      toast.error(msg);
    } finally {
      if (mountedRef.current) {
        setBusyFormat(null);
      }
    }
  };

  const scopeHint =
    source === "revision" && revision !== null
      ? `导出修订 #${revision}（${locale}）`
      : source === "approved"
        ? `导出已批准修订（${locale}）`
        : `导出当前草稿（${locale}）`;

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant={variant}
          size={size}
          disabled={disabled || busyFormat !== null}
          data-testid={testId}
          aria-label={
            ariaLabel ??
            (documentTitle ? `导出 ${documentTitle}` : "导出当前文档")
          }
          title={scopeHint}
        >
          <ConsoleIcon
            name={busyFormat ? "sync" : "download"}
            size={14}
            className={busyFormat ? "animate-spin" : undefined}
          />
          <span>{busyFormat ? "导出中…" : label}</span>
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-56">
        <DropdownMenuLabel className="text-[11px] font-normal text-muted-foreground">
          {scopeHint}
        </DropdownMenuLabel>
        <DropdownMenuSeparator />
        <DropdownMenuItem
          data-testid={`${testId}-markdown`}
          onSelect={() => void handleSyncExport("markdown")}
        >
          <ConsoleIcon name="code" size={14} />
          <span>Markdown（.md / 含图 .zip）</span>
        </DropdownMenuItem>
        <DropdownMenuItem
          data-testid={`${testId}-docx`}
          onSelect={() => void handleSyncExport("docx")}
        >
          <ConsoleIcon name="article" size={14} />
          <span>Word 文档（.docx）</span>
        </DropdownMenuItem>
        <DropdownMenuItem
          data-testid={`${testId}-pdf`}
          onSelect={() => void handlePdfExport()}
        >
          <ConsoleIcon name="picture_as_pdf" size={14} />
          <span>PDF 出版文件（.pdf）</span>
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
};
