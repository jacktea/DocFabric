import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  Alert,
  AlertDescription,
  AlertTitle,
  Button,
  ConsoleIcon,
  Dialog,
  DialogBody,
  DialogContent,
  DialogFooter,
  DialogHeader,
  Input,
  Label,
  RadioGroup,
  RadioGroupItem,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@docfabric/ui";
import { cn } from "@docfabric/ui/lib/utils";
import type { Organization } from "../../types.ts";
import type { CoreOrganizationMember } from "../../services/organizationMemberService.ts";
import {
  buildAdminMcpClientConfigJson,
  resolveAdminMcpEndpoint,
  type ApiTokenAccessScope,
  type ApiTokenService,
  type OrganizationApiToken,
} from "../../services/apiTokenService.ts";
import {
  MCP_STDIO_PARITY_NOTE,
  type McpClientTransport,
} from "../../services/mcpClientConfig.ts";
import { McpTransportSelector } from "../common/McpTransportSelector.tsx";
import { CliDownloadPanel } from "../common/CliDownloadPanel.tsx";
import { AgentInstallGuide } from "../common/AgentInstallGuide.tsx";
import {
  errorStatus,
  viewErrorFrom,
  type ViewError,
} from "../common/listStates.ts";
import {
  AsyncState,
  ConfirmAction,
  copyTextToClipboard,
  DataTable,
  DialogTitleWithHelp,
  FormField,
  ListPage,
  Section,
  StatusBadge,
  TableRowActions,
  type DataTableColumn,
} from "../patterns/index.ts";
import { useConsoleServices } from "../../services/consoleServices.ts";

export function ApiTokenScopeBadge({
  accessScope,
}: {
  accessScope?: ApiTokenAccessScope | null;
}) {
  const isReadOnly = accessScope === "read_only";
  return (
    <StatusBadge tone={isReadOnly ? "info" : "warning"}>
      {isReadOnly ? "只读" : "读写"}
    </StatusBadge>
  );
}

/** Copy targets of the admin MCP guide: endpoint, manual config, install command. */
type GuideCopyTarget = "endpoint" | "config" | "install";

export interface AdminMcpGuideSectionProps {
  open: boolean;
  onToggle: () => void;
  endpointUrl: string;
  /** Transport selected when the guide first renders; HTTP stays the default. */
  defaultTransport?: McpClientTransport;
  copiedTarget: GuideCopyTarget | null;
  announcement: string;
  onCopy: (target: GuideCopyTarget, text: string) => void;
  /** Demo mode: the embedded CLI download list uses the fixture service. */
  demo?: boolean;
}

