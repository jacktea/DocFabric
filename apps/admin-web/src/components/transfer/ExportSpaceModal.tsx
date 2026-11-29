import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  Alert,
  AlertDescription,
  Button,
  ConsoleIcon,
  Input,
  Label,
  RadioGroup,
  RadioGroupItem,
  Switch,
  toast,
} from "@docfabric/ui";
import { ModalDialog } from "../patterns/index.ts";
import { SelectControl } from "../patterns/SelectControl.tsx";
import { AssetPickerModal } from "../assets/AssetPickerModal.tsx";
import type { AssetService } from "../../services/assetService.ts";
import {
  createTransferIdempotencyKey,
  createTransferService,
  emitOpenTransferDrawer,
  emitTransferJobsChanged,
  type PdfOptions,
  type PdfPaperSize,
  type SpaceContentMode,
  type SpaceExportFormat,
  type TransferJob,
  type TransferService,
} from "../../services/transferService.ts";
import type { SpaceTreeNodeItem } from "../../types.ts";
import { nodeLabel } from "../spaces/spaceTreeModel.ts";

export interface ExportSpaceModalProps {
  projectId: string;
  projectName: string;
  spaceId: string;
  spaceName: string;
  defaultLocale: string;
  availableLocales: string[];
  rootNode?: SpaceTreeNodeItem | null;
  demo?: boolean;
  transferService?: TransferService;
  assetService?: AssetService;
  onClose: () => void;
  onSubmitted?: (job: TransferJob) => void;
}

const FORMAT_OPTIONS: readonly {
  value: SpaceExportFormat;
  title: string;
  description: string;
  icon: string;
}[] = [
  {
    value: "pdf",
    title: "整本出版级 PDF 手册 (.pdf)",
    description: "带封面、页眉页脚、章节编号、真实页码目录、书签与跨文档跳转",
    icon: "picture_as_pdf",
  },
  {
    value: "docx_zip",
    title: "Word 文档压缩包 (.zip)",
    description: "按空间目录树对称生成多篇 .docx（含原生命名与 OMML 公式）",
    icon: "article",
  },
  {
    value: "markdown_zip",
    title: "Markdown 压缩包 (.zip)",
    description: "按空间目录树对称生成 .md 文件、相对链接与 assets/ 图片",
    icon: "code",
  },
];

