import { useEffect, useRef, useState, type FormEvent } from "react";
import { useAuth } from "../../auth/AuthProvider.tsx";
import {
  OrganizationProfileError,
  organizationProfileService,
  type OrganizationProfileScope,
  type TaggedOrganizationProfile,
  type UpdateOrganizationProfile,
} from "../../services/organizationProfileService.ts";
import { OverlayDialog } from "../common/OverlayDialog.tsx";
import { Icon } from "../common/Icon.tsx";
import { ORG_NAV_ITEMS } from "../../fixtures/mockData.ts";

type Draft = Required<UpdateOrganizationProfile>;
type Field = keyof Draft;

const empty: Draft = { name: "", description: "" };
const fieldLabels: Record<Field, string> = {
  name: "组织名称",
  description: "组织描述",
};

function errorMessage(error: unknown) {
  switch (error instanceof OrganizationProfileError ? error.status : null) {
    case 401:
      return "登录已失效，请重新登录。";
    case 403:
      return "当前账号没有此操作权限。";
    case 404:
      return "组织资料不可用。";
    case 412:
      return "组织资料已被其他人修改。本地输入已保留。";
    case 422:
      return "服务器未接受这些资料，请检查输入。";
    case 409:
    case 428:
      return "组织资料状态已变化。请查看最新资料后再保存。";
    default:
      return "无法完成请求，请检查连接后重试。";
  }
}

function fieldsFrom(error: OrganizationProfileError): Partial<Draft> {
  const fields: Partial<Draft> = {};
  for (const issue of error.problem?.errors ?? []) {
    if (issue.pointer === "/name")
      fields.name = "请输入有效的组织名称，最多 200 个字符。";
    if (issue.pointer === "/description")
      fields.description = "请输入有效的纯文本描述，最多 2000 个字符。";
  }
  return fields;
}