export function AdminMcpGuideSection({
  open,
  onToggle,
  endpointUrl,
  defaultTransport = "http",
  copiedTarget,
  announcement,
  onCopy,
  demo = false,
}: AdminMcpGuideSectionProps) {
  const [transport, setTransport] =
    useState<McpClientTransport>(defaultTransport);
  const configJson = buildAdminMcpClientConfigJson(endpointUrl, transport);
  return (
    <Section
      id="admin-mcp-guide-heading"
      title="管理侧 MCP 接入指引"
      description="通过无状态 Streamable HTTP 端点（/mcp/v1）在 AI Agent 中盘点知识空间、检索全编校状态或起草/提审文档草稿。推荐用 docfabric CLI 一条命令安装 Agent Skill 并接入；也可手动配置 HTTP 直连或 stdio 桥接。"
      actions={
        <Button
          type="button"
          variant="outline"
          size="sm"
          aria-expanded={open}
          aria-controls="admin-mcp-guide-panel"
          data-testid="admin-mcp-guide-toggle"
          onClick={onToggle}
        >
          <ConsoleIcon name={open ? "expand_less" : "expand_more"} size={14} />
          {open ? "收起指引" : "展开指引"}
        </Button>
      }
    >
      {!open ? (
        <p className="text-xs text-muted-foreground">
          端点地址{" "}
          <code className="font-mono text-foreground">{endpointUrl}</code>
          ；仅接受 Bearer 令牌（拒收浏览器会话 Cookie），AI
          写操作仅进入草稿或提交审阅，绝不直接批准或激活线上站点。
        </p>
      ) : (
        <div
          id="admin-mcp-guide-panel"
          data-testid="admin-mcp-guide-panel"
          className="min-w-0 space-y-4"
        >
          <AgentInstallGuide
            endpointUrl={endpointUrl}
            copied={copiedTarget === "install"}
            onCopyCommand={(text) => onCopy("install", text)}
            demo={demo}
          />

          <Alert variant="info" role="status">
            <ConsoleIcon name="shield" size={16} />
            <AlertDescription className="space-y-1">
              <p>
                <strong>安全与审批红线：</strong>
                /mcp/v1 仅接受 Authorization: Bearer 令牌，明确拒收控制台登录
                Cookie（401）；所有写工具仅操作草稿、批注或提交审阅（in_review），绝不自动批准修订、激活发布站点或彻底删除资源。
              </p>
              <p>
                <strong>权限范围约束：</strong>
                只读（read_only）令牌在 /mcp/v1 仅可见 14 个只读工具，并在
                /api/v1/*
                全局阻断写操作（403）；读写（read_write）令牌实时继承所属成员在当前组织的权限与归档冻结约束。
              </p>
            </AlertDescription>
          </Alert>

          <div
            className="min-w-0 space-y-1 border-t border-border pt-4"
            data-testid="admin-mcp-manual-config"
          >
            <span className="text-sm font-medium text-foreground">
              手动配置（备用）
            </span>
            <p className="text-xs leading-relaxed text-muted-foreground">
              不便运行命令行时，选择接入方式，再把下面的客户端配置粘贴到 Agent
              客户端。
            </p>
          </div>

          <div className="min-w-0 space-y-1.5">
            <span className="text-xs font-medium text-foreground">
              接入方式
            </span>
            <McpTransportSelector
              idPrefix="admin-mcp-transport"
              value={transport}
              onChange={setTransport}
            />
          </div>

          {transport === "stdio" && (
            <div
              className="min-w-0 space-y-3"
              data-testid="admin-mcp-stdio-block"
            >
              <Alert
                variant="info"
                role="status"
                data-testid="admin-mcp-stdio-note"
              >
                <ConsoleIcon name="info" size={16} />
                <AlertDescription className="space-y-1">
                  <p>{MCP_STDIO_PARITY_NOTE}</p>
                  <p>
                    使用前需在本机安装{" "}
                    <code className="font-mono">docfabric</code> CLI
                    并确保它位于 PATH，下载入口见上方「一条命令安装」；否则请把{" "}
                    <code className="font-mono">command</code>{" "}
                    改为可执行文件的绝对路径（Windows 为{" "}
                    <code className="font-mono">docfabric.exe</code>）。
                  </p>
                </AlertDescription>
              </Alert>
            </div>
          )}

          <div className="min-w-0 space-y-1.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-medium text-foreground">
                管理侧 MCP 端点地址
              </span>
              <Button
                type="button"
                size="xs"
                variant="outline"
                data-testid="admin-mcp-copy-endpoint"
                onClick={() => onCopy("endpoint", endpointUrl)}
              >
                <ConsoleIcon
                  name={copiedTarget === "endpoint" ? "check" : "content_copy"}
                  size={12}
                />
                {copiedTarget === "endpoint" ? "已复制端点" : "复制端点"}
              </Button>
            </div>
            <code
              className="block min-w-0 break-all rounded-md border border-border bg-surface px-3 py-2 font-mono text-xs text-foreground"
              data-testid="admin-mcp-endpoint-url"
            >
              {endpointUrl}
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
                data-testid="admin-mcp-copy-config"
                onClick={() => onCopy("config", configJson)}
              >
                <ConsoleIcon
                  name={copiedTarget === "config" ? "check" : "content_copy"}
                  size={12}
                />
                {copiedTarget === "config" ? "已复制配置" : "复制配置"}
              </Button>
            </div>
            <p className="text-xs text-muted-foreground">
              请手动把{" "}
              {transport === "stdio" ? (
                <>
                  <code className="font-mono">env.DOCFABRIC_TOKEN</code> 中的
                </>
              ) : (
                <>
                  <code className="font-mono">headers</code> 中的
                </>
              )}
              &lt;YOUR_API_TOKEN&gt;
              替换为签发时复制的一次性明文令牌；控制台绝不持久化或向配置模板回填历史明文令牌。
            </p>
            <pre
              tabIndex={0}
              className="max-w-full overflow-x-auto rounded-md border border-border bg-surface p-3 font-mono text-xs leading-relaxed text-foreground focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none"
              data-testid="admin-mcp-config-json"
            >
              {configJson}
            </pre>
          </div>

          <span
            className="sr-only"
            aria-live="polite"
            data-testid="admin-mcp-copy-status"
          >
            {announcement}
          </span>
        </div>
      )}
    </Section>
  );
}

/**
 * Organization-scoped API tokens for third-party Bearer integrations
 * (P7-T009/ADR-043). The console itself never uses these tokens.
 */
export const ApiTokensView: React.FC<{
  currentOrg: Organization;
  demo?: boolean;
  mcpOrigin?: string;
}> = ({ currentOrg, demo = false, mcpOrigin }) => {
  const organizationId = demo ? "org-1" : currentOrg.id;
  const consoleServices = useConsoleServices(demo);
  const tokenService: ApiTokenService = consoleServices.apiToken;
  const memberService = useMemo(
    () => consoleServices.createOrganizationMember({ organizationId: "org-1" }),
    [consoleServices],
  );

  const [tokens, setTokens] = useState<OrganizationApiToken[]>([]);
  const [members, setMembers] = useState<CoreOrganizationMember[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<ViewError | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [rawToken, setRawToken] = useState<string | null>(null);

  const [createOpen, setCreateOpen] = useState(false);
  const [name, setName] = useState("");
  const [owner, setOwner] = useState("");
  const [days, setDays] = useState(90);
  const [accessScope, setAccessScope] =
    useState<ApiTokenAccessScope>("read_write");
  const [busy, setBusy] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const [guideOpen, setGuideOpen] = useState(false);
  const [guideCopiedTarget, setGuideCopiedTarget] =
    useState<GuideCopyTarget | null>(null);
  const [guideAnnouncement, setGuideAnnouncement] = useState("");
  const guideTimerRef = useRef<number | null>(null);

  const [revokeTarget, setRevokeTarget] = useState<OrganizationApiToken | null>(
    null,
  );
  const [revoking, setRevoking] = useState(false);
  const [revokeError, setRevokeError] = useState<string | null>(null);

  const [purgeTarget, setPurgeTarget] = useState<OrganizationApiToken | null>(
    null,
  );
  const [purging, setPurging] = useState(false);
  const [purgeError, setPurgeError] = useState<string | null>(null);

  const loadSeqRef = useRef(0);
  const nameInputRef = useRef<HTMLInputElement>(null);
  const createOpenerRef = useRef<HTMLElement | null>(null);
  const revokeOpenerRef = useRef<HTMLElement | null>(null);
  const purgeOpenerRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    return () => {
      if (guideTimerRef.current !== null) {
        window.clearTimeout(guideTimerRef.current);
      }
    };
  }, []);

  const load = useCallback(async () => {
    const seq = ++loadSeqRef.current;
    setLoading(true);
    setError(null);
    const controller = new AbortController();
    try {
      // Cursor-complete reads: a 150-Token Organization must not silently
      // lose rows after the first 50 (P8-T017).
      const tokens: OrganizationApiToken[] = [];
      let tokenCursor: string | undefined;
      do {
        const page = await tokenService.list(
          organizationId,
          tokenCursor,
          100,
          controller.signal,
        );
        tokens.push(...page.items);
        if (!page.nextCursor || page.nextCursor === tokenCursor) break;
        tokenCursor = page.nextCursor;
      } while (tokenCursor);
      if (seq !== loadSeqRef.current) return;
      const roster: CoreOrganizationMember[] = [];
      let memberCursor: string | undefined;
      do {
        const page = await memberService.listMembers(
          organizationId,
          memberCursor,
          100,
          controller.signal,
        );
        roster.push(...page.items);
        if (!page.nextCursor || page.nextCursor === memberCursor) break;
        memberCursor = page.nextCursor;
      } while (memberCursor);
      if (seq !== loadSeqRef.current) return;
      setTokens(tokens);
      setMembers(roster);
      setOwner(
        (current) =>
          current ||
          (roster.find((member) => member.role === "viewer")?.userId ??
            roster[0]?.userId ??
            ""),
      );
    } catch (err) {
      if (seq !== loadSeqRef.current) return;
      setTokens([]);
      setMembers([]);
      setRawToken(null);
      setError(viewErrorFrom(err));
    } finally {
      if (seq === loadSeqRef.current) setLoading(false);
    }
  }, [tokenService, memberService, organizationId]);

  useEffect(() => {
    setTokens([]);
    setMembers([]);
    setRawToken(null);
    setNotice(null);
    setCreateOpen(false);
    setFormError(null);
    setOwner("");
    setAccessScope("read_write");
    setRevokeTarget(null);
    setRevokeError(null);
    setPurgeTarget(null);
    setPurgeError(null);
    void load();
  }, [load]);

  const openCreateDialog = (trigger?: HTMLElement | null) => {
    createOpenerRef.current =
      trigger ?? (document.activeElement as HTMLElement | null);
    setFormError(null);
    setAccessScope("read_write");
    setCreateOpen(true);
  };

  const create = async (event: React.FormEvent) => {
    event.preventDefault();
    if (busy || !name.trim() || !owner) return;
    setBusy(true);
    setFormError(null);
    try {
      const result = await tokenService.create(organizationId, {
        name: name.trim(),
        userId: owner,
        expiresInDays: days,
        accessScope,
      });
      setRawToken(result.token);
      setTokens((current) => [result.apiToken, ...current]);
      setCreateOpen(false);
      setName("");
      setAccessScope("read_write");
      setNotice("API 令牌已签发；原始值只显示一次，请立即复制。");
    } catch (err) {
      const status = errorStatus(err);
      if (status === 401 || status === 404) {
        setCreateOpen(false);
        setTokens([]);
        setMembers([]);
        setRawToken(null);
        setError(viewErrorFrom(err));
      } else {
        setFormError((err as Error).message);
      }
    } finally {
      setBusy(false);
    }
  };

  const confirmRevoke = async () => {
    if (!revokeTarget || revoking) return;
    const target = revokeTarget;
    setRevoking(true);
    setRevokeError(null);
    try {
      await tokenService.revoke(organizationId, target.tokenId);
      setTokens((current) =>
        current.map((item) =>
          item.tokenId === target.tokenId
            ? { ...item, revokedAt: new Date().toISOString() }
            : item,
        ),
      );
      setRevokeTarget(null);
      setNotice(`已撤销「${target.name}」。`);
    } catch (err) {
      const status = errorStatus(err);
      if (status === 401 || status === 404) {
        setRevokeTarget(null);
        setTokens([]);
        setMembers([]);
        setRawToken(null);
        setError(viewErrorFrom(err));
      } else {
        setRevokeError((err as Error).message);
      }
    } finally {
      setRevoking(false);
    }
  };

  const confirmPurge = async () => {
    if (!purgeTarget || purging) return;
    const target = purgeTarget;
    setPurging(true);
    setPurgeError(null);
    try {
      await tokenService.purge(organizationId, target.tokenId);
      setTokens((current) =>
        current.filter((item) => item.tokenId !== target.tokenId),
      );
      setPurgeTarget(null);
      setNotice(`已删除「${target.name}」的令牌记录。`);
    } catch (err) {
      const status = errorStatus(err);
      if (status === 401 || status === 404) {
        setPurgeTarget(null);
        setTokens([]);
        setMembers([]);
        setRawToken(null);
        setError(viewErrorFrom(err));
      } else {
        setPurgeError((err as Error).message);
      }
    } finally {
      setPurging(false);
    }
  };

  const copy = async () => {
    if (!rawToken) return;
    if (await copyTextToClipboard(rawToken)) {
      setNotice("已复制到剪贴板。");
    } else {
      setNotice("复制失败；请手动选择令牌文本。");
    }
  };

  const adminMcpEndpoint = useMemo(
    () => resolveAdminMcpEndpoint(mcpOrigin),
    [mcpOrigin],
  );

  const copyGuideText = async (target: GuideCopyTarget, text: string) => {
    if (guideTimerRef.current !== null) {
      window.clearTimeout(guideTimerRef.current);
      guideTimerRef.current = null;
    }
    const ok = await copyTextToClipboard(text);
    if (ok) {
      setGuideCopiedTarget(target);
      setGuideAnnouncement(
        target === "endpoint"
          ? "已复制管理侧 MCP 端点地址"
          : target === "config"
            ? "已复制管理侧 MCP 客户端配置"
            : "已复制 Agent 安装命令",
      );
      guideTimerRef.current = window.setTimeout(() => {
        setGuideCopiedTarget(null);
        setGuideAnnouncement("");
        guideTimerRef.current = null;
      }, 2000);
    } else {
      setGuideCopiedTarget(null);
      setGuideAnnouncement("无法访问剪贴板，请手动复制。");
    }
  };

  const columns = useMemo<readonly DataTableColumn<OrganizationApiToken>[]>(
    () => [
      {
        id: "name",
        header: "令牌名称",
        cell: (token) => (
          <span className="font-medium text-foreground">{token.name}</span>
        ),
      },
      {
        id: "status",
        header: "状态",
        cell: (token) => {
          const isRevoked = Boolean(token.revokedAt);
          return (
            <StatusBadge
              tone={isRevoked ? "neutral" : "success"}
              dot={!isRevoked}
            >
              {isRevoked ? "已撤销" : "有效"}
            </StatusBadge>
          );
        },
      },
      {
        id: "accessScope",
        header: "权限范围",
        cell: (token) => <ApiTokenScopeBadge accessScope={token.accessScope} />,
      },
      {
        id: "prefix",
        header: "前缀",
        cell: (token) => (
          <code className="font-mono text-xs text-muted-foreground">
            {token.prefix}…
          </code>
        ),
      },
      {
        id: "owner",
        header: "所有者",
        cell: (token) => (
          <span className="text-foreground">{token.userDisplayName}</span>
        ),
      },
      {
        id: "expiresAt",
        header: "到期时间",
        cell: (token) => (
          <span className="text-muted-foreground">
            {new Date(token.expiresAt).toLocaleDateString()}
          </span>
        ),
      },
      {
        id: "actions",
        header: "操作",
        align: "right",
        cellClassName: "whitespace-nowrap",
        cell: (token) => (
          <TableRowActions
            inlineActions={
              token.revokedAt
                ? [
                    {
                      id: "purge",
                      label: "删除",
                      tone: "destructive",
                      onClick: (event) => {
                        purgeOpenerRef.current = event.currentTarget;
                        setPurgeError(null);
                        setPurgeTarget(token);
                      },
                    },
                  ]
                : [
                    {
                      id: "revoke",
                      label: "撤销",
                      tone: "destructive",
                      onClick: (event) => {
                        revokeOpenerRef.current = event.currentTarget;
                        setRevokeError(null);
                        setRevokeTarget(token);
                      },
                    },
                  ]
            }
          />
        ),
      },
    ],
    [],
  );

  if (loading) {
    return (
      <AsyncState
        state="loading"
        variant="page"
        loadingLabel="正在加载 API 令牌"
      />
    );
  }

  if (error) {
    return (
      <AsyncState
        state="error"
        variant="page"
        error={error}
        title="无法加载 API 令牌"
        primaryAction={{ label: "重试加载", onClick: () => void load() }}
      />
    );
  }

  return (
    <>
      <ListPage
        as="main"
        header={{
          title: "API 令牌",
          meta: <StatusBadge tone="neutral">共 {tokens.length} 个</StatusBadge>,
          description:
            "供第三方集成使用 Bearer 令牌；令牌只在本组织范围内生效，权限等同所选成员在当前组织的角色。控制台本身使用登录会话，不使用这些令牌。",
          actions: (
            <Button
              type="button"
              size="sm"
              onClick={(event) => openCreateDialog(event.currentTarget)}
            >
              <ConsoleIcon name="add" size={16} />
              签发令牌
            </Button>
          ),
        }}
        banners={
          (notice || rawToken) && (
            <div className="space-y-3">
              {notice && (
                <Alert variant="success" role="status">
                  <ConsoleIcon name="check_circle" size={16} />
                  <AlertDescription>{notice}</AlertDescription>
                </Alert>
              )}

              {rawToken && (
                <Alert
                  variant="warning"
                  role="status"
                  data-testid="api-token-onetime-secret"
                >
                  <ConsoleIcon name="key" size={16} />
                  <AlertTitle>原始令牌只显示一次</AlertTitle>
                  <AlertDescription className="w-full space-y-2.5">
                    <p>请立即复制并妥善保存。关闭后将无法再次查看完整令牌。</p>
                    <div className="flex w-full flex-col gap-2 sm:flex-row sm:items-center">
                      <code className="flex-1 rounded-lg border border-warning-border bg-surface px-3 py-2 font-mono text-xs break-all text-foreground">
                        {rawToken}
                      </code>
                      <div className="flex shrink-0 items-center gap-2">
                        <Button
                          type="button"
                          size="sm"
                          onClick={() => void copy()}
                        >
                          复制
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          onClick={() => setRawToken(null)}
                        >
                          我已保存
                        </Button>
                      </div>
                    </div>
                  </AlertDescription>
                </Alert>
              )}
            </div>
          )
        }
      >
        <Section title="已签发令牌" variant="flush">
          <DataTable
            ariaLabel="组织 API 令牌列表"
            columns={columns}
            rows={tokens}
            getRowKey={(token) => token.tokenId}
            emptyTitle="还没有 API 令牌"
            emptyDescription="签发后原始令牌只显示一次；控制台登录不使用 API 令牌。"
            emptyAction={{
              label: "签发令牌",
              onClick: () => openCreateDialog(),
            }}
          />
        </Section>

        <AdminMcpGuideSection
          open={guideOpen}
          onToggle={() => setGuideOpen((prev) => !prev)}
          endpointUrl={adminMcpEndpoint}
          copiedTarget={guideCopiedTarget}
          announcement={guideAnnouncement}
          onCopy={(target, text) => void copyGuideText(target, text)}
          demo={demo}
        />

        <CliDownloadPanel demo={demo} />
      </ListPage>

      <Dialog
        open={createOpen}
        onOpenChange={(nextOpen) => {
          if (!nextOpen && busy) return;
          setCreateOpen(nextOpen);
        }}
      >
        <DialogContent
          layout="panel"
          size="lg"
          showCloseButton={!busy}
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            nameInputRef.current?.focus();
          }}
          onCloseAutoFocus={(event) => {
            const opener = createOpenerRef.current;
            createOpenerRef.current = null;
            if (opener?.isConnected) {
              event.preventDefault();
              opener.focus();
            }
          }}
          onEscapeKeyDown={(event) => {
            if (busy) event.preventDefault();
          }}
        >
          <DialogHeader>
            <DialogTitleWithHelp help="令牌权限等同所选组织成员在当前组织的角色，原始值仅在签发后显示一次。">
              签发组织 API 令牌
            </DialogTitleWithHelp>
          </DialogHeader>

          <form
            onSubmit={(event) => void create(event)}
            className="flex min-h-0 flex-1 flex-col overflow-hidden"
          >
            <DialogBody>
              {formError && (
                <Alert variant="destructive">
                  <ConsoleIcon name="error" size={16} />
                  <AlertDescription>{formError}</AlertDescription>
                </Alert>
              )}

              <FormField
                id="api-token-name"
                label="名称"
                required
                disabled={busy}
              >
                {(controlProps) => (
                  <Input
                    {...controlProps}
                    ref={nameInputRef}
                    required
                    maxLength={120}
                    value={name}
                    disabled={busy}
                    onChange={(event) => setName(event.target.value)}
                    placeholder="例如：文档同步机器人"
                  />
                )}
              </FormField>

              <div className="grid gap-4 sm:grid-cols-2">
                <FormField
                  id="api-token-owner"
                  label="所属成员"
                  required
                  disabled={busy}
                >
                  {(controlProps) => (
                    <Select
                      value={owner || undefined}
                      onValueChange={setOwner}
                      disabled={busy || members.length === 0}
                    >
                      <SelectTrigger
                        id={controlProps.id}
                        aria-required={controlProps["aria-required"]}
                        className="w-full"
                      >
                        <SelectValue placeholder="选择组织成员…" />
                      </SelectTrigger>
                      <SelectContent>
                        {members.map((member) => (
                          <SelectItem key={member.userId} value={member.userId}>
                            {member.displayName}（{member.role}）
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  )}
                </FormField>

                <FormField
                  id="api-token-days"
                  label="有效期"
                  required
                  disabled={busy}
                >
                  {(controlProps) => (
                    <Select
                      value={String(days)}
                      onValueChange={(val) => setDays(Number(val))}
                      disabled={busy}
                    >
                      <SelectTrigger
                        id={controlProps.id}
                        aria-required={controlProps["aria-required"]}
                        className="w-full"
                      >
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="30">30 天</SelectItem>
                        <SelectItem value="90">90 天</SelectItem>
                        <SelectItem value="180">180 天</SelectItem>
                        <SelectItem value="365">365 天</SelectItem>
                      </SelectContent>
                    </Select>
                  )}
                </FormField>
              </div>

              <FormField
                id="api-token-access-scope"
                label="权限范围（accessScope）"
                required
                disabled={busy}
              >
                {() => (
                  <RadioGroup
                    value={accessScope}
                    onValueChange={(value) => {
                      if (!busy) {
                        setAccessScope(value as ApiTokenAccessScope);
                      }
                    }}
                    aria-label="选择 API 令牌权限范围"
                    className="grid gap-2.5 sm:grid-cols-2"
                  >
                    <Label
                      htmlFor="api-token-scope-read-write"
                      className={cn(
                        "flex flex-col items-start gap-1.5 rounded-lg border p-3 font-normal",
                        busy
                          ? "cursor-not-allowed opacity-60"
                          : "cursor-pointer hover:border-primary/40",
                        accessScope === "read_write"
                          ? "border-primary/50 bg-accent/40 ring-1 ring-primary/30"
                          : "border-border bg-surface",
                      )}
                    >
                      <div className="flex items-center gap-2">
                        <RadioGroupItem
                          id="api-token-scope-read-write"
                          value="read_write"
                          disabled={busy}
                        />
                        <span className="text-sm font-medium text-foreground">
                          读写（read_write）
                        </span>
                        <StatusBadge tone="warning" variant="outline">
                          默认
                        </StatusBadge>
                      </div>
                      <p className="text-xs leading-relaxed text-muted-foreground">
                        按成员角色开放 /api/v1/* 与 /mcp/v1 读写工具（MCP
                        写操作仅进草稿或提审）。
                      </p>
                    </Label>

                    <Label
                      htmlFor="api-token-scope-read-only"
                      className={cn(
                        "flex flex-col items-start gap-1.5 rounded-lg border p-3 font-normal",
                        busy
                          ? "cursor-not-allowed opacity-60"
                          : "cursor-pointer hover:border-primary/40",
                        accessScope === "read_only"
                          ? "border-primary/50 bg-accent/40 ring-1 ring-primary/30"
                          : "border-border bg-surface",
                      )}
                    >
                      <div className="flex items-center gap-2">
                        <RadioGroupItem
                          id="api-token-scope-read-only"
                          value="read_only"
                          disabled={busy}
                        />
                        <span className="text-sm font-medium text-foreground">
                          只读（read_only）
                        </span>
                        <StatusBadge tone="info" variant="outline">
                          只读检索
                        </StatusBadge>
                      </div>
                      <p className="text-xs leading-relaxed text-muted-foreground">
                        适合只读管理 MCP 检索与排查；对 /api/v1/* 与 /mcp/v1
                        写操作均全局阻断。
                      </p>
                    </Label>
                  </RadioGroup>
                )}
              </FormField>
            </DialogBody>

            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                disabled={busy}
                onClick={() => setCreateOpen(false)}
              >
                取消
              </Button>
              <Button
                type="submit"
                loading={busy}
                loadingText="正在签发…"
                disabled={busy || !name.trim() || !owner}
              >
                签发
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <ConfirmAction
        open={Boolean(revokeTarget)}
        onOpenChange={(nextOpen) => {
          if (!nextOpen && !revoking) {
            setRevokeTarget(null);
            setRevokeError(null);
          }
        }}
        title={revokeTarget ? `撤销令牌「${revokeTarget.name}」？` : "撤销令牌"}
        description="使用该令牌的第三方集成会立即收到 401，且无法恢复。"
        details={
          revokeError ? (
            <Alert variant="destructive">
              <ConsoleIcon name="error" size={16} />
              <AlertDescription>{revokeError}</AlertDescription>
            </Alert>
          ) : undefined
        }
        confirmLabel="确认撤销"
        confirmVariant="destructive"
        confirming={revoking}
        onConfirm={() => void confirmRevoke()}
        onCloseAutoFocus={(event) => {
          const opener = revokeOpenerRef.current;
          revokeOpenerRef.current = null;
          if (opener?.isConnected) {
            event.preventDefault();
            opener.focus();
          }
        }}
      />

      <ConfirmAction
        open={Boolean(purgeTarget)}
        onOpenChange={(nextOpen) => {
          if (!nextOpen && !purging) {
            setPurgeTarget(null);
            setPurgeError(null);
          }
        }}
        title={
          purgeTarget ? `删除令牌记录「${purgeTarget.name}」？` : "删除令牌记录"
        }
        description="该令牌已撤销、不再用于鉴权；删除后此记录将从列表中永久移除，且无法恢复。"
        details={
          purgeError ? (
            <Alert variant="destructive">
              <ConsoleIcon name="error" size={16} />
              <AlertDescription>{purgeError}</AlertDescription>
            </Alert>
          ) : undefined
        }
        confirmLabel="确认删除"
        confirmVariant="destructive"
        confirming={purging}
        onConfirm={() => void confirmPurge()}
        onCloseAutoFocus={(event) => {
          const opener = purgeOpenerRef.current;
          purgeOpenerRef.current = null;
          if (opener?.isConnected) {
            event.preventDefault();
            opener.focus();
          }
        }}
      />
    </>
  );
};
