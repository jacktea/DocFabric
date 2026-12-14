import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Alert,
  AlertDescription,
  Button,
  ConsoleIcon,
  Input,
  Label,
  Switch,
  Textarea,
} from "@docfabric/ui";
import type { Tagged } from "../../services/editorService.ts";
import { DEFAULT_API_BASE_URL } from "../../services/http.ts";
import {
  DEFAULT_LLMS_FULL_MAX_BYTES,
  HttpSiteDistributionService,
  MAX_LLMS_FULL_MAX_BYTES,
  MAX_ROBOTS_EXTRA_RULES_LENGTH,
  MIN_LLMS_FULL_MAX_BYTES,
  SiteDistributionError,
  buildReaderMcpClientConfigJson,
  distributionFieldErrorsFromProblem,
  formatBytesLabel,
  resolveReaderMcpEndpoint,
  validateLlmsFullMaxBytes,
  validateRobotsExtraRules,
  type SiteDistributionService,
  type SiteDistributionSettings,
  type ReaderMcpEndpointResolution,
} from "../../services/siteDistributionService.ts";
import {
  MCP_STDIO_PARITY_NOTE,
  type McpClientTransport,
} from "../../services/mcpClientConfig.ts";
import { McpTransportSelector } from "../common/McpTransportSelector.tsx";
import { CliDownloadPanel } from "../common/CliDownloadPanel.tsx";
import type { Site, SiteDraft } from "../../services/siteService.ts";
import { viewErrorFrom } from "../common/listStates.ts";
import {
  AsyncState,
  ConfirmAction,
  FormActions,
  FormField,
  Section,
  StatusBadge,
  copyTextToClipboard,
} from "../patterns/index.ts";
import { demoServices } from "../../services/demoServices.ts";

export interface SiteSettingsDistributionSectionProps {
  siteId: string;
  accessMode: SiteDraft["accessMode"];
  canEdit: boolean;
  frozen: boolean;
  site?: Pick<
    Site,
    | "slug"
    | "servingState"
    | "currentPublicationId"
    | "primaryEntrypoint"
    | "defaultEntrypoint"
  > | null;
  entrypointUrl?: string | null;
  service?: SiteDistributionService;
  demo?: boolean;
  onDirtyChange?: (dirty: boolean) => void;
}

const MAX_BYTES_PRESETS = [
  { label: "64 KiB", value: 65_536 },
  { label: "512 KiB", value: 524_288 },
  { label: "2 MiB（默认）", value: DEFAULT_LLMS_FULL_MAX_BYTES },
  { label: "10 MiB", value: 10_485_760 },
] as const;

/**
 * Names the placeholder actually present in the shown template: the HTTP
 * template carries it in a header, the stdio template in an env entry.
 */
function readerConfigHint(
  accessMode: SiteDraft["accessMode"],
  transport: McpClientTransport,
): string {
  if (accessMode === "restricted") {
    return transport === "stdio"
      ? "受限站点模板已预置 DOCFABRIC_TOKEN 环境变量占位值；请替换为拥有当前项目读权限的成员凭证，桥接进程会以 Bearer 令牌携带它，未认证或无权请求将被实时拒绝（401/403）。"
      : "受限站点模板已预置 Authorization: Bearer <YOUR_API_TOKEN> 占位头；请替换为拥有当前项目读权限的成员凭证，未认证或无权请求将被实时拒绝（401/403）。";
  }
  return transport === "stdio"
    ? "公开站点无需配置令牌，桥接进程会匿名只读检索已激活发布内容。"
    : "公开站点无需携带认证头即可匿名只读检索已激活发布内容。";
}

export interface ReaderMcpConfigCardProps {
  accessMode: SiteDraft["accessMode"];
  mcpEnabled: boolean;
  mcpEndpoint: ReaderMcpEndpointResolution;
  /** Transport selected when the card first renders; HTTP stays the default. */
  defaultTransport?: McpClientTransport;
  copiedTarget: "url" | "config" | null;
  copyAnnouncement: string;
  onCopy: (target: "url" | "config", text: string) => void;
  /** Demo mode: the embedded CLI download list uses the fixture service. */
  demo?: boolean;
}