export function OrganizationSettings({
  scope,
  href,
  navigate,
  registerLeave,
}: {
  scope: OrganizationProfileScope | null;
  href: (nav: string) => string;
  navigate: (nav: string) => void;
  registerLeave: (check: (() => boolean) | null) => void;
}) {
  const organizationId = scope?.organizationId;
  const principalId = scope?.principalId;
  const { refreshOrganizationNames } = useAuth();
  const requestScope = useRef<AbortController | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const [basis, setBasis] = useState<TaggedOrganizationProfile | null>(null);
  const [draft, setDraft] = useState<Draft>(empty);
  const [loading, setLoading] = useState(!!organizationId);
  const [saving, setSaving] = useState(false);
  const writePending = useRef(false);
  const [saved, setSaved] = useState(false);
  const [revoked, setRevoked] = useState(false);
  const [error, setError] = useState("");
  const [fields, setFields] = useState<Partial<Draft>>({});
  const [conflict, setConflict] = useState(false);
  const [latest, setLatest] = useState<TaggedOrganizationProfile | null>(null);
  const [readingLatest, setReadingLatest] = useState(false);
  const [reloadConfirm, setReloadConfirm] = useState(false);
  const [syncFailed, setSyncFailed] = useState(false);
  const [clipboardMessage, setClipboardMessage] = useState("");

  const dirty =
    !!basis &&
    (draft.name !== basis.profile.name ||
      draft.description !== basis.profile.description);
  const canWrite =
    basis?.profile.authorization.role === "administrator" && !revoked;

  function install(tagged: TaggedOrganizationProfile) {
    setBasis(tagged);
    setDraft({
      name: tagged.profile.name,
      description: tagged.profile.description,
    });
    setRevoked(false);
    setError("");
    setFields({});
    setConflict(false);
    setLatest(null);
  }

  async function load(verified: OrganizationProfileScope, signal: AbortSignal) {
    setLoading(true);
    setError("");
    try {
      const result = await organizationProfileService.read(verified, signal);
      if (!signal.aborted) install(result);
    } catch (failure) {
      if (!signal.aborted) setError(errorMessage(failure));
    } finally {
      if (!signal.aborted) setLoading(false);
    }
  }

  useEffect(() => {
    const controller = new AbortController();
    requestScope.current = controller;
    if (organizationId && principalId) {
      void load({ organizationId, principalId }, controller.signal);
    }
    heading.current?.focus({ preventScroll: true });
    return () => controller.abort();
  }, [organizationId, principalId]);

  useEffect(() => {
    registerLeave(
      () =>
        !writePending.current &&
        (!dirty || window.confirm("离开会丢弃未保存的组织资料。确认离开？")),
    );
    return () => registerLeave(null);
  }, [dirty, registerLeave]);

  useEffect(() => {
    if (!dirty && !saving) return;
    const beforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = true;
    };
    window.addEventListener("beforeunload", beforeUnload);
    return () => window.removeEventListener("beforeunload", beforeUnload);
  }, [dirty, saving]);

  function handleFailure(failure: unknown) {
    setError(errorMessage(failure));
    if (!(failure instanceof OrganizationProfileError)) return;
    if ([409, 412, 428].includes(failure.status)) setConflict(true);
    if (failure.status === 422) setFields(fieldsFrom(failure));
    if (failure.status === 403) setRevoked(true);
    if (failure.status === 401 || failure.status === 404) {
      setBasis(null);
      setDraft(empty);
      setLatest(null);
    }
  }

  async function syncNames(signal: AbortSignal) {
    try {
      await refreshOrganizationNames();
      if (!signal.aborted) setSyncFailed(false);
    } catch {
      if (!signal.aborted) setSyncFailed(true);
    }
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    const signal = requestScope.current?.signal;
    if (
      !scope ||
      !signal ||
      !basis ||
      !canWrite ||
      !dirty ||
      writePending.current ||
      conflict
    )
      return;
    const body: UpdateOrganizationProfile = {};
    if (draft.name !== basis.profile.name) body.name = draft.name;
    if (draft.description !== basis.profile.description)
      body.description = draft.description;
    const invalid: Partial<Draft> = {};
    if (
      body.name !== undefined &&
      (!body.name.trim() ||
        [...body.name].length > 200 ||
        body.name.includes("\0"))
    ) {
      invalid.name = "请输入组织名称，最多 200 个字符。";
    }
    if (
      body.description !== undefined &&
      ([...body.description].length > 2000 || body.description.includes("\0"))
    ) {
      invalid.description = "请输入最多 2000 个字符的纯文本描述。";
    }
    setFields(invalid);
    if (Object.keys(invalid).length) {
      setError("请检查标出的字段。");
      return;
    }
    writePending.current = true;
    setSaving(true);
    setError("");
    setSaved(false);
    try {
      const result = await organizationProfileService.update(
        scope,
        basis.etag,
        body,
        signal,
      );
      if (signal.aborted) return;
      install(result);
      setSaved(true);
      await syncNames(signal);
    } catch (failure) {
      if (!signal.aborted) handleFailure(failure);
    } finally {
      writePending.current = false;
      if (!signal.aborted) setSaving(false);
    }
  }

  async function readLatest() {
    const signal = requestScope.current?.signal;
    if (!scope || !signal || readingLatest) return;
    setReadingLatest(true);
    setLatest(null);
    try {
      const result = await organizationProfileService.read(scope, signal);
      if (!signal.aborted) {
        setLatest(result);
        setError("");
        if (result.profile.authorization.role !== "administrator")
          setRevoked(true);
      }
    } catch (failure) {
      if (!signal.aborted) handleFailure(failure);
    } finally {
      if (!signal.aborted) setReadingLatest(false);
    }
  }

  async function copy(value: string) {
    try {
      await navigator.clipboard.writeText(value);
      setClipboardMessage("已复制。");
    } catch {
      setClipboardMessage("无法访问剪贴板，请从字段复制。");
    }
  }

  function edit(field: Field, value: string) {
    setDraft((current) => ({ ...current, [field]: value }));
    setFields((current) => ({ ...current, [field]: undefined }));
    setSaved(false);
  }

  return (
    <main className="console-page flex-1 min-w-0 overflow-y-auto">
      <div className="console-container">
        <header className="space-y-1">
          <h1 ref={heading} tabIndex={-1} className="console-page-title">
            组织设置
          </h1>
          <p className="console-muted text-sm">维护组织基本资料</p>
        </header>
        <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
          <section
            aria-labelledby="org-profile-heading"
            className="console-panel min-w-0 p-4 sm:p-5 space-y-4"
          >
            <h2 id="org-profile-heading" className="text-base font-semibold">
              基本资料
            </h2>
            <div
              role="alert"
              className={
                error
                  ? "rounded-lg border border-[var(--console-line)] p-3 text-sm"
                  : undefined
              }
            >
              {error}
            </div>
            {!scope ? (
              <p className="console-muted text-sm">
                登录组织后可查看基本资料。
              </p>
            ) : loading ? (
              <div role="status" className="space-y-3 text-sm console-muted">
                <p>正在加载组织资料…</p>
                <div
                  aria-hidden="true"
                  className="h-9 rounded-lg bg-[var(--console-hover)]"
                />
                <div
                  aria-hidden="true"
                  className="h-20 rounded-lg bg-[var(--console-hover)]"
                />
              </div>
            ) : !basis ? (
              <button
                type="button"
                className="console-button"
                onClick={() => {
                  const signal = requestScope.current?.signal;
                  if (signal) void load(scope, signal);
                }}
              >
                重试
              </button>
            ) : (
              <form
                noValidate
                onSubmit={(event) => void save(event)}
                className="space-y-4"
              >
                {!canWrite && (
                  <p className="console-muted text-sm">
                    仅组织管理员可以编辑基本资料。
                  </p>
                )}
                {(["name", "description"] as const).map((field) => {
                  const id = `org-profile-${field}`;
                  const props = {
                    id,
                    value: draft[field],
                    readOnly: !canWrite || saving,
                    className: "console-input w-full text-sm",
                    "aria-invalid": !!fields[field],
                    "aria-describedby": fields[field]
                      ? `${id}-error`
                      : undefined,
                  };
                  return (
                    <div key={field} className="space-y-1">
                      <label htmlFor={id} className="block text-sm font-medium">
                        {fieldLabels[field]}
                      </label>
                      {field === "name" ? (
                        <input
                          {...props}
                          required
                          onChange={(event) => edit(field, event.target.value)}
                        />
                      ) : (
                        <textarea
                          {...props}
                          rows={4}
                          placeholder="未填写描述"
                          onChange={(event) => edit(field, event.target.value)}
                        />
                      )}
                      {fields[field] && (
                        <p id={`${id}-error`} className="text-sm">
                          {fields[field]}
                        </p>
                      )}
                    </div>
                  );
                })}
                <div className="space-y-1">
                  <label
                    htmlFor="org-profile-id"
                    className="block text-sm font-medium"
                  >
                    组织 ID
                  </label>
                  <div className="flex gap-2">
                    <input
                      id="org-profile-id"
                      className="console-input min-w-0 w-full font-mono"
                      value={basis.profile.organizationId}
                      readOnly
                    />
                    <button
                      type="button"
                      className="console-button shrink-0"
                      onClick={() => void copy(basis.profile.organizationId)}
                    >
                      复制 ID
                    </button>
                  </div>
                </div>
                {conflict && (
                  <div className="space-y-3 border-t border-[var(--console-line)] pt-4">
                    <div className="flex flex-wrap gap-2">
                      <button
                        type="button"
                        className="console-button"
                        onClick={() =>
                          void copy(`${draft.name}\n${draft.description}`)
                        }
                      >
                        复制本地值
                      </button>
                      <button
                        type="button"
                        className="console-button"
                        disabled={readingLatest}
                        onClick={() => void readLatest()}
                      >
                        {readingLatest ? "正在读取…" : "查看最新资料"}
                      </button>
                    </div>
                    {latest && (
                      <div className="space-y-3">
                        <dl
                          aria-label="最新组织资料"
                          className="space-y-2 text-sm"
                        >
                          <div>
                            <dt className="console-muted">最新名称</dt>
                            <dd className="break-words">
                              {latest.profile.name}
                            </dd>
                          </div>
                          <div>
                            <dt className="console-muted">最新描述</dt>
                            <dd className="whitespace-pre-wrap break-words">
                              {latest.profile.description || "未填写"}
                            </dd>
                          </div>
                        </dl>
                        <button
                          type="button"
                          className="console-button"
                          onClick={() => setReloadConfirm(true)}
                        >
                          重新载入最新资料
                        </button>
                      </div>
                    )}
                  </div>
                )}
                <div role="status" className="text-sm console-muted">
                  {saving
                    ? "正在保存组织资料…"
                    : saved
                      ? "组织资料已保存。"
                      : ""}
                  {clipboardMessage && (
                    <span className="block">{clipboardMessage}</span>
                  )}
                </div>
                {syncFailed && (
                  <div className="space-y-2">
                    <p role="alert" className="text-sm">
                      暂时无法刷新组织名称。
                    </p>
                    <button
                      type="button"
                      className="console-button"
                      onClick={() => {
                        const signal = requestScope.current?.signal;
                        if (signal) void syncNames(signal);
                      }}
                    >
                      重试刷新名称
                    </button>
                  </div>
                )}
                {canWrite && (
                  <div className="flex flex-wrap justify-end gap-2 border-t border-[var(--console-line)] pt-4">
                    <button
                      type="button"
                      className="console-button"
                      disabled={!dirty || saving || conflict}
                      onClick={() => install(basis)}
                    >
                      取消修改
                    </button>
                    <button
                      type="submit"
                      className="console-button console-button-primary"
                      disabled={!dirty || saving || conflict}
                    >
                      保存修改
                    </button>
                  </div>
                )}
              </form>
            )}
          </section>
          <section
            aria-labelledby="org-management-heading"
            className="console-panel space-y-3 p-4 sm:p-5"
          >
            <h2 id="org-management-heading" className="text-base font-semibold">
              管理入口
            </h2>
            <ul className="space-y-1">
              {ORG_NAV_ITEMS.filter(
                ({ id }) => id !== "projects" && id !== "settings",
              ).map(({ id, label, icon }) => (
                <li key={id}>
                  <a
                    href={href(id)}
                    className="console-nav-item"
                    onClick={(event) => {
                      if (
                        event.metaKey ||
                        event.ctrlKey ||
                        event.shiftKey ||
                        event.altKey
                      )
                        return;
                      event.preventDefault();
                      navigate(id);
                    }}
                  >
                    <span className="flex items-center gap-2">
                      <Icon name={icon} size={16} />
                      {id === "integrations" ? "身份集成" : label}
                    </span>
                    <Icon
                      name="chevron_right"
                      size={16}
                      className="console-muted"
                    />
                  </a>
                </li>
              ))}
            </ul>
          </section>
        </div>
      </div>
      {reloadConfirm && latest && (
        <OverlayDialog
          label="确认重新载入"
          onClose={() => setReloadConfirm(false)}
        >
          <div className="p-5 space-y-4">
            <h2 className="text-base font-semibold">重新载入最新资料？</h2>
            <p className="console-muted text-sm">
              重新载入会丢弃当前表单中的本地修改。
            </p>
            <div className="flex flex-wrap justify-end gap-2">
              <button
                type="button"
                className="console-button"
                onClick={() => setReloadConfirm(false)}
              >
                保留本地修改
              </button>
              <button
                type="button"
                className="console-button console-button-primary"
                onClick={() => {
                  install(latest);
                  setReloadConfirm(false);
                  heading.current?.focus();
                  const signal = requestScope.current?.signal;
                  if (signal) void syncNames(signal);
                }}
              >
                确认重新载入
              </button>
            </div>
          </div>
        </OverlayDialog>
      )}
    </main>
  );
}
