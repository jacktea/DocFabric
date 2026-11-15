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
import { OverlayDialog } from "../common/OverlayDialog.tsx";
import { Icon } from "../common/Icon.tsx";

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
    <OverlayDialog
      label="导入 API 定义新修订"
      onClose={onClose}
      panelClassName="console-palette w-full max-w-3xl max-h-[90vh] bg-white rounded-xl shadow-2xl border border-[var(--console-line)] flex flex-col overflow-hidden"
    >
      <div className="px-5 py-4 border-b border-[var(--console-line)] flex items-start gap-3">
        <span className="mt-0.5 inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-[var(--console-selected)] text-[var(--console-accent)]">
          <Icon name="upload" size={18} />
        </span>
        <div className="min-w-0 flex-1">
          <h2 className="text-sm font-semibold text-[var(--console-ink)]">
            导入 API 定义新修订
          </h2>
          <p className="text-[11px] text-[var(--console-muted)] mt-1">
            为 {definition.name}（{definition.slug}
            ）产生一个不可变快照。预解析不写入；
            导入不会改变既有修订，也不会改变当前激活 Publication。
          </p>
        </div>
        <button
          type="button"
          className="console-button h-9 w-9 min-h-0 px-0"
          aria-label="关闭导入对话框"
          onClick={onClose}
        >
          <Icon name="close" size={16} />
        </button>
      </div>

      <div className="flex-1 overflow-auto p-5 space-y-4">
        <section className="space-y-2">
          <div className="flex items-center justify-between gap-2">
            <h3 className="flex items-center gap-2 text-xs font-semibold text-[var(--console-ink)]">
              <span className="inline-flex h-5 w-5 items-center justify-center rounded-full bg-[var(--console-accent)] text-[10px] font-semibold text-white">
                1
              </span>
              契约文件来源
            </h3>
            <div className="inline-flex rounded-lg border border-[var(--console-line)] bg-[var(--console-canvas)] p-0.5 text-[11px]">
              <button
                type="button"
                aria-pressed={sourceTab === "file"}
                className={`px-2.5 py-1 rounded-md ${
                  sourceTab === "file"
                    ? "bg-white text-[var(--console-ink)] shadow-sm border border-[var(--console-line)]"
                    : "text-[var(--console-muted)]"
                }`}
                onClick={() => setSourceTab("file")}
              >
                上传文件
              </button>
              <button
                type="button"
                aria-pressed={sourceTab === "paste"}
                className={`px-2.5 py-1 rounded-md ${
                  sourceTab === "paste"
                    ? "bg-white text-[var(--console-ink)] shadow-sm border border-[var(--console-line)]"
                    : "text-[var(--console-muted)]"
                }`}
                onClick={() => setSourceTab("paste")}
              >
                粘贴内容
              </button>
            </div>
          </div>

          {demo && (
            <div className="flex flex-wrap items-center gap-1 text-[10px]">
              <span className="text-[var(--console-muted)]">演示样例：</span>
              {FIXTURE_IMPORT_SAMPLES.map((sample) => (
                <button
                  key={sample.key}
                  type="button"
                  className="rounded border border-[var(--console-line)] bg-white px-1.5 py-0.5 text-[var(--console-muted)] hover:border-brand-300"
                  onClick={() => {
                    setSourceTab("paste");
                    setContent(sample.document, null);
                  }}
                >
                  {sample.label}
                </button>
              ))}
            </div>
          )}

          {sourceTab === "file" ? (
            <div className="rounded-lg border border-dashed border-[var(--console-control-line)] bg-[var(--console-canvas)] px-4 py-5 text-center">
              <input
                ref={fileInputRef}
                type="file"
                accept={ACCEPTED_EXTENSIONS}
                className="sr-only"
                aria-label="选择 OpenAPI 文件"
                onChange={(event) => void readFile(event.target.files?.[0])}
              />
              <button
                type="button"
                className="console-button text-xs"
                onClick={() => fileInputRef.current?.click()}
              >
                选择 .yaml / .yml / .json 文件
              </button>
              {fileName && (
                <div className="mt-2 text-[11px] text-[var(--console-muted)]">
                  已读取 {fileName} · {formatBytes(byteSize)}
                </div>
              )}
              <p className="text-[10px] text-[var(--console-muted)] mt-1">
                上限 8 MiB；文件不会自动上传，需先预解析确认。
              </p>
            </div>
          ) : (
            <textarea
              aria-label="OpenAPI 文档内容"
              value={document}
              onChange={(event) => setContent(event.target.value, null)}
              rows={10}
              placeholder="粘贴 OpenAPI 3.0/3.1 YAML 或 JSON 文档"
              className="console-input w-full p-3 font-mono text-[11px]"
            />
          )}

          <div className="flex flex-wrap items-center gap-2 text-[11px]">
            <button
              type="button"
              disabled={!document.trim() || tooLarge || assessing}
              className="console-button console-button-primary text-xs disabled:opacity-50"
              onClick={() => void runPreflight()}
            >
              {assessing ? "正在预解析…" : "预解析并验证"}
            </button>
            <span className="text-[var(--console-muted)]">
              当前 {formatBytes(byteSize)} / 上限 8 MiB
            </span>
            {stale && (
              <span className="text-amber-700">文档已修改，请重新预解析。</span>
            )}
          </div>
          {tooLarge && (
            <p role="alert" className="text-[11px] text-rose-700">
              文档超过 8 MiB 上限，无法预解析或导入。
            </p>
          )}
          {localError && (
            <p role="alert" className="text-[11px] text-rose-700">
              {localError}
            </p>
          )}
          {assessmentError && (
            <p
              role="alert"
              className="text-[11px] text-rose-700 bg-rose-50 border border-rose-200 rounded-lg px-3 py-2"
            >
              预解析失败：{assessmentError}
            </p>
          )}
        </section>

        {preflight && (
          <section className="space-y-3" aria-label="预解析结果与差异评估">
            <h3 className="flex items-center gap-2 text-xs font-semibold text-[var(--console-ink)]">
              <span className="inline-flex h-5 w-5 items-center justify-center rounded-full bg-[var(--console-accent)] text-[10px] font-semibold text-white">
                2
              </span>
              预解析结果与差异评估
            </h3>
            <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-4">
              <AssessmentCard label="API 语义版本">
                <div className="font-mono text-[var(--console-ink)]">
                  {preflight.apiVersion ?? "未识别"}
                </div>
                {preflight.comparison.baseApiVersion && (
                  <div className="text-[10px] text-[var(--console-muted)] mt-0.5">
                    原为 {preflight.comparison.baseApiVersion}
                  </div>
                )}
              </AssessmentCard>
              <AssessmentCard label="接口规模">
                {preflight.stats ? (
                  <StatsLine stats={preflight.stats} />
                ) : (
                  <span className="text-[var(--console-muted)]">未识别</span>
                )}
                {preflight.comparison.statsDelta && (
                  <div className="text-[10px] text-[var(--console-muted)] mt-1">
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
                <div className="text-[10px] text-[var(--console-muted)] mt-1">
                  {preflight.validation.errorCount} 错误 ·{" "}
                  {preflight.validation.warningCount} 告警 ·{" "}
                  {preflight.validation.suggestionCount} 建议
                </div>
              </AssessmentCard>
              <AssessmentCard label="目标生成快照">
                <div className="font-mono text-[var(--console-ink)]">
                  定义修订 #{preflight.nextRevision}
                </div>
                <div className="text-[10px] text-[var(--console-muted)] mt-0.5">
                  独立不可变版本
                </div>
                {preflight.comparison.baseRevision !== null && (
                  <div className="text-[10px] text-[var(--console-muted)] mt-0.5">
                    基线修订 #{preflight.comparison.baseRevision}
                  </div>
                )}
              </AssessmentCard>
            </div>

            {blockingCount > 0 ? (
              <div
                role="alert"
                className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-[11px] text-rose-800"
              >
                存在 {blockingCount}{" "}
                项阻塞错误，不能生成可用快照。修正文档后重新预解析；
                具有阻塞性错误的文档不会被导入。
              </div>
            ) : (
              <div className="rounded-lg border border-[var(--console-selection-line)] bg-[var(--console-selected)] px-3 py-2 text-[11px] text-[var(--console-accent-strong)]">
                导入将创建定义修订 #{preflight.nextRevision}；既有修订与当前激活
                Publication 保持不变。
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

      <div className="px-5 py-3 border-t border-[var(--console-line)] bg-[var(--console-canvas)] flex flex-wrap items-center justify-between gap-2">
        <span className="text-[10px] text-[var(--console-muted)]">
          不可变快照机制：取消或关闭不会写入修订；预解析本身不写入。
        </span>
        <div className="flex items-center gap-2">
          {importError && (
            <span role="alert" className="text-[11px] text-rose-700">
              {importError}
            </span>
          )}
          <button
            type="button"
            className="px-3 py-1.5 rounded-lg border border-[var(--console-line)] bg-white text-xs text-[var(--console-muted)]"
            onClick={onClose}
          >
            取消
          </button>
          <button
            type="button"
            disabled={!canImport || importing}
            className="console-button console-button-primary text-xs disabled:opacity-50"
            onClick={() => void runImport()}
          >
            {importing
              ? "正在导入…"
              : preflight
                ? `导入为新修订 #${preflight.nextRevision}`
                : "先预解析"}
          </button>
        </div>
      </div>
    </OverlayDialog>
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
    <div className="rounded-lg border border-[var(--console-line)] bg-[var(--console-canvas)] px-3 py-2">
      <div className="text-[10px] uppercase tracking-wide text-[var(--console-muted)]">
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
    return (
      <p className="text-[11px] text-[var(--console-muted)]">无诊断信息。</p>
    );
  return (
    <div className="rounded-lg border border-[var(--console-line)] overflow-hidden">
      <table className="w-full text-[11px]">
        <thead className="bg-[var(--console-sidebar)] text-[var(--console-muted)]">
          <tr>
            <th className="text-left font-medium px-3 py-2">级别</th>
            <th className="text-left font-medium px-3 py-2">位置</th>
            <th className="text-left font-medium px-3 py-2">消息</th>
            <th className="text-left font-medium px-3 py-2">阻塞</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-[var(--console-line)]">
          {validation.diagnostics.map((diagnostic, index) => (
            <tr key={`${diagnostic.path}-${index}`}>
              <td className="px-3 py-1.5">
                <DiagnosticSeverity severity={diagnostic.severity} />
              </td>
              <td className="px-3 py-1.5 font-mono text-[var(--console-muted)]">
                {diagnostic.path}
                {diagnostic.line
                  ? ` · ${diagnostic.line}:${diagnostic.column ?? 1}`
                  : ""}
              </td>
              <td className="px-3 py-1.5 text-[var(--console-secondary)]">
                {diagnostic.message}
              </td>
              <td className="px-3 py-1.5 text-[var(--console-muted)]">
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
    error: "bg-rose-50 text-rose-700 border-rose-200",
    warning: "bg-amber-50 text-amber-700 border-amber-200",
    suggestion:
      "bg-[var(--console-selected)] text-[var(--console-accent)] border-[var(--console-selection-line)]",
  };
  return (
    <span
      className={`inline-flex rounded border px-1.5 py-0.5 text-[10px] font-medium ${styles[severity]}`}
    >
      {labels[severity]}
    </span>
  );
}