export function ReaderMcpConfigCard({
  accessMode,
  mcpEnabled,
  mcpEndpoint,
  defaultTransport = "http",
  demo = false,
  copiedTarget,
  copyAnnouncement,
  onCopy,
}: ReaderMcpConfigCardProps) {
  const [transport, setTransport] =
    useState<McpClientTransport>(defaultTransport);
  const readerMcpConfigJson = mcpEndpoint.url
    ? buildReaderMcpClientConfigJson(mcpEndpoint.url, accessMode, transport)
    : "";
  return (
    <div
      className="min-w-0 space-y-3 rounded-lg border border-border bg-muted/25 p-4"
      data-testid="reader-mcp-config-card"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0 space-y-0.5">
          <h3 className="text-sm font-medium text-foreground">
            读者侧 MCP 接入地址与客户端配置
          </h3>
          <p className="text-xs text-muted-foreground">
            只读接入当前站点的已激活发布内容；配置可直接粘贴至 Cursor、Claude
            Code 等支持 Streamable HTTP 的 MCP 客户端，或经 docfabric CLI 以
            stdio 接入。
          </p>
        </div>
        <StatusBadge
          tone={
            !mcpEnabled
              ? "neutral"
              : accessMode === "restricted"
                ? "warning"
                : "success"
          }
        >
          {!mcpEnabled
            ? "MCP 已关闭"
            : accessMode === "restricted"
              ? "受限站 · 需 Bearer 令牌"
              : "公开站 · 匿名只读"}
        </StatusBadge>
      </div>

      {!mcpEndpoint.url ? (
        <Alert
          variant="info"
          role="status"
          data-testid="reader-mcp-unavailable-notice"
        >
          <ConsoleIcon name="info" size={16} />
          <AlertDescription>
            {mcpEndpoint.unavailableReason === "deactivated"
              ? "当前站点线上访问服务已停用，需恢复发布上线并绑定可用访问入口后方可使用 /_mcp。"
              : "需先发布并绑定可用访问入口：请先在「发布」页签激活站点快照，并在「域名与入口」页签绑定主入口或平台托管入口后，系统将自动拼装 /_mcp 接入地址与客户端配置。"}
          </AlertDescription>
        </Alert>
      ) : (
        <div className="min-w-0 space-y-3">
          {!mcpEnabled && (
            <Alert variant="warning" role="status">
              <ConsoleIcon name="warning" size={16} />
              <AlertDescription>
                当前已关闭读者侧 MCP 开关；开启并保存设置后外部客户端方可连接
                /_mcp（关闭期间请求将返回 404）。
              </AlertDescription>
            </Alert>
          )}

          <div className="min-w-0 space-y-1.5">
            <span className="text-xs font-medium text-foreground">
              接入方式
            </span>
            <McpTransportSelector
              idPrefix="reader-mcp-transport"
              value={transport}
              onChange={setTransport}
            />
          </div>

          {transport === "stdio" && (
            <div
              className="min-w-0 space-y-3"
              data-testid="reader-mcp-stdio-block"
            >
              <Alert
                variant="info"
                role="status"
                data-testid="reader-mcp-stdio-note"
              >
                <ConsoleIcon name="info" size={16} />
                <AlertDescription className="space-y-1">
                  <p>{MCP_STDIO_PARITY_NOTE}</p>
                  <p>
                    使用前需在本机安装{" "}
                    <code className="font-mono">docfabric</code> CLI
                    并确保它位于 PATH；否则请把{" "}
                    <code className="font-mono">command</code>{" "}
                    改为可执行文件的绝对路径（Windows 为{" "}
                    <code className="font-mono">docfabric.exe</code>）。
                  </p>
                </AlertDescription>
              </Alert>
              <CliDownloadPanel variant="inline" demo={demo} />
            </div>
          )}

          <div className="min-w-0 space-y-1.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-medium text-foreground">
                端点地址
                {mcpEndpoint.sourceLabel
                  ? `（来自${mcpEndpoint.sourceLabel}）`
                  : ""}
              </span>
              <Button
                type="button"
                size="xs"
                variant="outline"
                data-testid="reader-mcp-copy-url"
                onClick={() => onCopy("url", mcpEndpoint.url ?? "")}
              >
                <ConsoleIcon
                  name={copiedTarget === "url" ? "check" : "content_copy"}
                  size={12}
                />
                {copiedTarget === "url" ? "已复制地址" : "复制地址"}
              </Button>
            </div>
            <code
              className="block min-w-0 break-all rounded-md border border-border bg-surface px-3 py-2 font-mono text-xs text-foreground"
              data-testid="reader-mcp-endpoint-url"
            >
              {mcpEndpoint.url}
            </code>
          </div>

          <div className="min-w-0 space-y-1.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-medium text-foreground">
                客户端配置（mcpServers JSON）
              </span>
              <Button
                type="button"
                size="xs"
                variant="outline"
                data-testid="reader-mcp-copy-config"
                onClick={() => onCopy("config", readerMcpConfigJson)}
              >
                <ConsoleIcon
                  name={copiedTarget === "config" ? "check" : "content_copy"}
                  size={12}
                />
                {copiedTarget === "config" ? "已复制配置" : "复制配置"}
              </Button>
            </div>
            <p className="text-xs text-muted-foreground">
              {readerConfigHint(accessMode, transport)}
            </p>
            <pre
              tabIndex={0}
              className="max-w-full overflow-x-auto rounded-md border border-border bg-surface p-3 font-mono text-xs leading-relaxed text-foreground focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none"
              data-testid="reader-mcp-config-json"
            >
              {readerMcpConfigJson}
            </pre>
          </div>
        </div>
      )}

      <span
        className="sr-only"
        aria-live="polite"
        data-testid="reader-mcp-copy-status"
      >
        {copyAnnouncement}
      </span>
    </div>
  );
}

