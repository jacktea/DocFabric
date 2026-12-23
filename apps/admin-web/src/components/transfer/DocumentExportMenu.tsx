import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  Alert,
  AlertDescription,
  Button,
  Checkbox,
  ConsoleIcon,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  Input,
  Label,
  toast,
} from "@docfabric/ui";
import { ModalDialog } from "../patterns/index.ts";
import { SelectControl } from "../patterns/SelectControl.tsx";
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
  documentKind?: "kdoc" | "file" | "board";
  locale: string;
  availableLocales?: string[];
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
  documentKind = "kdoc",
  locale,
  availableLocales = [],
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
  const [nativeOpen, setNativeOpen] = useState(false);
  const [nativeSource, setNativeSource] =
    useState<DocumentExportSource>("working_copy");
  const [nativeRevision, setNativeRevision] = useState("");
  const [nativeSingleLocale, setNativeSingleLocale] = useState(locale);
  const [nativeLocales, setNativeLocales] = useState<string[]>([]);
  const [nativeError, setNativeError] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const mountedRef = useRef(true);
  const triggerRef = useRef<HTMLButtonElement | null>(null);

  const localeOptions = useMemo(() => {
    const seen = new Set<string>();
    const list: string[] = [];
    for (const loc of [locale, ...availableLocales]) {
      const trimmed = loc.trim();
      if (trimmed && !seen.has(trimmed)) {
        seen.add(trimmed);
        list.push(trimmed);
      }
    }
    if (list.length === 0) list.push("zh-CN");
    return list;
  }, [locale, availableLocales]);

  const openNativeDialog = () => {
    setNativeSource(source === "revision" ? "revision" : source);
    setNativeRevision(
      revision !== null && revision !== undefined ? String(revision) : "",
    );
    setNativeSingleLocale(locale);
    setNativeLocales([...localeOptions]);
    setNativeError(null);
    setNativeOpen(true);
  };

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

  const isLanguageIndependent =
    documentKind === "file" || documentKind === "board";

  const handleNativeExport = async () => {
    if (busyFormat || disabled) return;
    const finalRevision = Number.parseInt(nativeRevision.trim(), 10);
    if (nativeSource === "revision") {
      if (!Number.isFinite(finalRevision) || finalRevision < 1) {
        setNativeError("请输入有效的历史修订编号（正整数）。");
        return;
      }
    } else if (!isLanguageIndependent && nativeLocales.length === 0) {
      setNativeError("请至少选择一个要导出的语种。");
      return;
    }
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setBusyFormat("native_package");
    setNativeError(null);
    try {
      const hasKnownLocales = availableLocales.length > 0;
      const localesPayload = isLanguageIndependent
        ? null
        : nativeSource === "revision"
          ? null
          : nativeLocales.length === localeOptions.length && !hasKnownLocales
            ? null
            : nativeLocales;
      const result = await service.exportDocumentSync(
        documentId,
        {
          format: "native_package",
          locale: isLanguageIndependent
            ? null
            : nativeSource === "revision"
              ? nativeSingleLocale
              : null,
          locales: localesPayload,
          source: nativeSource,
          revision: nativeSource === "revision" ? finalRevision : null,
        },
        controller.signal,
      );
      if (!mountedRef.current || controller.signal.aborted) return;
      triggerBrowserDownload(result.blob, result.filename);
      if (result.warningCodes.length > 0) {
        const warningSummary = result.warningCodes
          .map(exportWarningLabel)
          .join("；");
        toast.warning(`已导出 DocFabric 原生包：${result.filename}`, {
          description: `存在提示项：${warningSummary}`,
        });
      } else {
        toast.success(`已导出 DocFabric 原生包：${result.filename}`);
      }
      setNativeOpen(false);
    } catch (err) {
      if (controller.signal.aborted) return;
      const msg =
        err instanceof Error
          ? err.message
          : "导出 DocFabric 原生包失败，请稍后重试。";
      setNativeError(msg);
      toast.error(msg);
    } finally {
      if (mountedRef.current) {
        setBusyFormat(null);
      }
    }
  };

  const scopeHint = isLanguageIndependent
    ? documentKind === "file"
      ? "导出文件原生包（.dfpkg）"
      : "导出独立画板原生包（.dfpkg）"
    : source === "revision" && revision !== null
      ? `导出修订 #${revision}（${locale}）`
      : source === "approved"
        ? `导出已批准修订（${locale}）`
        : `导出当前草稿（${locale}）`;

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            ref={triggerRef}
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
          {!isLanguageIndependent && (
            <>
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
              <DropdownMenuSeparator />
            </>
          )}
          <DropdownMenuItem
            data-testid={`${testId}-native`}
            onSelect={() => openNativeDialog()}
          >
            <ConsoleIcon name="archive" size={14} />
            <span>导出为 DocFabric 原生包（.dfpkg）</span>
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      {nativeOpen && (
        <ModalDialog
          label="导出为 DocFabric 原生包"
          title="导出为 DocFabric 原生包（.dfpkg）"
          description="按所选语种与内容版本导出无损原生包；归档状态下仍可导出。"
          layout="panel"
          size="lg"
          showCloseButton={busyFormat === null}
          fallbackFocusElement={triggerRef.current}
          onClose={() => {
            if (busyFormat === null) setNativeOpen(false);
          }}
          flushBody
        >
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void handleNativeExport();
            }}
            className="flex min-h-0 flex-1 flex-col overflow-hidden"
            data-testid="document-native-export-form"
          >
            <div className="min-h-0 flex-1 space-y-4 overflow-y-auto overflow-x-hidden px-6 py-5">
              {nativeError && (
                <Alert
                  variant="destructive"
                  role="alert"
                  data-testid="document-native-export-error"
                >
                  <ConsoleIcon name="error" size={16} />
                  <AlertDescription className="text-xs break-words">
                    {nativeError}
                  </AlertDescription>
                </Alert>
              )}

              <div className="space-y-1.5">
                <Label htmlFor="document-native-source">内容版本</Label>
                <SelectControl
                  id="document-native-source"
                  data-testid="document-native-source"
                  value={nativeSource}
                  onChange={(v) => {
                    setNativeSource(v as DocumentExportSource);
                    setNativeError(null);
                  }}
                  disabled={busyFormat !== null}
                  options={[
                    {
                      value: "working_copy",
                      label: isLanguageIndependent
                        ? "当前最新内容"
                        : "当前草稿",
                    },
                    { value: "approved", label: "最新已核准版本" },
                    { value: "revision", label: "历史修订版本" },
                  ]}
                />
              </div>

              {isLanguageIndependent ? (
                <p className="text-xs leading-relaxed text-muted-foreground">
                  {documentKind === "file"
                    ? "文件文档与语言无关，导出仅打包所选单个版本快照，不携带全部历史版本；在其他空间或项目导入后将重置为草稿状态。"
                    : "独立画板与语言无关，导出仅打包当前最新画面或已核准快照，不携带全部历史版本；在其他空间或项目导入后将重置为草稿状态。"}
                </p>
              ) : nativeSource === "revision" ? (
                <div className="grid gap-4 sm:grid-cols-2">
                  <div className="space-y-1.5">
                    <Label htmlFor="document-native-revision">
                      历史修订编号
                    </Label>
                    <Input
                      id="document-native-revision"
                      data-testid="document-native-revision"
                      type="number"
                      min={1}
                      value={nativeRevision}
                      disabled={busyFormat !== null}
                      onChange={(e) => setNativeRevision(e.target.value)}
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="document-native-locale">导出语种</Label>
                    <SelectControl
                      id="document-native-locale"
                      data-testid="document-native-locale"
                      value={nativeSingleLocale}
                      onChange={setNativeSingleLocale}
                      disabled={busyFormat !== null}
                      options={localeOptions.map((loc) => ({
                        value: loc,
                        label: loc,
                      }))}
                    />
                  </div>
                </div>
              ) : (
                <fieldset className="space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <legend className="text-[13px] font-medium text-foreground">
                      导出语种（默认全部）
                    </legend>
                    <div className="flex items-center gap-1.5">
                      <Button
                        type="button"
                        size="xs"
                        variant="ghost"
                        disabled={busyFormat !== null}
                        onClick={() => setNativeLocales([...localeOptions])}
                      >
                        全选
                      </Button>
                      <Button
                        type="button"
                        size="xs"
                        variant="ghost"
                        disabled={busyFormat !== null}
                        onClick={() => setNativeLocales([])}
                      >
                        清空
                      </Button>
                    </div>
                  </div>
                  <ul
                    className="grid gap-2 sm:grid-cols-2"
                    data-testid="document-native-locales"
                  >
                    {localeOptions.map((loc) => {
                      const id = `document-native-locale-${loc}`;
                      return (
                        <li
                          key={loc}
                          className="flex items-center gap-2 rounded-lg border border-border bg-muted/20 px-3 py-2"
                        >
                          <Checkbox
                            id={id}
                            data-testid={`document-native-locale-checkbox-${loc}`}
                            checked={nativeLocales.includes(loc)}
                            disabled={busyFormat !== null}
                            onCheckedChange={(checked) =>
                              setNativeLocales((prev) =>
                                checked
                                  ? [...new Set([...prev, loc])]
                                  : prev.filter((item) => item !== loc),
                              )
                            }
                          />
                          <Label
                            htmlFor={id}
                            className="cursor-pointer text-xs font-medium"
                          >
                            {loc}
                          </Label>
                        </li>
                      );
                    })}
                  </ul>
                  <p className="text-[11px] text-muted-foreground">
                    未选择任何语种时无法导出；默认导出当前文档的全部语种。
                  </p>
                </fieldset>
              )}
              {isLanguageIndependent && nativeSource === "revision" && (
                <div className="space-y-1.5">
                  <Label htmlFor="document-native-revision">版本号</Label>
                  <Input
                    id="document-native-revision"
                    data-testid="document-native-revision"
                    type="number"
                    min={1}
                    value={nativeRevision}
                    disabled={busyFormat !== null}
                    onChange={(e) => setNativeRevision(e.target.value)}
                  />
                </div>
              )}
            </div>
            <div className="flex shrink-0 flex-wrap items-center justify-end gap-2 border-t border-border bg-muted/20 px-6 py-3.5">
              <Button
                type="button"
                variant="outline"
                disabled={busyFormat !== null}
                onClick={() => setNativeOpen(false)}
              >
                取消
              </Button>
              <Button
                type="submit"
                disabled={busyFormat !== null}
                data-testid="document-native-export-submit"
              >
                <ConsoleIcon
                  name={busyFormat === "native_package" ? "sync" : "download"}
                  size={14}
                  className={
                    busyFormat === "native_package" ? "animate-spin" : undefined
                  }
                />
                <span>
                  {busyFormat === "native_package"
                    ? "正在生成原生包…"
                    : "导出原生包"}
                </span>
              </Button>
            </div>
          </form>
        </ModalDialog>
      )}
    </>
  );
};