export const ExportSpaceModal: React.FC<ExportSpaceModalProps> = ({
  projectId,
  projectName,
  spaceId,
  spaceName,
  defaultLocale,
  availableLocales,
  rootNode = null,
  demo = false,
  transferService: injectedTransferService,
  assetService,
  onClose,
  onSubmitted,
}) => {
  const transferService = useMemo(
    () => injectedTransferService ?? createTransferService(demo),
    [injectedTransferService, demo],
  );

  const localeOptions = useMemo(() => {
    const seen = new Set<string>();
    const list: string[] = [];
    for (const loc of [defaultLocale, ...availableLocales]) {
      const trimmed = loc.trim();
      if (trimmed && !seen.has(trimmed)) {
        seen.add(trimmed);
        list.push(trimmed);
      }
    }
    if (list.length === 0) {
      list.push("zh-CN");
    }
    return list;
  }, [defaultLocale, availableLocales]);

  const initialTitle = useMemo(() => {
    const raw = rootNode ? nodeLabel(rootNode) : spaceName;
    return raw.trim().slice(0, 120);
  }, [rootNode, spaceName]);

  const initialSubtitle = useMemo(
    () => projectName.trim().slice(0, 200),
    [projectName],
  );

  const [format, setFormat] = useState<SpaceExportFormat>("pdf");
  const [locale, setLocale] = useState<string>(localeOptions[0]);
  const [contentMode, setContentMode] = useState<SpaceContentMode>("approved");

  // PDF 书稿选项（整库默认全开）
  const [paperSize, setPaperSize] = useState<PdfPaperSize>("A4");
  const [includeCover, setIncludeCover] = useState(true);
  const [coverTitle, setCoverTitle] = useState(initialTitle);
  const [coverSubtitle, setCoverSubtitle] = useState(initialSubtitle);
  const [coverLogoAssetId, setCoverLogoAssetId] = useState<string | null>(null);
  const [coverLogoName, setCoverLogoName] = useState<string | null>(null);
  const [includeToc, setIncludeToc] = useState(true);
  const [tocDepth, setTocDepth] = useState<number>(3);
  const [numberSections, setNumberSections] = useState(true);
  const [headerText, setHeaderText] = useState("");
  const [footerText, setFooterText] = useState("");

  const [logoPickerOpen, setLogoPickerOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const idempotencyKeyRef = useRef<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    idempotencyKeyRef.current = null;
  }, [
    format,
    locale,
    contentMode,
    paperSize,
    includeCover,
    coverTitle,
    coverSubtitle,
    coverLogoAssetId,
    includeToc,
    tocDepth,
    numberSections,
    headerText,
    footerText,
  ]);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
    };
  }, []);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    const targetLocale = locale.trim();
    if (!targetLocale) {
      setError("请选择目标导出语言。");
      return;
    }

    setError(null);
    setSubmitting(true);
    idempotencyKeyRef.current ??= createTransferIdempotencyKey("spaceexp");
    const controller = new AbortController();
    abortRef.current = controller;

    const pdfOptions: PdfOptions | null =
      format === "pdf"
        ? {
            paperSize,
            includeCover,
            coverTitle: coverTitle.trim() || null,
            coverSubtitle: coverSubtitle.trim() || null,
            coverLogoAssetId: coverLogoAssetId || null,
            includeToc,
            tocDepth,
            numberSections,
            headerText: headerText.trim() || null,
            footerText: footerText.trim() || null,
          }
        : null;

    try {
      const job = await transferService.createSpaceExportJob(
        spaceId,
        {
          format,
          locale: targetLocale,
          contentMode,
          rootNodeId: rootNode ? rootNode.nodeId : null,
          pdfOptions,
        },
        idempotencyKeyRef.current,
        controller.signal,
      );
      if (controller.signal.aborted) return;
      emitTransferJobsChanged({ projectId, job });
      toast.success("已提交整库导出任务，正在后台生成…");
      onSubmitted?.(job);
      onClose();
      emitOpenTransferDrawer({ projectId, jobId: job.jobId });
    } catch (err) {
      if (controller.signal.aborted) return;
      const status = (err as { status?: number })?.status;
      if (status && status < 500) {
        idempotencyKeyRef.current = null;
      }
      setError(
        err instanceof Error
          ? err.message
          : "提交整库导出任务失败，请稍后重试。",
      );
    } finally {
      setSubmitting(false);
    }
  };

  const scopeLabel = rootNode
    ? `子树「${nodeLabel(rootNode)}」（含子级可见文档）`
    : `整个知识空间「${spaceName}」`;

  return (
    <>
      <ModalDialog
        label={rootNode ? "导出子树" : "导出知识库"}
        title={rootNode ? "导出子树内容" : "导出知识空间"}
        description="按当前账号实时可见权限裁剪导出范围；仅导出一门选定语言，缺失语种或未批准文档将记录为结构化告警。"
        layout="panel"
        size="xl"
        showCloseButton={!submitting}
        onClose={() => {
          if (!submitting) onClose();
        }}
        flushBody
      >
        <form
          onSubmit={(e) => void handleSubmit(e)}
          className="flex min-h-0 flex-1 flex-col overflow-hidden"
          data-testid="export-space-form"
        >
          <div className="min-h-0 flex-1 space-y-5 overflow-y-auto overflow-x-hidden px-6 py-5">
            {error && (
              <Alert
                variant="destructive"
                role="alert"
                data-testid="export-space-error"
              >
                <ConsoleIcon name="error" size={16} />
                <AlertDescription className="text-xs leading-relaxed">
                  {error}
                </AlertDescription>
              </Alert>
            )}

            <div className="rounded-lg border border-border bg-muted/35 px-3.5 py-2.5 text-xs">
              <span className="text-muted-foreground">导出范围：</span>
              <span className="font-medium text-foreground">{scopeLabel}</span>
            </div>

            {/* 格式选择 */}
            <fieldset className="space-y-2.5">
              <Label className="text-[13px] font-medium">导出格式</Label>
              <RadioGroup
                value={format}
                onValueChange={(v) => setFormat(v as SpaceExportFormat)}
                className="grid gap-2.5"
              >
                {FORMAT_OPTIONS.map((opt) => {
                  const id = `export-space-format-${opt.value}`;
                  const selected = format === opt.value;
                  return (
                    <Label
                      key={opt.value}
                      htmlFor={id}
                      className={`flex cursor-pointer items-start gap-3 rounded-lg border p-3 transition-colors ${
                        selected
                          ? "border-primary bg-accent/50"
                          : "border-border bg-card hover:bg-muted/30"
                      }`}
                    >
                      <RadioGroupItem
                        id={id}
                        value={opt.value}
                        disabled={submitting}
                        className="mt-0.5"
                        data-testid={`export-space-format-${opt.value}`}
                      />
                      <div className="min-w-0 flex-1 space-y-0.5">
                        <div className="flex items-center gap-1.5 text-[13px] font-medium text-foreground">
                          <ConsoleIcon
                            name={opt.icon}
                            size={15}
                            className="text-primary"
                          />
                          <span>{opt.title}</span>
                        </div>
                        <p className="text-xs font-normal leading-relaxed text-muted-foreground">
                          {opt.description}
                        </p>
                      </div>
                    </Label>
                  );
                })}
              </RadioGroup>
            </fieldset>

            {/* 单一 Locale 与内容模式 */}
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="export-space-locale">目标语言（单一）</Label>
                <SelectControl
                  id="export-space-locale"
                  data-testid="export-space-locale"
                  value={locale}
                  onChange={setLocale}
                  disabled={submitting}
                  options={localeOptions.map((loc) => ({
                    value: loc,
                    label: loc,
                  }))}
                />
                <p className="text-xs text-muted-foreground">
                  仅导出该语言译文，不回退或混排其他语言。
                </p>
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="export-space-content-mode">内容版本范围</Label>
                <SelectControl
                  id="export-space-content-mode"
                  data-testid="export-space-content-mode"
                  value={contentMode}
                  onChange={(v) => setContentMode(v as SpaceContentMode)}
                  disabled={submitting}
                  options={[
                    {
                      value: "approved",
                      label: "仅已批准修订（跳过草稿与未译）",
                    },
                    {
                      value: "latest_draft",
                      label: "最新草稿内容（含未提审修改）",
                    },
                  ]}
                />
                <p className="text-xs text-muted-foreground">
                  {contentMode === "approved"
                    ? "无已批准修订的文档自动跳过并记入告警。"
                    : "按各文档在目标语言下的最新草稿构建。"}
                </p>
              </div>
            </div>

            {/* PDF 出版书稿参数 */}
            {format === "pdf" && (
              <section
                aria-label="PDF 书稿排版配置"
                data-testid="export-space-pdf-options"
                className="space-y-4 rounded-xl border border-border bg-muted/20 p-4"
              >
                <div className="flex items-center justify-between gap-2">
                  <h3 className="text-[13px] font-semibold text-foreground">
                    PDF 书稿排版配置
                  </h3>
                  <span className="text-xs text-muted-foreground">
                    Typst 离线出版级引擎
                  </span>
                </div>

                <div className="grid gap-4 sm:grid-cols-2">
                  <div className="space-y-1.5">
                    <Label htmlFor="export-pdf-paper-size">纸张尺寸</Label>
                    <SelectControl
                      id="export-pdf-paper-size"
                      data-testid="export-pdf-paper-size"
                      value={paperSize}
                      onChange={(v) => setPaperSize(v as PdfPaperSize)}
                      disabled={submitting}
                      options={[
                        { value: "A4", label: "A4（210 × 297 mm）" },
                        { value: "Letter", label: "US Letter（8.5 × 11 in）" },
                      ]}
                    />
                  </div>

                  <div className="space-y-1.5">
                    <Label htmlFor="export-pdf-toc-depth">目录显示层级</Label>
                    <SelectControl
                      id="export-pdf-toc-depth"
                      data-testid="export-pdf-toc-depth"
                      value={String(tocDepth)}
                      onChange={(v) => setTocDepth(Number(v))}
                      disabled={submitting || !includeToc}
                      options={[
                        { value: "1", label: "1 级目录" },
                        { value: "2", label: "2 级目录" },
                        { value: "3", label: "3 级目录（默认）" },
                        { value: "4", label: "4 级目录" },
                      ]}
                    />
                  </div>
                </div>

                {/* 独立排版开关 */}
                <div className="grid gap-3 sm:grid-cols-3">
                  <div className="flex items-center justify-between gap-2 rounded-lg border border-border bg-surface px-3 py-2">
                    <Label
                      htmlFor="export-pdf-include-cover"
                      className="cursor-pointer text-[13px]"
                    >
                      独立封面页
                    </Label>
                    <Switch
                      id="export-pdf-include-cover"
                      data-testid="export-pdf-include-cover"
                      checked={includeCover}
                      disabled={submitting}
                      onCheckedChange={setIncludeCover}
                    />
                  </div>

                  <div className="flex items-center justify-between gap-2 rounded-lg border border-border bg-surface px-3 py-2">
                    <Label
                      htmlFor="export-pdf-include-toc"
                      className="cursor-pointer text-[13px]"
                    >
                      多级页码目录
                    </Label>
                    <Switch
                      id="export-pdf-include-toc"
                      data-testid="export-pdf-include-toc"
                      checked={includeToc}
                      disabled={submitting}
                      onCheckedChange={setIncludeToc}
                    />
                  </div>

                  <div className="flex items-center justify-between gap-2 rounded-lg border border-border bg-surface px-3 py-2">
                    <Label
                      htmlFor="export-pdf-number-sections"
                      className="cursor-pointer text-[13px]"
                    >
                      章节自动编号
                    </Label>
                    <Switch
                      id="export-pdf-number-sections"
                      data-testid="export-pdf-number-sections"
                      checked={numberSections}
                      disabled={submitting}
                      onCheckedChange={setNumberSections}
                    />
                  </div>
                </div>

                {includeCover && (
                  <div className="grid gap-4 sm:grid-cols-2">
                    <div className="space-y-1.5">
                      <Label htmlFor="export-pdf-cover-title">封面主标题</Label>
                      <Input
                        id="export-pdf-cover-title"
                        data-testid="export-pdf-cover-title"
                        value={coverTitle}
                        maxLength={120}
                        disabled={submitting}
                        placeholder="默认使用空间或子树名称"
                        onChange={(e) => setCoverTitle(e.target.value)}
                      />
                    </div>
                    <div className="space-y-1.5">
                      <Label htmlFor="export-pdf-cover-subtitle">
                        封面副标题
                      </Label>
                      <Input
                        id="export-pdf-cover-subtitle"
                        data-testid="export-pdf-cover-subtitle"
                        value={coverSubtitle}
                        maxLength={200}
                        disabled={submitting}
                        placeholder="默认使用项目名称"
                        onChange={(e) => setCoverSubtitle(e.target.value)}
                      />
                    </div>
                  </div>
                )}

                {includeCover && (
                  <div className="space-y-1.5">
                    <Label>封面 Logo（可选 · 来自项目素材库）</Label>
                    <div className="flex flex-wrap items-center gap-2 rounded-lg border border-border bg-surface px-3 py-2">
                      <ConsoleIcon
                        name="image"
                        size={16}
                        className="text-muted-foreground"
                      />
                      <span
                        className="min-w-0 flex-1 truncate text-[13px] text-foreground"
                        data-testid="export-pdf-logo-summary"
                      >
                        {coverLogoAssetId
                          ? `${coverLogoName ?? "已选素材"} (${coverLogoAssetId})`
                          : "未设置封面 Logo"}
                      </span>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        disabled={submitting}
                        data-testid="export-space-pick-logo-btn"
                        onClick={() => setLogoPickerOpen(true)}
                      >
                        选择素材库 Logo
                      </Button>
                      {coverLogoAssetId && (
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          disabled={submitting}
                          data-testid="export-space-clear-logo-btn"
                          onClick={() => {
                            setCoverLogoAssetId(null);
                            setCoverLogoName(null);
                          }}
                        >
                          清除
                        </Button>
                      )}
                    </div>
                  </div>
                )}

                <div className="grid gap-4 sm:grid-cols-2">
                  <div className="space-y-1.5">
                    <Label htmlFor="export-pdf-header-text">
                      自定义页眉文案（可选）
                    </Label>
                    <Input
                      id="export-pdf-header-text"
                      data-testid="export-pdf-header-text"
                      value={headerText}
                      maxLength={120}
                      disabled={submitting}
                      placeholder="例如：内部技术参考文档"
                      onChange={(e) => setHeaderText(e.target.value)}
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="export-pdf-footer-text">
                      自定义页脚文案（可选）
                    </Label>
                    <Input
                      id="export-pdf-footer-text"
                      data-testid="export-pdf-footer-text"
                      value={footerText}
                      maxLength={120}
                      disabled={submitting}
                      placeholder="例如：© DocFabric（自动附带页码）"
                      onChange={(e) => setFooterText(e.target.value)}
                    />
                  </div>
                </div>
              </section>
            )}
          </div>

          <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-border bg-muted/20 px-6 py-3.5">
            <span className="text-xs text-muted-foreground">
              导出制品存于隔离存储并保留 24 小时，仅发起人与项目管理员可下载。
            </span>
            <div className="flex items-center gap-2">
              <Button
                type="button"
                variant="outline"
                disabled={submitting}
                onClick={onClose}
              >
                取消
              </Button>
              <Button
                type="submit"
                disabled={submitting}
                data-testid="export-space-submit-btn"
              >
                <ConsoleIcon
                  name={submitting ? "sync" : "download"}
                  size={15}
                  className={submitting ? "animate-spin" : undefined}
                />
                <span>{submitting ? "提交任务中…" : "开始导出"}</span>
              </Button>
            </div>
          </div>
        </form>
      </ModalDialog>

      {logoPickerOpen && (
        <AssetPickerModal
          projectId={projectId}
          assetService={assetService}
          mode="image"
          hideAltText
          title="选择 PDF 封面 Logo"
          confirmLabel="设为封面 Logo"
          initialAssetId={coverLogoAssetId ?? undefined}
          demo={demo}
          onSelect={(result) => {
            setCoverLogoAssetId(result.assetId);
            setCoverLogoName(result.assetName);
            setLogoPickerOpen(false);
          }}
          onClose={() => setLogoPickerOpen(false)}
        />
      )}
    </>
  );
};