export function SiteSettingsDistributionSection({
  siteId,
  accessMode,
  canEdit,
  frozen,
  site,
  entrypointUrl,
  service,
  demo = false,
  onDirtyChange,
}: SiteSettingsDistributionSectionProps) {
  const effectiveService = useMemo(
    () =>
      service ??
      (demo
        ? demoServices().siteDistribution({ siteId })
        : new HttpSiteDistributionService(DEFAULT_API_BASE_URL)),
    [service, demo, siteId],
  );
  const writable = canEdit && !frozen;

  const [basis, setBasis] = useState<Tagged<SiteDistributionSettings> | null>(
    null,
  );
  const [robotsDisallowAll, setRobotsDisallowAll] = useState(false);
  const [robotsExtraRules, setRobotsExtraRules] = useState("");
  const [llmsTxtEnabled, setLlmsTxtEnabled] = useState(true);
  const [llmsFullTxtEnabled, setLlmsFullTxtEnabled] = useState(true);
  const [llmsFullMaxBytes, setLlmsFullMaxBytes] = useState(
    String(DEFAULT_LLMS_FULL_MAX_BYTES),
  );
  const [markdownEndpointsEnabled, setMarkdownEndpointsEnabled] =
    useState(true);
  const [mcpEnabled, setMcpEnabled] = useState(true);

  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState("");
  const [serverRulesError, setServerRulesError] = useState("");
  const [serverBytesError, setServerBytesError] = useState("");
  const [conflict, setConflict] = useState(false);
  const [reloadOpen, setReloadOpen] = useState(false);
  const [copiedTarget, setCopiedTarget] = useState<"url" | "config" | null>(
    null,
  );
  const [copyAnnouncement, setCopyAnnouncement] = useState("");
  const copyTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  const applyBasis = useCallback((tagged: Tagged<SiteDistributionSettings>) => {
    setBasis(tagged);
    setRobotsDisallowAll(tagged.value.robotsDisallowAll);
    setRobotsExtraRules(tagged.value.robotsExtraRules);
    setLlmsTxtEnabled(tagged.value.llmsTxtEnabled);
    setLlmsFullTxtEnabled(tagged.value.llmsFullTxtEnabled);
    setLlmsFullMaxBytes(String(tagged.value.llmsFullMaxBytes));
    setMarkdownEndpointsEnabled(tagged.value.markdownEndpointsEnabled);
    setMcpEnabled(tagged.value.mcpEnabled ?? true);
    setServerRulesError("");
    setServerBytesError("");
    setConflict(false);
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    setServerRulesError("");
    setServerBytesError("");
    try {
      const tagged = await effectiveService.getSiteDistributionSettings(siteId);
      applyBasis(tagged);
    } catch (err) {
      setError(viewErrorFrom(err).message);
    } finally {
      setLoading(false);
    }
  }, [applyBasis, effectiveService, siteId]);

  useEffect(() => {
    void load();
  }, [load]);

  const rulesValidation = useMemo(
    () => validateRobotsExtraRules(robotsExtraRules),
    [robotsExtraRules],
  );
  const parsedBytes = Number(llmsFullMaxBytes.trim());
  const bytesValidationError = useMemo(
    () => validateLlmsFullMaxBytes(parsedBytes),
    [parsedBytes],
  );

  const dirty = Boolean(
    basis &&
    (robotsDisallowAll !== basis.value.robotsDisallowAll ||
      robotsExtraRules.replace(/\r\n/g, "\n").replace(/\r/g, "\n") !==
        basis.value.robotsExtraRules ||
      llmsTxtEnabled !== basis.value.llmsTxtEnabled ||
      llmsFullTxtEnabled !== basis.value.llmsFullTxtEnabled ||
      llmsFullMaxBytes.trim() !== String(basis.value.llmsFullMaxBytes) ||
      markdownEndpointsEnabled !== basis.value.markdownEndpointsEnabled ||
      mcpEnabled !== basis.value.mcpEnabled),
  );

  const mcpEndpoint = useMemo(
    () => resolveReaderMcpEndpoint(site, entrypointUrl),
    [site, entrypointUrl],
  );

  const handleCopyReaderMcp = async (
    target: "url" | "config",
    text: string,
  ) => {
    if (!text) return;
    if (copyTimerRef.current !== null) {
      window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = null;
    }
    const ok = await copyTextToClipboard(text);
    if (ok) {
      setCopiedTarget(target);
      setCopyAnnouncement(
        target === "url"
          ? "已复制读者侧 MCP 接入地址"
          : "已复制读者侧 MCP 客户端配置",
      );
      copyTimerRef.current = window.setTimeout(() => {
        setCopiedTarget(null);
        setCopyAnnouncement("");
        copyTimerRef.current = null;
      }, 2000);
    } else {
      setCopiedTarget(null);
      setCopyAnnouncement("无法访问剪贴板，请手动复制。");
    }
  };

  useEffect(() => {
    onDirtyChange?.(dirty);
  }, [dirty, onDirtyChange]);

  useEffect(() => () => onDirtyChange?.(false), [onDirtyChange]);

  const effectiveRulesError =
    serverRulesError ||
    (!rulesValidation.valid ? (rulesValidation.error ?? "") : "");
  const effectiveBytesError = serverBytesError || bytesValidationError || "";

  async function handleSave() {
    if (!basis || !writable || !dirty || saving || conflict) return;
    if (!rulesValidation.valid || bytesValidationError) {
      return;
    }
    setSaving(true);
    setError("");
    setServerRulesError("");
    setServerBytesError("");
    setSaved(false);
    try {
      const updated = await effectiveService.replaceSiteDistributionSettings(
        siteId,
        {
          robotsDisallowAll,
          robotsExtraRules: rulesValidation.normalized,
          llmsTxtEnabled,
          llmsFullTxtEnabled,
          llmsFullMaxBytes: parsedBytes,
          markdownEndpointsEnabled,
          mcpEnabled,
        },
        basis.etag,
      );
      applyBasis(updated);
      setSaved(true);
    } catch (err) {
      if (err instanceof SiteDistributionError) {
        setError(err.message);
        const fields = distributionFieldErrorsFromProblem(err.problem);
        if (fields.robotsExtraRules) {
          setServerRulesError(fields.robotsExtraRules);
        }
        if (fields.llmsFullMaxBytes) {
          setServerBytesError(fields.llmsFullMaxBytes);
        }
        if ([409, 412, 428].includes(err.status)) {
          setConflict(true);
        }
      } else {
        setError(viewErrorFrom(err).message);
      }
    } finally {
      setSaving(false);
    }
  }

  return (
    <Section
      id="site-distribution-settings-heading"
      title="SEO 与 AI 分发"
      description="配置站点的搜索引擎收录策略（robots.txt / sitemap.xml）以及面向 AI Agent 的 llms.txt 与单页 Markdown 分发开关。"
      actions={
        basis ? (
          <StatusBadge
            tone={
              accessMode === "restricted" || robotsDisallowAll
                ? "warning"
                : "success"
            }
          >
            {accessMode === "restricted"
              ? "受限站点 · 禁止搜索引擎收录"
              : robotsDisallowAll
                ? "公开站点 · 已开启全站禁收"
                : "公开站点 · 允许收录"}
          </StatusBadge>
        ) : undefined
      }
    >
      {loading ? (
        <AsyncState
          state="loading"
          variant="compact"
          loadingLabel="正在加载 SEO 与 AI 分发设置…"
        />
      ) : !basis ? (
        <AsyncState
          state="error"
          variant="compact"
          error={{ message: error || "无法加载 SEO 与 AI 分发设置", err: null }}
          title="无法加载 SEO 与 AI 分发设置"
          primaryAction={{ label: "重试", onClick: () => void load() }}
        />
      ) : (
        <div className="space-y-4">
          {!writable && (
            <Alert variant="info" role="status">
              <ConsoleIcon name="lock" size={16} />
              <AlertDescription>
                {frozen
                  ? "项目或站点已归档：SEO 与 AI 分发设置处于只读状态。"
                  : "当前账号仅可查看 SEO 与 AI 分发设置；只有项目管理员或当前站点负责人可以修改。"}
              </AlertDescription>
            </Alert>
          )}

          {accessMode === "restricted" && (
            <Alert variant="info" role="status">
              <ConsoleIcon name="shield" size={16} />
              <AlertDescription>
                当前站点草稿访问模式为「受限访问」：线上 /robots.txt 固定输出
                Disallow: / 且忽略追加规则，/sitemap.xml 固定返回 404；AI
                分发端点（/llms.txt、/llms-full.txt、*.md）仅在读者鉴权通过后返回并携带
                noindex 响应头。
              </AlertDescription>
            </Alert>
          )}

          {robotsDisallowAll && (
            <Alert
              variant="warning"
              role="status"
              data-testid="dist-disallow-warning"
            >
              <ConsoleIcon name="warning" size={16} />
              <AlertDescription>
                已开启全站禁收：线上 /robots.txt 将固定输出 Disallow: / 并省略
                Sitemap 声明，/sitemap.xml 将返回 404。
              </AlertDescription>
            </Alert>
          )}

          {error && (
            <Alert variant="destructive" role="alert">
              <ConsoleIcon name="error" size={16} />
              <AlertDescription className="flex flex-wrap items-center justify-between gap-2">
                <span>{error}</span>
                {conflict && (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => setReloadOpen(true)}
                  >
                    重新载入最新设置
                  </Button>
                )}
              </AlertDescription>
            </Alert>
          )}

          <div className="space-y-3">
            <div className="flex items-start justify-between gap-4 rounded-lg border border-border p-4">
              <div className="min-w-0 space-y-1">
                <Label
                  htmlFor="site-dist-robots-disallow"
                  className="text-sm font-medium text-foreground"
                >
                  禁止搜索引擎收录全部页面（robots.txt Disallow: /）
                </Label>
                <p className="text-xs text-muted-foreground">
                  开启后 /robots.txt 将禁止全部爬虫抓取，同时关闭 /sitemap.xml
                  输出（用于预发布或内部测试公开站）。
                </p>
              </div>
              <Switch
                id="site-dist-robots-disallow"
                aria-label="禁止搜索引擎收录全部页面"
                checked={robotsDisallowAll}
                disabled={!writable || saving}
                onCheckedChange={(checked) => {
                  setRobotsDisallowAll(checked);
                  setSaved(false);
                }}
              />
            </div>

            <FormField
              id="site-dist-robots-extra-rules"
              label="robots.txt 追加规则（可选）"
              description={`公开可收录站会在默认规则后按行追加此配置；仅支持 # 注释、User-agent:、Allow:、Disallow:、Crawl-delay:（最多 ${MAX_ROBOTS_EXTRA_RULES_LENGTH} 字符），禁止注入 Sitemap: 行。`}
              error={effectiveRulesError}
            >
              {(controlProps) => (
                <Textarea
                  {...controlProps}
                  rows={4}
                  maxLength={MAX_ROBOTS_EXTRA_RULES_LENGTH}
                  readOnly={!writable || saving}
                  placeholder={
                    "# 例如：\nUser-agent: GPTBot\nDisallow: /internal"
                  }
                  className="font-mono text-xs"
                  value={robotsExtraRules}
                  onChange={(e) => {
                    setRobotsExtraRules(e.target.value);
                    setServerRulesError("");
                    setSaved(false);
                  }}
                />
              )}
            </FormField>

            <div className="flex items-start justify-between gap-4 rounded-lg border border-border p-4">
              <div className="min-w-0 space-y-1">
                <Label
                  htmlFor="site-dist-llms-txt"
                  className="text-sm font-medium text-foreground"
                >
                  启用 /llms.txt 目录索引
                </Label>
                <p className="text-xs text-muted-foreground">
                  输出符合 llms.txt 规范的文档、FAQ 与 API
                  导航目录及页面摘要（仅包含当前已激活发布版本）。
                </p>
              </div>
              <Switch
                id="site-dist-llms-txt"
                aria-label="启用 /llms.txt 目录索引"
                checked={llmsTxtEnabled}
                disabled={!writable || saving}
                onCheckedChange={(checked) => {
                  setLlmsTxtEnabled(checked);
                  setSaved(false);
                }}
              />
            </div>

            <div className="flex items-start justify-between gap-4 rounded-lg border border-border p-4">
              <div className="min-w-0 space-y-1">
                <Label
                  htmlFor="site-dist-llms-full-txt"
                  className="text-sm font-medium text-foreground"
                >
                  启用 /llms-full.txt 全量汇总
                </Label>
                <p className="text-xs text-muted-foreground">
                  按导航顺序拼接已发布页面的规范 Markdown
                  正文，便于开发者或大模型客户端一次性加载上下文。
                </p>
              </div>
              <Switch
                id="site-dist-llms-full-txt"
                aria-label="启用 /llms-full.txt 全量汇总"
                checked={llmsFullTxtEnabled}
                disabled={!writable || saving}
                onCheckedChange={(checked) => {
                  setLlmsFullTxtEnabled(checked);
                  setSaved(false);
                }}
              />
            </div>

            <FormField
              id="site-dist-llms-full-max-bytes"
              label="/llms-full.txt 体积上限（字节）"
              description={`允许范围 ${MIN_LLMS_FULL_MAX_BYTES.toLocaleString("en-US")} – ${MAX_LLMS_FULL_MAX_BYTES.toLocaleString("en-US")} 字节（64 KiB – 10 MiB）；当前配置约 ${
                Number.isFinite(parsedBytes) && parsedBytes > 0
                  ? formatBytesLabel(parsedBytes)
                  : "—"
              }。超限时将在完整文档边界截断并附带 .md 索引提示。`}
              error={effectiveBytesError}
            >
              {(controlProps) => (
                <div className="space-y-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <Input
                      {...controlProps}
                      type="number"
                      min={MIN_LLMS_FULL_MAX_BYTES}
                      max={MAX_LLMS_FULL_MAX_BYTES}
                      step={1024}
                      className="max-w-xs tabular-nums"
                      readOnly={!writable || saving}
                      value={llmsFullMaxBytes}
                      onChange={(e) => {
                        setLlmsFullMaxBytes(e.target.value);
                        setServerBytesError("");
                        setSaved(false);
                      }}
                    />
                    {writable && (
                      <div className="flex flex-wrap items-center gap-1.5">
                        {MAX_BYTES_PRESETS.map((preset) => (
                          <Button
                            key={preset.value}
                            type="button"
                            size="xs"
                            variant={
                              parsedBytes === preset.value
                                ? "secondary"
                                : "outline"
                            }
                            disabled={saving}
                            onClick={() => {
                              setLlmsFullMaxBytes(String(preset.value));
                              setServerBytesError("");
                              setSaved(false);
                            }}
                          >
                            {preset.label}
                          </Button>
                        ))}
                      </div>
                    )}
                  </div>
                  {!llmsFullTxtEnabled && (
                    <p className="text-xs text-muted-foreground">
                      当前已关闭 /llms-full.txt 端点；重新开启后将沿用此上限。
                    </p>
                  )}
                </div>
              )}
            </FormField>

            <div className="flex items-start justify-between gap-4 rounded-lg border border-border p-4">
              <div className="min-w-0 space-y-1">
                <Label
                  htmlFor="site-dist-markdown-endpoints"
                  className="text-sm font-medium text-foreground"
                >
                  启用单页 *.md 端点与「复制为 Markdown」
                </Label>
                <p className="text-xs text-muted-foreground">
                  为文档、FAQ 与 API 页面提供纯正文 .md
                  版本，并在阅读页头部展示「复制为 Markdown」快捷操作。
                </p>
              </div>
              <Switch
                id="site-dist-markdown-endpoints"
                aria-label="启用单页 *.md 端点与复制为 Markdown"
                checked={markdownEndpointsEnabled}
                disabled={!writable || saving}
                onCheckedChange={(checked) => {
                  setMarkdownEndpointsEnabled(checked);
                  setSaved(false);
                }}
              />
            </div>

            <div className="flex items-start justify-between gap-4 rounded-lg border border-border p-4">
              <div className="min-w-0 space-y-1">
                <Label
                  htmlFor="site-dist-mcp-enabled"
                  className="text-sm font-medium text-foreground"
                >
                  启用读者侧只读 MCP（/_mcp）
                </Label>
                <p className="text-xs text-muted-foreground">
                  开启后外部 AI IDE 与 Agent 可通过无状态 Streamable HTTP
                  只读检索已激活发布内容、目录与 OpenAPI
                  契约；受限站点仍强制实时鉴权，零草稿或批注泄露。
                </p>
              </div>
              <Switch
                id="site-dist-mcp-enabled"
                aria-label="启用读者侧只读 MCP（/_mcp）"
                checked={mcpEnabled}
                disabled={!writable || saving}
                onCheckedChange={(checked) => {
                  setMcpEnabled(checked);
                  setSaved(false);
                }}
              />
            </div>

            <ReaderMcpConfigCard
              accessMode={accessMode}
              mcpEnabled={mcpEnabled}
              mcpEndpoint={mcpEndpoint}
              copiedTarget={copiedTarget}
              copyAnnouncement={copyAnnouncement}
              onCopy={(target, text) => void handleCopyReaderMcp(target, text)}
              demo={demo}
            />
          </div>

          <FormActions
            dirty={dirty}
            saving={saving}
            hideActions={!writable}
            cancelLabel="取消"
            submitLabel="保存分发设置"
            submitType="button"
            cancelDisabled={!dirty || saving || conflict}
            submitDisabled={
              !dirty ||
              saving ||
              conflict ||
              !rulesValidation.valid ||
              Boolean(bytesValidationError)
            }
            onCancel={() => {
              applyBasis(basis);
              setError("");
              setSaved(false);
            }}
            onSubmit={() => void handleSave()}
            status={
              saving
                ? "正在保存 SEO 与 AI 分发设置…"
                : saved
                  ? "SEO 与 AI 分发设置已保存，线上站点缓存将自动刷新。"
                  : undefined
            }
          />
        </div>
      )}

      <ConfirmAction
        open={reloadOpen}
        onOpenChange={setReloadOpen}
        ariaLabel="确认重新载入 SEO 与 AI 分发设置"
        title="重新载入最新 SEO 与 AI 分发设置？"
        description="重新载入会丢弃当前未保存的本地输入。"
        cancelLabel="保留本地更改"
        confirmLabel="确认重新载入"
        confirmVariant="destructive"
        onConfirm={() => {
          setReloadOpen(false);
          void load();
        }}
      />
    </Section>
  );
}
