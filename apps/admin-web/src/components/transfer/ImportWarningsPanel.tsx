import React from "react";
import { Alert, AlertDescription, Badge, ConsoleIcon } from "@docfabric/ui";
import type {
  ImportBlockingError,
  ImportImageRef,
  ImportWarning,
} from "../../services/transferService.ts";
import {
  formatImportBlockingError,
  formatTransferByteSize,
  importWarningLabel,
} from "./transferLabels.ts";
import { summarizeImportImages } from "./importWizardModel.ts";

export interface ImportBlockingErrorsBannerProps {
  errors: readonly ImportBlockingError[];
  testId?: string;
}

export const ImportBlockingErrorsBanner: React.FC<
  ImportBlockingErrorsBannerProps
> = ({ errors, testId = "import-blocking-errors" }) => {
  if (errors.length === 0) return null;
  return (
    <Alert variant="destructive" role="alert" data-testid={testId}>
      <ConsoleIcon name="block" size={16} />
      <AlertDescription className="space-y-2 text-xs">
        <p className="font-semibold">
          检测到 {errors.length}{" "}
          项阻断性错误，当前压缩包不可提交，请修正后重新上传：
        </p>
        <ul className="space-y-1.5">
          {errors.map((err, index) => (
            <li
              key={`${err.code}-${index}`}
              className="rounded-md border border-destructive-border/60 bg-destructive-surface/40 px-2.5 py-1.5 break-words"
              data-testid={`${testId}-item-${index}`}
            >
              {formatImportBlockingError(err)}
            </li>
          ))}
        </ul>
      </AlertDescription>
    </Alert>
  );
};

export interface ImportWarningsPanelProps {
  warnings: readonly ImportWarning[];
  images?: readonly ImportImageRef[];
  testId?: string;
  compact?: boolean;
}

export const ImportWarningsPanel: React.FC<ImportWarningsPanelProps> = ({
  warnings,
  images = [],
  testId = "import-warnings-panel",
  compact = false,
}) => {
  const imgSummary = summarizeImportImages(images);
  if (warnings.length === 0 && imgSummary.total === 0) {
    return null;
  }

  return (
    <div className="space-y-3" data-testid={testId}>
      {imgSummary.total > 0 && (
        <div
          data-testid={`${testId}-images`}
          className="rounded-lg border border-border bg-muted/25 px-3.5 py-2.5 text-xs space-y-2"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1.5 font-medium text-foreground">
              <ConsoleIcon name="image" size={14} className="text-primary" />
              <span>检测到图片引用（{imgSummary.total} 张）</span>
            </span>
            <div className="flex flex-wrap items-center gap-1.5">
              {imgSummary.deduplicated > 0 && (
                <Badge variant="secondary" className="text-[11px]">
                  自动去重复用 {imgSummary.deduplicated} 张
                </Badge>
              )}
              {imgSummary.external > 0 && (
                <Badge variant="outline" className="text-[11px]">
                  外链图片 {imgSummary.external} 张
                </Badge>
              )}
            </div>
          </div>
          {!compact && images.length > 0 && (
            <ul
              className="max-h-32 space-y-1 overflow-y-auto border-t border-border/70 pt-2 text-[11px] text-muted-foreground"
              tabIndex={0}
              aria-label="导入图片引用列表"
            >
              {images.map((img, idx) => (
                <li
                  key={`${img.placeholderAssetId}-${idx}`}
                  className="flex flex-wrap items-center justify-between gap-2"
                >
                  <span className="min-w-0 flex-1 truncate font-mono text-foreground/90">
                    {img.sourceRef}
                  </span>
                  <span className="shrink-0">
                    {img.resolvedAssetId
                      ? `复用已有素材 (${img.resolvedAssetId})`
                      : img.kind === "external"
                        ? "外链按开关决定转存/降级"
                        : "提交时上传为新素材"}
                    {img.byteSize !== null
                      ? ` · ${formatTransferByteSize(img.byteSize)}`
                      : ""}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {warnings.length > 0 && (
        <Alert
          variant="warning"
          role="status"
          data-testid={`${testId}-warnings`}
        >
          <ConsoleIcon name="warning" size={16} />
          <AlertDescription className="space-y-2 text-xs">
            <p className="font-semibold">
              结构化降级与处理告警（{warnings.length} 项）：
            </p>
            <ul
              className="max-h-44 space-y-1.5 overflow-y-auto pr-1"
              tabIndex={0}
              aria-label="结构化降级与处理告警列表"
            >
              {warnings.map((w, idx) => (
                <li
                  key={`${w.code}-${idx}`}
                  className="rounded-md border border-warning-border/60 bg-warning-surface/45 px-2.5 py-1.5 space-y-0.5 break-words"
                  data-testid={`${testId}-warning-${w.code}`}
                >
                  <div className="flex flex-wrap items-center gap-1.5 font-medium text-warning-surface-foreground">
                    <span>· {importWarningLabel(w.code)}</span>
                    {w.path && (
                      <span className="rounded bg-background/70 px-1.5 py-0.5 font-mono text-[10px] text-foreground break-all">
                        {w.path}
                      </span>
                    )}
                  </div>
                  {w.message && (
                    <p className="pl-2 text-[11px] text-muted-foreground">
                      {w.message}
                    </p>
                  )}
                </li>
              ))}
            </ul>
          </AlertDescription>
        </Alert>
      )}
    </div>
  );
};
