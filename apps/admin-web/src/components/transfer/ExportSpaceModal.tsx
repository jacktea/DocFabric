import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  Alert,
  AlertDescription,
  Button,
  Checkbox,
  ConsoleIcon,
  Input,
  Label,
  RadioGroup,
  RadioGroupItem,
  Switch,
  toast,
} from "@docfabric/ui";
import { HelpTip, ModalDialog } from "../patterns/index.ts";
import { SelectControl } from "../patterns/SelectControl.tsx";
import { AssetPickerModal } from "../assets/AssetPickerModal.tsx";
import {
  BoundAssetPreview,
  type BoundAssetMeta,
} from "../assets/AssetPreview.tsx";
import type { AssetService } from "../../services/assetService.ts";
import {
  createTransferIdempotencyKey,
  emitOpenTransferDrawer,
  emitTransferJobsChanged,
  type CoverImageMode,
  type EpubOptions,
  type PdfOptions,
  type PdfPaperSize,
  type PdfTemplate,
  type SpaceContentMode,
  type SpaceExportFormat,
  type TransferJob,
  type TransferService,
} from "../../services/transferService.ts";
import { useConsoleServices } from "../../services/consoleServices.ts";
import { ensureMermaidCacheForScope } from "../../services/mermaidExportCache.ts";
import type { SpaceTreeNodeItem } from "../../types.ts";
import { nodeLabel } from "../spaces/spaceTreeModel.ts";

export interface ExportSpaceModalProps {
  projectId: string;
  projectName: string;
  spaceId: string;
  spaceName: string;
  spaceCoverImageAssetId?: string | null;
  defaultLocale: string;
  availableLocales: string[];
  rootNode?: SpaceTreeNodeItem | null;
  demo?: boolean;
  transferService?: TransferService;
  assetService?: AssetService;
  onClose: () => void;
  onSubmitted?: (job: TransferJob) => void;
}

const PDF_TEMPLATE_OPTIONS: readonly {
  value: PdfTemplate;
  title: string;
  description: string;
  defaultAccent: string;
}[] = [
  {
    value: "technical_handbook",
    title: "现代技术手册（默认）",
    description: "左对齐现代封面、思源黑体正文、适合产品文档与研发指南",
    defaultAccent: "#1D4ED8",
  },
  {
    value: "executive_report",
    title: "正式交付报告",
    description: "衬线标题层级与双线封底栏、宽裕留白，适合对外白皮书与方案",
    defaultAccent: "#0F766E",
  },
  {
    value: "compact_print",
    title: "紧凑打印版",
    description: "紧凑字号与页边距、白底细框低墨耗，适合打印装订与参考附录",
    defaultAccent: "#334155",
  },
];

const ACCENT_PRESETS: readonly { value: string; label: string }[] = [
  { value: "", label: "跟随模板默认" },
  { value: "#1D4ED8", label: "钴蓝" },
  { value: "#0F766E", label: "墨青" },
  { value: "#4338CA", label: "靛紫" },
  { value: "#B91C1C", label: "赤红" },
  { value: "#334155", label: "深岩灰" },
];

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
    value: "docx",
    title: "单篇 Word 文档 (.docx)",
    description:
      "将所选范围的全部文档按目录层级合并为单个 .docx 文档（含封面、目录、跨文档跳转、图片与 OMML 公式）",
    icon: "description",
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
  {
    value: "epub",
    title: "EPUB 电子书 (.epub)",
    description:
      "生成标准 EPUB 3 电子书，含分级目录、章节内链、MathML 公式与嵌入图片",
    icon: "menu_book",
  },
  {
    value: "native_package",
    title: "DocFabric 原生包（.dfpkg）",
    description:
      "保留完整文档结构、多语种内容与资源依赖，可在其他知识空间或项目无损还原",
    icon: "archive",
  },
];

