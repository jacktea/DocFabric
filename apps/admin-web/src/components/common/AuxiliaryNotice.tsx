import { Alert, AlertDescription, AlertTitle, Button } from "@docfabric/ui";

/**
 * Non-blocking, retryable notice for auxiliary data that failed to load while
 * the primary editor/view remains usable. Permission failures never expose
 * resource names or counts; the caller clears sensitive state separately.
 */
export function AuxiliaryNotice({
  title = "部分辅助数据暂不可用",
  message,
  onRetry,
  retryLabel = "重试加载",
}: {
  title?: string;
  message: string;
  onRetry?: () => void;
  retryLabel?: string;
}) {
  return (
    <Alert variant="warning" role="status" className="mb-3">
      <AlertTitle>{title}</AlertTitle>
      <AlertDescription className="flex flex-wrap items-center gap-2">
        <span>{message}</span>
        {onRetry ? (
          <Button type="button" size="xs" variant="outline" onClick={onRetry}>
            {retryLabel}
          </Button>
        ) : null}
      </AlertDescription>
    </Alert>
  );
}
