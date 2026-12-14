import {
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useState,
} from "react";
import { Alert, AlertDescription, Button, ConsoleIcon } from "@docfabric/ui";
import {
  CLI_SOURCE_BUILD_HINT,
  HttpCliDownloadService,
  cliDownloadHref,
  cliFirstRunHint,
  cliInstallHint,
  describeCliPlatform,
  type CliDownload,
  type CliDownloadList,
  type CliDownloadService,
} from "../../services/cliDownloadService.ts";
import { formatBytesLabel } from "../../services/siteDistributionService.ts";
import { viewErrorFrom } from "../common/listStates.ts";
import { AsyncState, Section, StatusBadge } from "../patterns/index.ts";
import { demoServices } from "../../services/demoServices.ts";

export interface CliDownloadPanelProps {
  service?: CliDownloadService;
  demo?: boolean;
  /**
   * `section` renders its own titled Section (API tokens page);
   * `inline` drops the framing for the MCP stdio guidance blocks.
   */
  variant?: "section" | "inline";
  /**
   * `inline` only: once the list loads, the platform rows sit behind a
   * closed native `<details>`. Loading, error and "not bundled" stay
   * expanded so nothing is hidden in those states.
   */
  collapsible?: boolean;
}

function CliDownloadRow({ file }: { file: CliDownload }) {
  return (
    <li className="min-w-0 rounded-lg border border-border bg-surface p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0 space-y-0.5">
          <p className="text-sm font-medium text-foreground">
            {describeCliPlatform(file)}
          </p>
          <code className="block min-w-0 break-all font-mono text-xs text-muted-foreground">
            {file.fileName}
          </code>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <span className="text-xs tabular-nums text-muted-foreground">
            {formatBytesLabel(file.size)}
          </span>
          <Button asChild size="sm" variant="outline">
            <a
              href={cliDownloadHref(file)}
              download={file.fileName}
              data-testid="cli-download-link"
              aria-label={`下载 ${describeCliPlatform(file)} 的 docfabric CLI`}
            >
              <ConsoleIcon name="download" size={14} />
              下载
            </a>
          </Button>
        </div>
      </div>
      <p className="mt-2 break-all text-xs text-muted-foreground">
        SHA-256 <code className="font-mono text-foreground">{file.sha256}</code>
      </p>
      <p className="mt-1 break-all text-xs text-muted-foreground">
        {cliInstallHint(file)}
      </p>
      <p className="mt-1 break-all text-xs text-muted-foreground">
        {cliFirstRunHint(file)}
      </p>
    </li>
  );
}

/**
 * Available inventory: one row per bundled platform with digest and install
 * steps. Exported so SSR tests can render it without the fetch lifecycle.
 */
export function CliDownloadsAvailable({ list }: { list: CliDownloadList }) {
  return (
    <div className="min-w-0 space-y-3" data-testid="cli-downloads-list">
      <p className="text-xs text-muted-foreground">
        单静态二进制（无运行时依赖），用于 CI 内容推送（
        <code className="font-mono">api push</code> /{" "}
        <code className="font-mono">doc sync</code> /{" "}
        <code className="font-mono">site build</code>）与 MCP stdio 桥接（
        <code className="font-mono">docfabric mcp</code>
        ）。下载后请先核对 SHA-256，再按提示安装到 PATH。
      </p>
      <ul className="min-w-0 space-y-2">
        {list.files.map((file) => (
          <CliDownloadRow key={file.fileName} file={file} />
        ))}
      </ul>
    </div>
  );
}

/**
 * The bundled list behind a closed native `<details>`. In the one-command
 * card a six-platform list is about 900px tall, which would push the install
 * command that follows it a full screen down. Exported for SSR tests.
 */
export function CliDownloadsCollapsible({ list }: { list: CliDownloadList }) {
  const version = list.version ? `v${list.version} ` : "";
  return (
    <details className="min-w-0" data-testid="cli-downloads-details">
      <summary
        className="cursor-pointer select-none rounded-md border border-border bg-surface px-3 py-2 text-xs font-medium text-foreground hover:bg-secondary/60 focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none"
        data-testid="cli-downloads-toggle"
      >
        本部署内置 {version}· {list.files.length} 个平台，展开下载
      </summary>
      <div className="mt-3">
        <CliDownloadsAvailable list={list} />
      </div>
    </details>
  );
}

/** Deployments built without the bundled directory stay helpful, not broken. */
export function CliDownloadsUnavailable() {
  return (
    <Alert variant="info" role="status" data-testid="cli-downloads-unavailable">
      <ConsoleIcon name="info" size={16} />
      <AlertDescription className="space-y-1.5">
        <p>
          此部署未内置 docfabric CLI 制品（镜像构建时未打包
          <code className="font-mono"> /opt/docfabric/cli</code>
          ）。可从发布页下载对应平台二进制，或直接从源码构建：
        </p>
        <code className="block min-w-0 break-all rounded-md border border-border bg-surface px-3 py-2 font-mono text-xs text-foreground">
          {CLI_SOURCE_BUILD_HINT}
        </code>
      </AlertDescription>
    </Alert>
  );
}

/**
 * Lists the docfabric CLI builds this deployment serves (GET /cli/downloads)
 * with sha256 and install steps, or explains how to build from source when the
 * image carries none (P3-T077/ADR-076).
 */
export function CliDownloadPanel({
  service,
  demo = false,
  variant = "section",
  collapsible = false,
}: CliDownloadPanelProps) {
  const effectiveService = useMemo(
    () =>
      service ??
      (demo ? demoServices().cliDownload() : new HttpCliDownloadService()),
    [service, demo],
  );
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [list, setList] = useState<CliDownloadList | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setList(await effectiveService.list());
    } catch (err) {
      setList(null);
      setError(viewErrorFrom(err).message);
    } finally {
      setLoading(false);
    }
  }, [effectiveService]);

  useEffect(() => {
    void load();
  }, [load]);

  let body: ReactNode;
  if (loading) {
    body = (
      <AsyncState
        state="loading"
        variant="compact"
        loadingLabel="正在查询本部署内置的 CLI 制品…"
      />
    );
  } else if (error) {
    body = (
      <AsyncState
        state="error"
        variant="compact"
        error={{ message: error, err: null }}
        title="无法查询 CLI 制品"
        primaryAction={{ label: "重试", onClick: () => void load() }}
      />
    );
  } else if (!list || !list.available) {
    body = <CliDownloadsUnavailable />;
  } else if (collapsible && variant === "inline") {
    body = <CliDownloadsCollapsible list={list} />;
  } else {
    body = <CliDownloadsAvailable list={list} />;
  }

  if (variant === "inline") {
    // Collapsible sits under the card's own step heading, so it adds none.
    return (
      <div className="min-w-0 space-y-2" data-testid="cli-downloads-inline">
        {!collapsible && (
          <span className="text-xs font-medium text-foreground">
            docfabric CLI 安装包（本部署内置）
          </span>
        )}
        {body}
      </div>
    );
  }

  return (
    <Section
      id="cli-downloads-heading"
      title="docfabric CLI 下载"
      description="本部署随镜像内置的 docfabric 命令行工具；按操作系统与架构下载，用于 CI 推送与 MCP stdio 桥接。"
      actions={
        list?.available && list.version ? (
          <StatusBadge tone="info">docfabric {list.version}</StatusBadge>
        ) : undefined
      }
    >
      {body}
    </Section>
  );
}
