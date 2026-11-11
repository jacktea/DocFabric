import React, { useCallback, useEffect, useMemo, useState } from "react";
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
  ViewEmptyState,
  ViewErrorState,
  ViewSkeleton,
} from "../common/ListStates.tsx";
import { viewErrorFrom, type ViewError } from "../common/listStates.ts";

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

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const page = await tokenService.list(organizationId);
      setTokens(page.items);
      const roster = await memberService.listMembers(
        organizationId,
        undefined,
        100,
      );
      setMembers(roster.items);
      if (!owner) {
        setOwner(
          roster.items.find((member) => member.role === "viewer")?.userId ??
            roster.items[0]?.userId ??
            "",
        );
      }
    } catch (err) {
      setError(viewErrorFrom(err));
    } finally {
      setLoading(false);
    }
  }, [tokenService, memberService, organizationId, owner]);

  useEffect(() => {
    void load();
    // owner is only a default selection; avoid reloading when it changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tokenService, memberService, organizationId]);

  const create = async (event: React.FormEvent) => {
    event.preventDefault();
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
      setFormError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const revoke = async (token: OrganizationApiToken) => {
    if (
      !window.confirm(
        `撤销令牌「${token.name}」？使用该令牌的第三方集成会立即收到 401。`,
      )
    ) {
      return;
    }
    try {
      await tokenService.revoke(organizationId, token.tokenId);
      setTokens((current) =>
        current.map((item) =>
          item.tokenId === token.tokenId
            ? { ...item, revokedAt: new Date().toISOString() }
            : item,
        ),
      );
      setNotice(`已撤销「${token.name}」。`);
    } catch (err) {
      setNotice((err as Error).message);
    }
  };

  const copy = async () => {
    if (!rawToken) return;
    try {
      await navigator.clipboard.writeText(rawToken);
      setNotice("已复制到剪贴板。");
    } catch {
      setNotice("复制失败；请手动选择令牌文本。");
    }
  };

  if (loading) return <ViewSkeleton label="正在加载 API 令牌" />;
  if (error) {
    return (
      <ViewErrorState
        error={error}
        title="无法加载 API 令牌"
        onRetry={() => void load()}
      />
    );
  }

  return (
    <div className="flex-1 flex flex-col overflow-hidden bg-slate-50">
      <div className="px-6 py-4 bg-white border-b border-slate-200 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-lg font-semibold text-slate-800">API 令牌</h1>
          <p className="text-xs text-slate-500 mt-1 max-w-2xl leading-relaxed">
            供第三方集成使用 Bearer
            令牌；令牌只在本组织范围内生效，权限等同所选成员在当前组织的角色。控制台本身使用登录会话，不使用这些令牌。
          </p>
        </div>
        <button
          type="button"
          className="px-3 py-2 rounded-lg bg-brand-600 hover:bg-brand-700 text-white text-xs font-semibold"
          onClick={() => {
            setCreateOpen(true);
            setFormError(null);
          }}
        >
          签发令牌
        </button>
      </div>

      {notice && (
        <div
          role="status"
          className="px-6 py-2 bg-emerald-50 text-emerald-800 text-xs border-b border-emerald-200"
        >
          {notice}
        </div>
      )}

      {rawToken && (
        <div className="px-6 py-3 bg-amber-50 border-b border-amber-200 text-xs text-amber-900 space-y-2">
          <div className="font-semibold">原始令牌只显示一次</div>
          <div className="flex flex-col sm:flex-row gap-2">
            <code className="flex-1 break-all bg-white border border-amber-200 rounded-lg px-3 py-2 font-mono">
              {rawToken}
            </code>
            <button
              type="button"
              onClick={() => void copy()}
              className="px-3 py-2 rounded-lg bg-amber-600 text-white font-semibold"
            >
              复制
            </button>
            <button
              type="button"
              onClick={() => setRawToken(null)}
              className="px-3 py-2 rounded-lg border border-amber-300 text-amber-800"
            >
              我已保存
            </button>
          </div>
        </div>
      )}

      {createOpen && (
        <form
          onSubmit={(event) => void create(event)}
          className="px-6 py-4 bg-white border-b border-slate-200 flex flex-col gap-3 sm:flex-row sm:items-end"
        >
          <label className="flex flex-col gap-1 text-xs text-slate-600">
            名称
            <input
              required
              maxLength={120}
              value={name}
              onChange={(event) => setName(event.target.value)}
              placeholder="例如：文档同步机器人"
              className="w-full sm:w-56 px-2.5 py-2 rounded-lg border border-slate-200 text-xs"
              autoFocus
            />
          </label>
          <label className="flex flex-col gap-1 text-xs text-slate-600">
            所属成员
            <select
              required
              value={owner}
              onChange={(event) => setOwner(event.target.value)}
              className="w-full sm:w-56 px-2.5 py-2 rounded-lg border border-slate-200 text-xs"
            >
              {members.map((member) => (
                <option key={member.userId} value={member.userId}>
                  {member.displayName}（{member.role}）
                </option>
              ))}
            </select>
          </label>
          <label className="flex flex-col gap-1 text-xs text-slate-600">
            有效期
            <select
              value={days}
              onChange={(event) => setDays(Number(event.target.value))}
              className="w-full sm:w-32 px-2.5 py-2 rounded-lg border border-slate-200 text-xs"
            >
              <option value={30}>30 天</option>
              <option value={90}>90 天</option>
              <option value={180}>180 天</option>
              <option value={365}>365 天</option>
            </select>
          </label>
          <div className="flex gap-2">
            <button
              type="submit"
              disabled={busy || !name.trim() || !owner}
              className="px-3 py-2 rounded-lg bg-brand-600 text-white text-xs font-semibold disabled:opacity-50"
            >
              {busy ? "正在签发…" : "签发"}
            </button>
            <button
              type="button"
              className="px-3 py-2 rounded-lg border border-slate-200 text-xs font-medium text-slate-700"
              onClick={() => setCreateOpen(false)}
            >
              取消
            </button>
          </div>
          {formError && (
            <p role="alert" className="text-xs text-rose-700">
              {formError}
            </p>
          )}
        </form>
      )}

      <div className="flex-1 overflow-y-auto p-6">
        {tokens.length === 0 ? (
          <ViewEmptyState
            icon="lock"
            title="还没有 API 令牌"
            hint="签发后原始令牌只显示一次；控制台登录不使用 API 令牌。"
            primary={{ label: "签发令牌", onClick: () => setCreateOpen(true) }}
          />
        ) : (
          <ul className="space-y-2">
            {tokens.map((token) => {
              const revoked = Boolean(token.revokedAt);
              return (
                <li
                  key={token.tokenId}
                  className="bg-white border border-slate-200 rounded-xl px-4 py-3 flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between"
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="text-sm font-medium text-slate-800">
                        {token.name}
                      </span>
                      <span
                        className={`text-[11px] px-2 py-0.5 rounded-full border ${
                          revoked
                            ? "bg-slate-100 text-slate-600 border-slate-200"
                            : "bg-emerald-50 text-emerald-700 border-emerald-200"
                        }`}
                      >
                        {revoked ? "已撤销" : "有效"}
                      </span>
                    </div>
                    <p className="text-[11px] text-slate-500 mt-1">
                      前缀 <code className="font-mono">{token.prefix}…</code> ·
                      所有者 {token.userDisplayName} · 到期{" "}
                      {new Date(token.expiresAt).toLocaleDateString()}
                    </p>
                  </div>
                  {!revoked && (
                    <button
                      type="button"
                      className="px-2.5 py-1.5 rounded-lg border border-rose-200 text-xs font-medium text-rose-700"
                      onClick={() => void revoke(token)}
                    >
                      撤销
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </div>
  );
};
