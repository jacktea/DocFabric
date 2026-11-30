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
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Input,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@docfabric/ui";
import type { Organization } from "../../types.ts";
import {
  FixtureOrganizationMemberService,
  HttpOrganizationMemberService,
  type CoreOrganizationMember,
} from "../../services/organizationMemberService.ts";
import {
  FixtureApiTokenService,
  HttpApiTokenService,
  type ApiTokenService,
  type OrganizationApiToken,
} from "../../services/apiTokenService.ts";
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
  FormField,
  ListPage,
  Section,
  StatusBadge,
  TableRowActions,
  type DataTableColumn,
} from "../patterns/index.ts";

/**
 * Organization-scoped API tokens for third-party Bearer integrations
 * (P7-T009/ADR-043). The console itself never uses these tokens.
 */
export const ApiTokensView: React.FC<{
  currentOrg: Organization;
  demo?: boolean;
}> = ({ currentOrg, demo = false }) => {
  const organizationId = demo ? "org-1" : currentOrg.id;
  const tokenService = useMemo<ApiTokenService>(
    () => (demo ? new FixtureApiTokenService() : new HttpApiTokenService()),
    [demo],
  );
  const memberService = useMemo(
    () =>
      demo
        ? new FixtureOrganizationMemberService({ organizationId: "org-1" })
        : new HttpOrganizationMemberService(),
    [demo],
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
  const [busy, setBusy] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const [revokeTarget, setRevokeTarget] = useState<OrganizationApiToken | null>(
    null,
  );
  const [revoking, setRevoking] = useState(false);
  const [revokeError, setRevokeError] = useState<string | null>(null);

  const loadSeqRef = useRef(0);
  const nameInputRef = useRef<HTMLInputElement>(null);
  const createOpenerRef = useRef<HTMLElement | null>(null);
  const revokeOpenerRef = useRef<HTMLElement | null>(null);

  const load = useCallback(async () => {
    const seq = ++loadSeqRef.current;
    setLoading(true);
    setError(null);
    try {
      const page = await tokenService.list(organizationId);
      if (seq !== loadSeqRef.current) return;
      const roster = await memberService.listMembers(
        organizationId,
        undefined,
        100,
      );
      if (seq !== loadSeqRef.current) return;
      setTokens(page.items);
      setMembers(roster.items);
      setOwner(
        (current) =>
          current ||
          (roster.items.find((member) => member.role === "viewer")?.userId ??
            roster.items[0]?.userId ??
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
    setRevokeTarget(null);
    setRevokeError(null);
    void load();
  }, [load]);

  const openCreateDialog = (trigger?: HTMLElement | null) => {
    createOpenerRef.current =
      trigger ?? (document.activeElement as HTMLElement | null);
    setFormError(null);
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
      });
      setRawToken(result.token);
      setTokens((current) => [result.apiToken, ...current]);
      setCreateOpen(false);
      setName("");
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

  const copy = async () => {
    if (!rawToken) return;
    if (await copyTextToClipboard(rawToken)) {
      setNotice("已复制到剪贴板。");
    } else {
      setNotice("复制失败；请手动选择令牌文本。");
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
                ? []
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
            <DialogTitle>签发组织 API 令牌</DialogTitle>
            <DialogDescription>
              令牌权限等同所选组织成员在当前组织的角色，原始值仅在签发后显示一次。
            </DialogDescription>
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
    </>
  );
};
