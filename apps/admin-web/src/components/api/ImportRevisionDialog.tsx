import { useMemo, useRef, useState, type ReactNode } from "react";
import type {
  ApiDefinitionService,
  CoreApiDefinition,
  CoreApiDefinitionImportPreflight,
  CoreApiDefinitionRevision,
} from "../../services/apiDefinitionService.ts";
import {
  apiDefinitionIdempotencyKey,
  FIXTURE_IMPORT_SAMPLES,
} from "../../services/apiDefinitionService.ts";
import {
  MAX_API_DEFINITION_DOCUMENT_BYTES,
  canImportRevision,
  formatBytes,
  utf8ByteSize,
  validationLabel,
} from "./apiDefinitionList.ts";
import {
  StatsDeltaLine,
  StatsLine,
  ValidationChip,
} from "./ApiDefinitionChips.tsx";
import {
  Button,
  ConsoleIcon,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  Textarea,
} from "@docfabric/ui";
import { OverlayFocusRestorer } from "../patterns/index.ts";

const ACCEPTED_EXTENSIONS = ".yaml,.yml,.json";

interface ImportRevisionDialogProps {
  definition: CoreApiDefinition;
  service: ApiDefinitionService;
  demo?: boolean;
  onClose: () => void;
  onImported: (revision: CoreApiDefinitionRevision) => void;
}

/**
 * P6-T003 导入入口（原型 cf08eb88ee664609b5e4f7f599868ea5）。
 * 预解析只读；导入追加不可变 Revision，不影响既有 Revision 或 Publication。
 * 原生 `<input type="file">` 是文件选择的必要白名单例外。
 */