export const ExportSpaceModal: React.FC<ExportSpaceModalProps> = ({
  projectId,
  projectName,
  spaceId,
  spaceName,
  spaceCoverImageAssetId = null,
  defaultLocale,
  availableLocales,
  rootNode = null,
  demo = false,
  transferService: injectedTransferService,
  assetService,
  onClose,
  onSubmitted,
}) => {
  const consoleServices = useConsoleServices(demo);
  const transferService = useMemo(
    () => injectedTransferService ?? consoleServices.transfer,
    [injectedTransferService, consoleServices],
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
  const [nativeLocales, setNativeLocales] = useState<string[]>(() => [
    ...localeOptions,
  ]);
  const [contentMode, setContentMode] = useState<SpaceContentMode>("approved");

  // PDF 书稿选项（整库默认全开，默认按文档分页）
  const [pdfTemplate, setPdfTemplate] =
    useState<PdfTemplate>("technical_handbook");
  const [paperSize, setPaperSize] = useState<PdfPaperSize>("A4");
  const [accentColor, setAccentColor] = useState<string>("");
  const [includeCover, setIncludeCover] = useState(true);
  const [coverTitle, setCoverTitle] = useState(initialTitle);
  const [coverSubtitle, setCoverSubtitle] = useState(initialSubtitle);
  const [coverLogoAssetId, setCoverLogoAssetId] = useState<string | null>(null);
  const [coverLogoName, setCoverLogoName] = useState<string | null>(null);
  const [coverImageMode, setCoverImageMode] =
    useState<CoverImageMode>("inherit");
  const [coverImageAssetId, setCoverImageAssetId] = useState<string | null>(
    null,
  );
  const [coverImageName, setCoverImageName] = useState<string | null>(null);
  const [spaceCoverMeta, setSpaceCoverMeta] = useState<{
    meta: BoundAssetMeta | null;
    missing: boolean;
  }>({ meta: null, missing: false });
  const [coverFooterText, setCoverFooterText] = useState("");
  const [includeToc, setIncludeToc] = useState(true);
  const [tocDepth, setTocDepth] = useState<number>(3);
  const [numberSections, setNumberSections] = useState(true);
  const [pageBreakPerDocument, setPageBreakPerDocument] = useState(true);
  const [headerText, setHeaderText] = useState("");
  const [footerText, setFooterText] = useState("");

  const [assetPickerTarget, setAssetPickerTarget] = useState<
    "logo" | "image" | null
  >(null);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const idempotencyKeyRef = useRef<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const initialFocusRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    idempotencyKeyRef.current = null;
  }, [
    format,
    locale,
    nativeLocales,
    contentMode,
    pdfTemplate,
    paperSize,
    accentColor,
    includeCover,
    coverTitle,
    coverSubtitle,
    coverLogoAssetId,
    coverImageMode,
    coverImageAssetId,
    coverFooterText,
    includeToc,
    tocDepth,
    numberSections,
    pageBreakPerDocument,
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
    const isNative = format === "native_package";
    const targetLocale = locale.trim();
    if (isNative) {
      if (nativeLocales.length === 0) {
        setError("请至少选择一个要导出的语种。");
        return;
      }
    } else if (!targetLocale) {
      setError("请选择目标导出语言。");
      return;
    }
    if (
      (format === "pdf" || format === "epub") &&
      includeCover &&
      coverImageMode === "custom" &&
      !coverImageAssetId
    ) {
      setError(
        "已选择手动覆盖封面主图，请先选择一张图片素材，或改回「继承知识空间」/「不使用封面图」。",
      );
      return;
    }

    setError(null);
    setSubmitting(true);
    idempotencyKeyRef.current ??= createTransferIdempotencyKey("spaceexp");
    const controller = new AbortController();
    abortRef.current = controller;

    const resolvedCoverImageMode: CoverImageMode = includeCover
      ? coverImageMode
      : "none";
    const resolvedCoverImageAssetId =
      includeCover && coverImageMode === "custom"
        ? coverImageAssetId || null
        : null;
    const coverFields = {
      includeCover,
      coverTitle: coverTitle.trim() || null,
      coverSubtitle: coverSubtitle.trim() || null,
      coverLogoAssetId: coverLogoAssetId || null,
      coverImageMode: resolvedCoverImageMode,
      coverImageAssetId: resolvedCoverImageAssetId,
      coverFooterText: coverFooterText.trim() || null,
    };

    const pdfOptions: PdfOptions | null =
      format === "pdf"
        ? {
            template: pdfTemplate,
            paperSize,
            ...coverFields,
            includeToc,
            tocDepth,
            numberSections,
            pageBreakPerDocument,
            headerText: headerText.trim() || null,
            footerText: footerText.trim() || null,
            accentColor: accentColor.trim() || null,
          }
        : null;
    const epubOptions: EpubOptions | null =
      format === "epub" ? coverFields : null;

    try {
      if (
        format === "pdf" ||
        format === "docx" ||
        format === "docx_zip" ||
        format === "epub"
      ) {
        await ensureMermaidCacheForScope(
          transferService,
          projectId,
          {
            spaceId,
            rootNodeId: rootNode ? rootNode.nodeId : null,
            locale: targetLocale,
            contentMode,
          },
          controller.signal,
        );
      }
      const job = await transferService.createSpaceExportJob(
        spaceId,
        isNative
          ? {
              format: "native_package",
              locale: null,
              locales: nativeLocales,
              contentMode,
              rootNodeId: rootNode ? rootNode.nodeId : null,
              pdfOptions: null,
            }
          : {
              format,
              locale: targetLocale,
              contentMode,
              rootNodeId: rootNode ? rootNode.nodeId : null,
              pdfOptions,
              ...(format === "epub" ? { epubOptions } : {}),
            },
        idempotencyKeyRef.current,
        controller.signal,
      );
      if (controller.signal.aborted) return;
      emitTransferJobsChanged({ projectId, job });
      toast.success(
        isNative
          ? "已提交 DocFabric 原生包导出任务，正在后台生成…"
          : "已提交整库导出任务，正在后台生成…",
      );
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
        titleAction={
          <HelpTip
            label="查看导出范围说明"
            side="bottom"
            content="按当前账号实时可见权限裁剪导出范围；仅导出一门选定语言，缺失语种或未批准文档将记录为结构化告警。"
          />
        }
        initialFocusRef={initialFocusRef}
        layout="panel"
        size="2xl"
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
                        ref={opt.value === "pdf" ? initialFocusRef : undefined}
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

            {/* Locale 与内容模式 */}
            <div className="grid items-start gap-4 sm:grid-cols-2">
              {format === "native_package" ? (
                <div
                  role="group"
                  aria-labelledby="export-space-native-locales-label"
                  className="space-y-1.5"
                  data-testid="export-space-native-locales"
                >
                  <div className="flex h-6 items-center justify-between gap-2">
                    <span
                      id="export-space-native-locales-label"
                      className="whitespace-nowrap text-[13px] font-medium text-foreground"
                    >
                      导出语种（多选）
                    </span>
                    <div className="flex shrink-0 items-center gap-1">
                      <Button
                        type="button"
                        size="xs"
                        variant="ghost"
                        disabled={submitting}
                        data-testid="export-space-native-locales-all"
                        onClick={() => setNativeLocales([...localeOptions])}
                      >
                        全选
                      </Button>
                      <Button
                        type="button"
                        size="xs"
                        variant="ghost"
                        disabled={submitting}
                        data-testid="export-space-native-locales-clear"
                        onClick={() => setNativeLocales([])}
                      >
                        清空
                      </Button>
                    </div>
                  </div>
                  <ul className="space-y-1.5">
                    {localeOptions.map((loc) => {
                      const id = `export-space-locale-${loc}`;
                      return (
                        <li
                          key={loc}
                          className="flex h-9 items-center gap-2 rounded-lg border border-input bg-surface px-3 shadow-xs"
                        >
                          <Checkbox
                            id={id}
                            data-testid={`export-space-locale-checkbox-${loc}`}
                            checked={nativeLocales.includes(loc)}
                            disabled={submitting}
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
                            className="flex-1 cursor-pointer text-[13px] font-normal"
                          >
                            {loc}
                          </Label>
                        </li>
                      );
                    })}
                  </ul>
                  <p className="text-xs leading-relaxed text-muted-foreground">
                    默认全选；原生包会保留全部所选语种的文档结构与资源依赖。
                  </p>
                </div>
              ) : (
                <div className="space-y-1.5">
                  <div className="flex h-6 items-center">
                    <Label htmlFor="export-space-locale">
                      目标语言（单一）
                    </Label>
                  </div>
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
                  <p className="text-xs leading-relaxed text-muted-foreground">
                    仅导出该语言译文，不回退或混排其他语言。
                  </p>
                </div>
              )}

              <div className="space-y-1.5">
                <div className="flex h-6 items-center">
                  <Label htmlFor="export-space-content-mode">
                    内容版本范围
                  </Label>
                </div>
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
                <p className="text-xs leading-relaxed text-muted-foreground">
                  {contentMode === "approved"
                    ? "无已批准修订的文档自动跳过并记入告警。"
                    : "按各文档在所选语种下的最新草稿构建。"}
                </p>
              </div>
            </div>

            {format === "native_package" ? (
              <Alert data-testid="export-space-native-hint">
                <ConsoleIcon name="info" size={16} />
                <AlertDescription className="text-xs leading-relaxed">
                  包含普通文件或独立画板时将自动生成支持大文件（最高 100
                  MB）流式迁移的新版原生包，保留完整目录树、简介与文档互链；导入目标空间后统一重置为草稿状态，不携带全部历史版本。
                </AlertDescription>
              </Alert>
            ) : (
              <Alert data-testid="export-space-non-kdoc-notice">
                <ConsoleIcon name="info" size={16} />
                <AlertDescription className="text-xs leading-relaxed">
                  导出 PDF、Word、Markdown 或 EPUB
                  时将自动忽略空间内的普通文件与独立画板；任务完成后可在摘要中查看跳过数量。若所选范围内全是非在线文档，系统将提示您改用
                  DocFabric 原生包（.dfpkg）。
                </AlertDescription>
              </Alert>
            )}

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

                <div className="space-y-2">
                  <Label className="text-[13px] font-medium">排版模板</Label>
                  <RadioGroup
                    value={pdfTemplate}
                    onValueChange={(v) => setPdfTemplate(v as PdfTemplate)}
                    className="grid gap-2 sm:grid-cols-3"
                  >
                    {PDF_TEMPLATE_OPTIONS.map((tpl) => {
                      const id = `export-pdf-template-${tpl.value}`;
                      const selected = pdfTemplate === tpl.value;
                      return (
                        <Label
                          key={tpl.value}
                          htmlFor={id}
                          className={`flex cursor-pointer items-start gap-2 rounded-lg border p-2.5 transition-colors ${
                            selected
                              ? "border-primary bg-accent/50"
                              : "border-border bg-surface hover:bg-muted/30"
                          }`}
                        >
                          <RadioGroupItem
                            id={id}
                            value={tpl.value}
                            disabled={submitting}
                            className="mt-0.5"
                            data-testid={`export-pdf-template-${tpl.value}`}
                          />
                          <div className="min-w-0 flex-1 space-y-0.5">
                            <div className="flex items-center gap-1.5 text-xs font-medium text-foreground">
                              <span
                                className="inline-block size-2 shrink-0 rounded-full"
                                style={{ backgroundColor: tpl.defaultAccent }}
                                aria-hidden="true"
                              />
                              <span className="truncate">{tpl.title}</span>
                            </div>
                            <p className="text-[11px] font-normal leading-snug text-muted-foreground">
                              {tpl.description}
                            </p>
                          </div>
                        </Label>
                      );
                    })}
                  </RadioGroup>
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

                {/* 主题强调色 */}
                <div className="space-y-1.5">
                  <Label>主题强调色（可选）</Label>
                  <div
                    className="flex flex-wrap items-center gap-1.5"
                    role="group"
                    aria-label="选择 PDF 主题强调色"
                  >
                    {ACCENT_PRESETS.map((preset) => {
                      const active = accentColor === preset.value;
                      return (
                        <Button
                          key={preset.value || "default"}
                          type="button"
                          variant={active ? "secondary" : "outline"}
                          size="xs"
                          disabled={submitting}
                          aria-pressed={active}
                          data-testid={`export-pdf-accent-${preset.value ? preset.value.slice(1).toLowerCase() : "default"}`}
                          onClick={() => setAccentColor(preset.value)}
                        >
                          {preset.value && (
                            <span
                              className="inline-block size-2.5 rounded-full border border-black/15"
                              style={{ backgroundColor: preset.value }}
                              aria-hidden="true"
                            />
                          )}
                          <span>{preset.label}</span>
                        </Button>
                      );
                    })}
                  </div>
                </div>

                {/* 独立排版开关 */}
                <div className="grid gap-3 sm:grid-cols-2">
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

                  <div className="flex items-center justify-between gap-2 rounded-lg border border-border bg-surface px-3 py-2">
                    <Label
                      htmlFor="export-pdf-page-break"
                      className="cursor-pointer text-[13px]"
                    >
                      新文档独立起页
                    </Label>
                    <Switch
                      id="export-pdf-page-break"
                      data-testid="export-pdf-page-break"
                      checked={pageBreakPerDocument}
                      disabled={submitting}
                      onCheckedChange={setPageBreakPerDocument}
                    />
                  </div>
                </div>

                <div className="grid gap-4 sm:grid-cols-2">
                  <div className="space-y-1.5">
                    <Label htmlFor="export-pdf-header-text">
                      正文页眉文案（可选）
                    </Label>
                    <Input
                      id="export-pdf-header-text"
                      data-testid="export-pdf-header-text"
                      value={headerText}
                      maxLength={120}
                      disabled={submitting}
                      placeholder="留空时默认使用封面主标题"
                      onChange={(e) => setHeaderText(e.target.value)}
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="export-pdf-footer-text">
                      正文页脚文案（可选）
                    </Label>
                    <Input
                      id="export-pdf-footer-text"
                      data-testid="export-pdf-footer-text"
                      value={footerText}
                      maxLength={120}
                      disabled={submitting}
                      placeholder="例如：© AirEdge（右侧自动附带页码）"
                      onChange={(e) => setFooterText(e.target.value)}
                    />
                  </div>
                </div>
              </section>
            )}

            {/* EPUB 电子书封面开关与说明 */}
            {format === "epub" && (
              <section
                aria-label="EPUB 封面配置"
                data-testid="export-space-epub-options"
                className="space-y-4 rounded-xl border border-border bg-muted/20 p-4"
              >
                <div className="flex items-center justify-between gap-2">
                  <h3 className="text-[13px] font-semibold text-foreground">
                    EPUB 电子书封面配置
                  </h3>
                  <span className="text-xs text-muted-foreground">
                    EPUB 3 标准封面与阅读器书架缩略图
                  </span>
                </div>
                <div className="flex items-center justify-between gap-2 rounded-lg border border-border bg-surface px-3 py-2">
                  <div className="space-y-0.5">
                    <Label
                      htmlFor="export-epub-include-cover"
                      className="cursor-pointer text-[13px]"
                    >
                      独立封面页
                    </Label>
                    <p className="text-[11px] text-muted-foreground">
                      开启后将生成电子书封面页，并将封面主图写入 EPUB
                      书架元数据。
                    </p>
                  </div>
                  <Switch
                    id="export-epub-include-cover"
                    data-testid="export-epub-include-cover"
                    checked={includeCover}
                    disabled={submitting}
                    onCheckedChange={setIncludeCover}
                  />
                </div>
              </section>
            )}

            {/* PDF / EPUB 共享封面详情配置（支持继承知识空间封面或手动覆盖） */}
            {(format === "pdf" || format === "epub") && includeCover && (
              <section
                aria-label="封面内容与封面图设置"
                data-testid="export-space-cover-options"
                className="space-y-4 rounded-xl border border-border bg-muted/20 p-4"
              >
                <div className="flex items-center justify-between gap-2">
                  <h3 className="text-[13px] font-semibold text-foreground">
                    封面内容与主图设置
                  </h3>
                  <span className="text-xs text-muted-foreground">
                    {format === "epub"
                      ? "作用于 EPUB 封面页与书架封面"
                      : "作用于 PDF 独立封面页"}
                  </span>
                </div>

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

                {/* 封面主图：继承知识空间 / 手动覆盖 / 不使用 */}
                <div className="space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <Label>封面主图来源</Label>
                    <div
                      className="flex items-center border border-border rounded-md p-0.5 bg-secondary"
                      role="group"
                      aria-label="封面主图来源"
                    >
                      {(
                        [
                          { value: "inherit", label: "继承知识空间" },
                          { value: "custom", label: "手动覆盖" },
                          { value: "none", label: "不使用封面图" },
                        ] as const
                      ).map((modeOpt) => {
                        const active = coverImageMode === modeOpt.value;
                        return (
                          <Button
                            key={modeOpt.value}
                            type="button"
                            size="xs"
                            variant={active ? "secondary" : "ghost"}
                            disabled={submitting}
                            aria-pressed={active}
                            data-testid={`export-cover-image-mode-${modeOpt.value}`}
                            onClick={() => setCoverImageMode(modeOpt.value)}
                            className={`h-6 px-2.5 rounded text-xs transition-colors ${
                              active
                                ? "bg-card text-primary font-semibold shadow-xs"
                                : "text-muted-foreground hover:text-foreground"
                            }`}
                          >
                            {modeOpt.label}
                          </Button>
                        );
                      })}
                    </div>
                  </div>

                  {coverImageMode === "inherit" && (
                    <div
                      className="flex flex-wrap items-center gap-3 rounded-lg border border-border bg-surface px-3 py-2.5"
                      data-testid="export-cover-inherit-panel"
                    >
                      <div className="flex h-20 w-24 shrink-0 items-center justify-center overflow-hidden rounded border border-border bg-muted/40 p-1">
                        {spaceCoverImageAssetId ? (
                          <BoundAssetPreview
                            assetId={spaceCoverImageAssetId}
                            assetService={assetService}
                            demo={demo}
                            variant="thumbnail"
                            alt="知识空间封面预览"
                            imageClassName="h-full w-full object-contain"
                            iconSize={18}
                            onResolved={(meta, missing) =>
                              setSpaceCoverMeta({ meta, missing })
                            }
                            fallback={
                              <ConsoleIcon
                                name={
                                  spaceCoverMeta.missing ? "warning" : "image"
                                }
                                size={18}
                                className={
                                  spaceCoverMeta.missing
                                    ? "text-warning-surface-foreground"
                                    : "text-muted-foreground"
                                }
                              />
                            }
                          />
                        ) : (
                          <ConsoleIcon
                            name="image"
                            size={18}
                            className="text-muted-foreground"
                          />
                        )}
                      </div>
                      <div className="min-w-0 flex-1 space-y-0.5">
                        <p className="truncate text-xs font-medium text-foreground">
                          {spaceCoverImageAssetId
                            ? spaceCoverMeta.missing
                              ? `继承自知识空间 (${spaceCoverImageAssetId} · 原素材不可用)`
                              : `继承自知识空间：${spaceCoverMeta.meta?.name ?? spaceCoverImageAssetId}`
                            : "当前知识空间未设置封面图"}
                        </p>
                        <p className="text-[11px] text-muted-foreground">
                          {spaceCoverImageAssetId
                            ? "导出时将自动使用该知识空间的封面主图；如需临时更换可切换为「手动覆盖」。"
                            : "将生成纯文字封面；可在「空间设置」中配置封面，或切换为「手动覆盖」临时指定。"}
                        </p>
                      </div>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        className="shrink-0"
                        disabled={submitting}
                        data-testid="export-space-pick-cover-image-btn"
                        onClick={() => {
                          setCoverImageMode("custom");
                          setAssetPickerTarget("image");
                        }}
                      >
                        手动覆盖…
                      </Button>
                    </div>
                  )}

                  {coverImageMode === "custom" && (
                    <div
                      className="flex flex-wrap items-center gap-3 rounded-lg border border-border bg-surface px-3 py-2.5"
                      data-testid="export-cover-custom-panel"
                    >
                      <div className="flex h-20 w-24 shrink-0 items-center justify-center overflow-hidden rounded border border-border bg-muted/40 p-1">
                        {coverImageAssetId ? (
                          <BoundAssetPreview
                            assetId={coverImageAssetId}
                            assetService={assetService}
                            demo={demo}
                            variant="thumbnail"
                            alt="自定义封面主图"
                            imageClassName="h-full w-full object-contain"
                            iconSize={18}
                            fallback={
                              <ConsoleIcon
                                name="image"
                                size={18}
                                className="text-muted-foreground"
                              />
                            }
                          />
                        ) : (
                          <ConsoleIcon
                            name="image"
                            size={18}
                            className="text-muted-foreground"
                          />
                        )}
                      </div>
                      <span
                        className="min-w-0 flex-1 truncate text-xs text-foreground"
                        data-testid="export-pdf-cover-image-summary"
                      >
                        {coverImageAssetId
                          ? `${coverImageName ?? "已选封面图"} (${coverImageAssetId})`
                          : "尚未选择封面主图，请从素材库选取"}
                      </span>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        className="shrink-0"
                        disabled={submitting}
                        data-testid="export-space-pick-cover-image-btn"
                        onClick={() => setAssetPickerTarget("image")}
                      >
                        {coverImageAssetId ? "更换封面图" : "选择封面图"}
                      </Button>
                      {coverImageAssetId && (
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          disabled={submitting}
                          data-testid="export-space-clear-cover-image-btn"
                          onClick={() => {
                            setCoverImageAssetId(null);
                            setCoverImageName(null);
                          }}
                        >
                          清除
                        </Button>
                      )}
                    </div>
                  )}

                  {coverImageMode === "none" && (
                    <div
                      className="flex items-center gap-2 rounded-lg border border-border bg-surface px-3 py-2 text-xs text-muted-foreground"
                      data-testid="export-cover-none-panel"
                    >
                      <ConsoleIcon name="image_not_supported" size={16} />
                      <span>本次导出不渲染封面主图，仅保留标题与元信息。</span>
                    </div>
                  )}
                </div>

                <div className="grid items-start gap-4 sm:grid-cols-2">
                  <div className="space-y-1.5">
                    <Label className="h-5">
                      封面 Logo（可选 · 小尺寸品牌徽标）
                    </Label>
                    <div className="flex h-9 items-center gap-2 rounded-lg border border-input bg-surface pl-3 pr-1.5 shadow-xs">
                      <ConsoleIcon
                        name="grade"
                        size={15}
                        className="shrink-0 text-muted-foreground"
                      />
                      <span
                        className={`min-w-0 flex-1 truncate text-[13px] ${
                          coverLogoAssetId
                            ? "text-foreground"
                            : "text-muted-foreground"
                        }`}
                        title={
                          coverLogoAssetId
                            ? `${coverLogoName ?? "已选 Logo"} (${coverLogoAssetId})`
                            : "未设置封面 Logo"
                        }
                        data-testid="export-pdf-logo-summary"
                      >
                        {coverLogoAssetId
                          ? (coverLogoName ?? coverLogoAssetId)
                          : "未设置封面 Logo"}
                      </span>
                      <div className="flex shrink-0 items-center gap-1">
                        {coverLogoAssetId && (
                          <Button
                            type="button"
                            variant="ghost"
                            size="xs"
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
                        <Button
                          type="button"
                          variant="outline"
                          size="xs"
                          disabled={submitting}
                          data-testid="export-space-pick-logo-btn"
                          onClick={() => setAssetPickerTarget("logo")}
                        >
                          {coverLogoAssetId ? "更换" : "选择 Logo"}
                        </Button>
                      </div>
                    </div>
                  </div>

                  <div className="space-y-1.5">
                    <Label htmlFor="export-pdf-cover-footer" className="h-5">
                      封面底部文案（可选）
                    </Label>
                    <Input
                      id="export-pdf-cover-footer"
                      data-testid="export-pdf-cover-footer"
                      value={coverFooterText}
                      maxLength={120}
                      disabled={submitting}
                      placeholder="例如：© 2026 团队名称 · 内部参考"
                      onChange={(e) => setCoverFooterText(e.target.value)}
                    />
                  </div>
                </div>
              </section>
            )}
          </div>

          <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-border bg-muted/20 px-6 py-3.5">
            <HelpTip
              label="查看导出制品说明"
              content="导出制品存于隔离存储并保留 24 小时，仅发起人与项目管理员可下载。"
            />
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

      {assetPickerTarget && (
        <AssetPickerModal
          projectId={projectId}
          assetService={assetService}
          mode="image"
          hideAltText
          title={
            assetPickerTarget === "logo"
              ? `选择 ${format === "epub" ? "EPUB" : "PDF"} 封面 Logo`
              : `选择 ${format === "epub" ? "EPUB" : "PDF"} 封面主图`
          }
          confirmLabel={
            assetPickerTarget === "logo" ? "设为封面 Logo" : "设为封面主图"
          }
          initialAssetId={
            (assetPickerTarget === "logo"
              ? coverLogoAssetId
              : coverImageAssetId) ?? undefined
          }
          demo={demo}
          onSelect={(result) => {
            if (assetPickerTarget === "logo") {
              setCoverLogoAssetId(result.assetId);
              setCoverLogoName(result.assetName);
            } else {
              setCoverImageAssetId(result.assetId);
              setCoverImageName(result.assetName);
            }
            setAssetPickerTarget(null);
          }}
          onClose={() => setAssetPickerTarget(null)}
        />
      )}
    </>
  );
};