export function ImportRevisionDialog({
  definition,
  service,
  demo = false,
  onClose,
  onImported,
}: ImportRevisionDialogProps) {
  const [sourceTab, setSourceTab] = useState<"file" | "paste">("file");
  const [document, setDocument] = useState("");
  const [fileName, setFileName] = useState<string | null>(null);
  const [localError, setLocalError] = useState<string | null>(null);
  const [assessing, setAssessing] = useState(false);
  const [preflight, setPreflight] =
    useState<CoreApiDefinitionImportPreflight | null>(null);
  const [assessedDocument, setAssessedDocument] = useState("");
  const [assessmentError, setAssessmentError] = useState<string | null>(null);
  const [importing, setImporting] = useState(false);
  const [importError, setImportError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const importKeyRef = useRef<string | null>(null);

  const byteSize = useMemo(() => utf8ByteSize(document), [document]);
  const tooLarge = byteSize > MAX_API_DEFINITION_DOCUMENT_BYTES;
  const stale = preflight !== null && document !== assessedDocument;
  const canImport = canImportRevision(preflight, document, assessedDocument);
  const blockingCount = preflight?.blocking ?? 0;

  const resetAssessment = () => {
    setPreflight(null);
    setAssessedDocument("");
    setAssessmentError(null);
    setImportError(null);
    importKeyRef.current = null;
  };

  const setContent = (next: string, name: string | null) => {
    setDocument(next);
    setFileName(name);
    setLocalError(null);
    resetAssessment();
  };

  const readFile = async (file: File | undefined) => {
    if (!file) return;
    if (file.size > MAX_API_DEFINITION_DOCUMENT_BYTES) {
      setLocalError(
        `文件 ${formatBytes(file.size)} 超过 8 MiB 上限，无法预解析。`,
      );
      setPreflight(null);
      setDocument("");
      setFileName(file.name);
      return;
    }
    try {
      const text = await file.text();
      setContent(text, file.name);
    } catch (err) {
      setLocalError((err as Error).message);
    }
  };

  const runPreflight = async () => {
    if (!document.trim() || tooLarge || assessing) return;
    setAssessing(true);
    setAssessmentError(null);
    setImportError(null);
    try {
      const result = await service.preflightApiDefinitionRevision(
        definition.apiDefinitionId,
        document,
      );
      setPreflight(result);
      setAssessedDocument(document);
      importKeyRef.current = null;
    } catch (err) {
      setPreflight(null);
      setAssessedDocument("");
      setAssessmentError((err as Error).message);
    } finally {
      setAssessing(false);
    }
  };

  const runImport = async () => {
    if (!preflight || !canImport || importing) return;
    setImporting(true);
    setImportError(null);
    const key =
      importKeyRef.current ?? apiDefinitionIdempotencyKey("apidefimport");
    importKeyRef.current = key;
    try {
      const revision = await service.importApiDefinitionRevision(
        definition.apiDefinitionId,
        document,
        key,
      );
      onImported(revision);
    } catch (err) {
      setImportError((err as Error).message);
    } finally {
      setImporting(false);
    }
  };

  return (
    <Dialog open onOpenChange={(nextOpen) => !nextOpen && onClose()}>
      <OverlayFocusRestorer />
      <DialogContent
        aria-label="导入 API 定义新修订"
        aria-describedby={undefined}
        className="flex max-h-[90vh] max-w-3xl flex-col gap-0 overflow-hidden p-0"
      >
        <DialogHeader className="flex-row items-start gap-3 space-y-0 border-b border-border px-5 py-4 text-left">
          <span className="mt-0.5 inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-accent text-primary">
            <ConsoleIcon name="upload" size={18} />
          </span>
          <div className="min-w-0 flex-1">
            <DialogTitle className="text-sm">导入 API 定义新修订</DialogTitle>
            <DialogDescription className="mt-1 text-[11px]">
              为 {definition.name}（{definition.slug}
              ）产生一个不可变快照。预解析不写入；
              导入不会改变既有修订，也不会改变当前激活 Publication。
            </DialogDescription>
          </div>
        </DialogHeader>

        <div
          tabIndex={0}
          aria-label="导入步骤内容"
          className="flex-1 space-y-4 overflow-auto p-5 focus-visible:outline-2 focus-visible:outline-ring focus-visible:outline-offset-[-2px]"
        >
          <section className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <h3 className="flex items-center gap-2 text-xs font-semibold text-foreground">
                <StepBadge step={1} />
                契约文件来源
              </h3>
              <div className="inline-flex rounded-lg border border-border bg-muted/40 p-0.5 text-[11px]">
                <Button
                  type="button"
                  size="xs"
                  variant={sourceTab === "file" ? "secondary" : "ghost"}
                  aria-pressed={sourceTab === "file"}
                  onClick={() => setSourceTab("file")}
                >
                  上传文件
                </Button>
                <Button
                  type="button"
                  size="xs"
                  variant={sourceTab === "paste" ? "secondary" : "ghost"}
                  aria-pressed={sourceTab === "paste"}
                  onClick={() => setSourceTab("paste")}
                >
                  粘贴内容
                </Button>
              </div>
            </div>

            {demo && (
              <div className="flex flex-wrap items-center gap-1 text-[10px]">
                <span className="text-muted-foreground">演示样例：</span>
                {FIXTURE_IMPORT_SAMPLES.map((sample) => (
                  <Button
                    key={sample.key}
                    type="button"
                    size="xs"
                    variant="outline"
                    onClick={() => {
                      setSourceTab("paste");
                      setContent(sample.document, null);
                    }}
                  >
                    {sample.label}
                  </Button>
                ))}
              </div>
            )}

            {sourceTab === "file" ? (
              <div className="rounded-lg border border-dashed border-border bg-muted/40 px-4 py-5 text-center">
                <input
                  ref={fileInputRef}
                  type="file"
                  accept={ACCEPTED_EXTENSIONS}
                  className="sr-only"
                  aria-label="选择 OpenAPI 文件"
                  onChange={(event) => void readFile(event.target.files?.[0])}
                />
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => fileInputRef.current?.click()}
                >
                  选择 .yaml / .yml / .json 文件
                </Button>
                {fileName && (
                  <div className="mt-2 text-[11px] text-muted-foreground">
                    已读取 {fileName} · {formatBytes(byteSize)}
                  </div>
                )}
                <p className="mt-1 text-[10px] text-muted-foreground">
                  上限 8 MiB；文件不会自动上传，需先预解析确认。
                </p>
              </div>
            ) : (
              <Textarea
                aria-label="OpenAPI 文档内容"
                value={document}
                onChange={(event) => setContent(event.target.value, null)}
                rows={10}
                placeholder="粘贴 OpenAPI 3.0/3.1 YAML 或 JSON 文档"
                className="font-mono text-[11px]"
              />
            )}

            <div className="flex flex-wrap items-center gap-2 text-[11px]">
              <Button
                type="button"
                size="sm"
                disabled={!document.trim() || tooLarge || assessing}
                onClick={() => void runPreflight()}
              >
                {assessing ? "正在预解析…" : "预解析并验证"}
              </Button>
              <span className="text-muted-foreground">
                当前 {formatBytes(byteSize)} / 上限 8 MiB
              </span>
              {stale && (
                <span className="text-warning-surface-foreground">
                  文档已修改，请重新预解析。
                </span>
              )}
            </div>
            {tooLarge && (
              <p role="alert" className="text-[11px] text-destructive">
                文档超过 8 MiB 上限，无法预解析或导入。
              </p>
            )}
            {localError && (
              <p role="alert" className="text-[11px] text-destructive">
                {localError}
              </p>
            )}
            {assessmentError && (
              <p
                role="alert"
                className="rounded-lg border border-destructive-border bg-destructive-surface px-3 py-2 text-[11px] text-destructive-surface-foreground"
              >
                预解析失败：{assessmentError}
              </p>
            )}
          </section>

          {preflight && (
            <section className="space-y-3" aria-label="预解析结果与差异评估">
              <h3 className="flex items-center gap-2 text-xs font-semibold text-foreground">
                <StepBadge step={2} />
                预解析结果与差异评估
              </h3>
              <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-4">
                <AssessmentCard label="API 语义版本">
                  <div className="font-mono text-foreground">
                    {preflight.apiVersion ?? "未识别"}
                  </div>
                  {preflight.comparison.baseApiVersion && (
                    <div className="mt-0.5 text-[10px] text-muted-foreground">
                      原为 {preflight.comparison.baseApiVersion}
                    </div>
                  )}
                </AssessmentCard>
                <AssessmentCard label="接口规模">
                  {preflight.stats ? (
                    <StatsLine stats={preflight.stats} />
                  ) : (
                    <span className="text-muted-foreground">未识别</span>
                  )}
                  {preflight.comparison.statsDelta && (
                    <div className="mt-1 text-[10px] text-muted-foreground">
                      较基线{" "}
                      <StatsDeltaLine stats={preflight.comparison.statsDelta} />
                    </div>
                  )}
                </AssessmentCard>
                <AssessmentCard label="语法验证">
                  <ValidationChip
                    state={preflight.validation.state}
                    validation={preflight.validation}
                  />
                  <div className="mt-1 text-[10px] text-muted-foreground">
                    {preflight.validation.errorCount} 错误 ·{" "}
                    {preflight.validation.warningCount} 告警 ·{" "}
                    {preflight.validation.suggestionCount} 建议
                  </div>
                </AssessmentCard>
                <AssessmentCard label="目标生成快照">
                  <div className="font-mono text-foreground">
                    定义修订 #{preflight.nextRevision}
                  </div>
                  <div className="mt-0.5 text-[10px] text-muted-foreground">
                    独立不可变版本
                  </div>
                  {preflight.comparison.baseRevision !== null && (
                    <div className="mt-0.5 text-[10px] text-muted-foreground">
                      基线修订 #{preflight.comparison.baseRevision}
                    </div>
                  )}
                </AssessmentCard>
              </div>

              {blockingCount > 0 ? (
                <div
                  role="alert"
                  className="rounded-lg border border-destructive-border bg-destructive-surface px-3 py-2 text-[11px] text-destructive-surface-foreground"
                >
                  存在 {blockingCount}{" "}
                  项阻塞错误，不能生成可用快照。修正文档后重新预解析；
                  具有阻塞性错误的文档不会被导入。
                </div>
              ) : (
                <div className="rounded-lg border border-info-border bg-info-surface px-3 py-2 text-[11px] text-info-surface-foreground">
                  导入将创建定义修订 #{preflight.nextRevision}
                  ；既有修订与当前激活 Publication 保持不变。
                  {validationLabel(preflight.validation.state)}文档
                  {preflight.canImport ? "可导入" : "不可导入"}
                  {preflight.validation.state === "invalid"
                    ? "，但会保留为不可用于发布的 invalid 历史修订"
                    : ""}
                  。
                </div>
              )}

              <DiagnosticsList validation={preflight.validation} />
            </section>
          )}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border bg-muted/40 px-5 py-3">
          <span className="text-[10px] text-muted-foreground">
            不可变快照机制：取消或关闭不会写入修订；预解析本身不写入。
          </span>
          <div className="flex items-center gap-2">
            {importError && (
              <span role="alert" className="text-[11px] text-destructive">
                {importError}
              </span>
            )}
            <Button type="button" variant="outline" onClick={onClose}>
              取消
            </Button>
            <Button
              type="button"
              loading={importing}
              disabled={!canImport || importing}
              onClick={() => void runImport()}
            >
              {importing
                ? "正在导入…"
                : preflight
                  ? `导入为新修订 #${preflight.nextRevision}`
                  : "先预解析"}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function StepBadge({ step }: { step: number }) {
  return (
    <span
      aria-hidden="true"
      className="inline-flex h-5 w-5 items-center justify-center rounded-full bg-primary text-[10px] font-semibold text-primary-foreground"
    >
      {step}
    </span>
  );
}

function AssessmentCard({
  label,
  children,
}: {
  label: string;
  children: ReactNode;
}) {
  return (
    <div className="rounded-lg border border-border bg-muted/40 px-3 py-2">
      <div className="text-[10px] tracking-wide uppercase text-muted-foreground">
        {label}
      </div>
      <div className="mt-1 text-xs">{children}</div>
    </div>
  );
}

function DiagnosticsList({
  validation,
}: {
  validation: CoreApiDefinitionImportPreflight["validation"];
}) {
  if (!validation.diagnostics.length)
    return <p className="text-[11px] text-muted-foreground">无诊断信息。</p>;
  return (
    <div className="overflow-hidden rounded-lg border border-border">
      <table className="w-full text-[11px]">
        <thead className="bg-muted/60 text-muted-foreground">
          <tr>
            <th className="px-3 py-2 text-left font-medium">级别</th>
            <th className="px-3 py-2 text-left font-medium">位置</th>
            <th className="px-3 py-2 text-left font-medium">消息</th>
            <th className="px-3 py-2 text-left font-medium">阻塞</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-border">
          {validation.diagnostics.map((diagnostic, index) => (
            <tr key={`${diagnostic.path}-${index}`}>
              <td className="px-3 py-1.5">
                <DiagnosticSeverity severity={diagnostic.severity} />
              </td>
              <td className="px-3 py-1.5 font-mono text-muted-foreground">
                {diagnostic.path}
                {diagnostic.line
                  ? ` · ${diagnostic.line}:${diagnostic.column ?? 1}`
                  : ""}
              </td>
              <td className="px-3 py-1.5 text-secondary-foreground">
                {diagnostic.message}
              </td>
              <td className="px-3 py-1.5 text-muted-foreground">
                {diagnostic.blocking ? "是" : "否"}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function DiagnosticSeverity({
  severity,
}: {
  severity: "error" | "warning" | "suggestion";
}) {
  const labels = { error: "错误", warning: "告警", suggestion: "建议" };
  const styles = {
    error:
      "border-destructive-border bg-destructive-surface text-destructive-surface-foreground",
    warning:
      "border-warning-border bg-warning-surface text-warning-surface-foreground",
    suggestion: "border-primary/30 bg-accent text-primary",
  };
  return (
    <span
      className={`inline-flex rounded border px-1.5 py-0.5 text-[10px] font-medium ${styles[severity]}`}
    >
      {labels[severity]}
    </span>
  );
}
