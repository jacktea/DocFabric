import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Alert,
  AlertAction,
  AlertDescription,
  Button,
  Card,
  CardContent,
  ConsoleIcon,
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Field,
  FieldDescription,
  FieldLabel,
  Input,
  Switch,
} from "@docfabric/ui";
import type { Organization } from "../../types.ts";
import {
  FixtureSiteRuntimeService,
  HttpSiteRuntimeService,
  MANAGED_RENDERER_ENV,
  SiteRuntimeError,
  canonicalizeRuntimeUrlInput,
  createBodyFromDraft,
  describeRuntimeHealth,
  describeSiteRuntimeProblem,
  maskSiteRuntimeForViewer,
  runtimeDraftErrors,
  runtimeDraftFrom,
  runtimeFieldErrorsFromProblem,
  updateBodyFromDraft,
  visibleInternalUrl,
  type RuntimeHealthTone,
  type SiteRuntime,
  type SiteRuntimeDraft,
  type SiteRuntimeDraftErrors,
  type SiteRuntimeHealthResult,
  type SiteRuntimeService,
  type TaggedSiteRuntime,
  type UpdateSiteRuntime,
} from "../../services/siteRuntimeService.ts";
import { viewErrorFrom, type ViewError } from "../common/listStates.ts";
import {
  AsyncState,
  ConfirmAction,
  CopyableId,
  copyTextToClipboard,
  FormActions,
  FormField,
  ListPage,
  OverlayFocusRestorer,
  Section,
  StatusBadge,
  type StatusTone,
} from "../patterns/index.ts";
import { SelectControl } from "../patterns/SelectControl.tsx";

const HEALTH_TONE: Record<RuntimeHealthTone, StatusTone> = {
  healthy: "success",
  unhealthy: "danger",
  external: "neutral",
  pending: "info",
  unchecked: "neutral",
};

const KIND_LABEL: Record<SiteRuntime["kind"], string> = {
  managed_multi_site: "托管多站点",
  external_static: "外部静态",
};

const ROUTING_LABEL: Record<SiteRuntime["routingMode"], string> = {
  path: "路径模式 /s/{slug}",
  subdomain: "子域名模式 {slug}.{host}",
};

const EMPTY_CREATE_DRAFT: SiteRuntimeDraft = {
  name: "",
  kind: "managed_multi_site",
  publicBaseUrl: "",
  routingMode: "path",
  internalUrl: "",
  isDefault: false,
  state: "active",
};

interface RuntimeCardProps {
  runtime: SiteRuntime;
  canManage: boolean;
  health: SiteRuntimeHealthResult | "pending" | undefined;
  healthError: string | undefined;
  busy: boolean;
  onCheckHealth: () => void;
  onEdit: () => void;
  onSetDefault: () => void;
  onDisable: () => void;
}

const RuntimeCard: React.FC<RuntimeCardProps> = ({
  runtime,
  canManage,
  health,
  healthError,
  busy,
  onCheckHealth,
  onEdit,
  onSetDefault,
  onDisable,
}) => {
  const summary = describeRuntimeHealth(health);
  const internalUrl = visibleInternalUrl(runtime, canManage);
  return (
    <Card className="min-w-0 gap-0 overflow-hidden py-0 shadow-xs">
      <CardContent className="min-w-0 space-y-4 p-4 sm:p-5">
        <div className="flex min-w-0 flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="flex min-w-0 flex-wrap items-center gap-2">
              <h3 className="min-w-0 truncate text-[15px] font-semibold text-foreground">
                {runtime.name}
              </h3>
              {runtime.isDefault && (
                <StatusBadge tone="accent" dot>
                  组织默认
                </StatusBadge>
              )}
              <StatusBadge
                tone={runtime.state === "active" ? "success" : "neutral"}
              >
                {runtime.state === "active" ? "活跃" : "停用"}
              </StatusBadge>
            </div>
            <p className="mt-1 text-xs text-muted-foreground">
              {KIND_LABEL[runtime.kind]} · 托管站点 {runtime.siteCount}
            </p>
          </div>
          <div className="flex shrink-0 flex-wrap items-center gap-2">
            {canManage && (
              <Button
                type="button"
                size="sm"
                variant="outline"
                loading={health === "pending"}
                loadingText="探活中…"
                disabled={busy}
                onClick={onCheckHealth}
              >
                <ConsoleIcon name="sync" size={14} />
                测试连通性
              </Button>
            )}
            {canManage && (
              <Button
                type="button"
                size="sm"
                variant="ghost"
                disabled={busy}
                onClick={onEdit}
              >
                编辑
              </Button>
            )}
            {canManage && runtime.state === "active" && !runtime.isDefault && (
              <Button
                type="button"
                size="sm"
                variant="ghost"
                disabled={busy}
                onClick={onSetDefault}
              >
                设为默认
              </Button>
            )}
            {canManage && runtime.state === "active" && (
              <Button
                type="button"
                size="sm"
                variant="ghost"
                className="text-destructive"
                disabled={busy}
                onClick={onDisable}
              >
                停用
              </Button>
            )}
          </div>
        </div>

        <dl className="grid min-w-0 gap-3 text-[13px] sm:grid-cols-2">
          <div className="min-w-0">
            <dt className="text-xs font-medium text-muted-foreground">
              对外访问基址
            </dt>
            <dd className="mt-0.5 min-w-0">
              <CopyableId
                value={runtime.publicBaseUrl}
                label="对外访问基址"
                truncate={false}
                className="max-w-full"
              />
            </dd>
          </div>
          <div className="min-w-0">
            <dt className="text-xs font-medium text-muted-foreground">
              路由模式
            </dt>
            <dd className="mt-0.5 break-words text-foreground">
              {ROUTING_LABEL[runtime.routingMode]}
            </dd>
          </div>
          {canManage && internalUrl && (
            <div className="min-w-0">
              <dt className="text-xs font-medium text-muted-foreground">
                内网地址（仅组织管理员可见）
              </dt>
              <dd className="mt-0.5 min-w-0">
                <CopyableId
                  value={internalUrl}
                  label="内网地址"
                  truncate={false}
                  className="max-w-full"
                />
              </dd>
            </div>
          )}
          <div className="min-w-0">
            <dt className="text-xs font-medium text-muted-foreground">
              最近探活
            </dt>
            <dd className="mt-0.5 flex min-w-0 flex-wrap items-center gap-2">
              <StatusBadge tone={HEALTH_TONE[summary.tone]} dot>
                {summary.label}
              </StatusBadge>
              <span className="min-w-0 break-words text-xs text-muted-foreground">
                {healthError ?? summary.detail}
              </span>
            </dd>
          </div>
        </dl>

        <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
          <span className="min-w-0 break-words">
            运行时 ID <CopyableId value={runtime.runtimeId} label="运行时 ID" />
          </span>
          <span className="break-words">
            更新于 {new Date(runtime.updatedAt).toLocaleString("zh-CN")}
          </span>
        </div>
      </CardContent>
    </Card>
  );
};

interface RuntimeEditorDialogProps {
  mode: "create" | "edit";
  runtime: SiteRuntime | null;
  organizationId: string;
  service: SiteRuntimeService;
  onClose: () => void;
  onSaved: (tagged: TaggedSiteRuntime) => void;
}

/**
 * Create/edit dialog. Opens for Organization administrators only.
 * A 412 never rewrites the local draft: the caller keeps editing, can compare
 * the latest representation, and only an explicit confirmed reload replaces
 * the form. Closing an overlay restores focus through `OverlayFocusRestorer`.
 */
const RuntimeEditorDialog: React.FC<RuntimeEditorDialogProps> = ({
  mode,
  runtime,
  organizationId,
  service,
  onClose,
  onSaved,
}) => {
  const [basis, setBasis] = useState<TaggedSiteRuntime | null>(null);
  const [draft, setDraft] = useState<SiteRuntimeDraft>(() =>
    runtime ? runtimeDraftFrom(runtime) : EMPTY_CREATE_DRAFT,
  );
  const [loadingBasis, setLoadingBasis] = useState(mode === "edit");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [fields, setFields] = useState<SiteRuntimeDraftErrors>({});
  const [conflict, setConflict] = useState(false);
  const [latest, setLatest] = useState<TaggedSiteRuntime | null>(null);
  const [readingLatest, setReadingLatest] = useState(false);
  const [reloadConfirm, setReloadConfirm] = useState(false);
  const [discardConfirm, setDiscardConfirm] = useState(false);
  const nameRef = useRef<HTMLInputElement>(null);
  const baseUrlRef = useRef<HTMLInputElement>(null);
  const internalRef = useRef<HTMLInputElement>(null);
  const reloadButtonRef = useRef<HTMLButtonElement>(null);
  const reloadFocusPending = useRef(false);
  const wasReloadConfirmOpen = useRef(false);

  useEffect(() => {
    if (wasReloadConfirmOpen.current && !reloadConfirm) {
      if (reloadFocusPending.current) {
        reloadFocusPending.current = false;
        nameRef.current?.focus();
      } else {
        reloadButtonRef.current?.focus();
      }
    }
    wasReloadConfirmOpen.current = reloadConfirm;
  }, [reloadConfirm]);

  useEffect(() => {
    if (mode !== "edit" || !runtime) {
      setLoadingBasis(false);
      return;
    }
    let cancelled = false;
    setLoadingBasis(true);
    setError("");
    void (async () => {
      try {
        const tagged = await service.get(organizationId, runtime.runtimeId);
        if (cancelled) return;
        setBasis(tagged);
        setDraft(runtimeDraftFrom(tagged.runtime));
      } catch (failure) {
        if (cancelled) return;
        setError(
          failure instanceof SiteRuntimeError
            ? describeSiteRuntimeProblem(
                failure.status,
                failure.problem?.code,
                failure.problem?.errors?.[0]?.pointer,
              )
            : "无法读取运行时的最新版本。",
        );
      } finally {
        if (!cancelled) setLoadingBasis(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [mode, runtime, organizationId, service]);

  const baselineDraft = basis
    ? runtimeDraftFrom(basis.runtime)
    : EMPTY_CREATE_DRAFT;
  const dirty =
    !loadingBasis &&
    (Object.keys(draft) as (keyof SiteRuntimeDraft)[]).some(
      (key) => draft[key] !== baselineDraft[key],
    );

  function focusFirstError(invalid: SiteRuntimeDraftErrors) {
    if (invalid.name) nameRef.current?.focus();
    else if (invalid.publicBaseUrl) baseUrlRef.current?.focus();
    else if (invalid.internalUrl) internalRef.current?.focus();
  }

  /**
   * Save failures never reset the draft. 412 keeps the form and exposes
   * compare/reload; 422 focuses field errors; 409 keeps the chosen values so
   * an administrator can set another default first.
   */
  function handleEditorFailure(failure: unknown) {
    if (!(failure instanceof SiteRuntimeError)) {
      setError("无法完成请求，请检查连接后重试。");
      return;
    }
    const message = describeSiteRuntimeProblem(
      failure.status,
      failure.problem?.code,
      failure.problem?.errors?.[0]?.pointer,
    );
    setError(message);
    if (failure.status === 412) {
      setConflict(true);
      return;
    }
    if (failure.status === 422) {
      const invalid = runtimeFieldErrorsFromProblem(failure.problem);
      setFields(invalid);
      focusFirstError(invalid);
    }
  }

  async function readLatest() {
    setReadingLatest(true);
    setLatest(null);
    setError("");
    try {
      const tagged = await service.get(organizationId, runtime!.runtimeId);
      setLatest(tagged);
    } catch (failure) {
      if (failure instanceof SiteRuntimeError) {
        setError(
          describeSiteRuntimeProblem(
            failure.status,
            failure.problem?.code,
            failure.problem?.errors?.[0]?.pointer,
          ),
        );
      } else {
        setError("无法读取运行时的最新版本。");
      }
    } finally {
      setReadingLatest(false);
    }
  }

  function installLatest() {
    if (!latest) return;
    setBasis(latest);
    setDraft(runtimeDraftFrom(latest.runtime));
    setConflict(false);
    setLatest(null);
    setError("");
    setFields({});
  }

  function requestClose() {
    if (saving) return;
    if (dirty) {
      setDiscardConfirm(true);
      return;
    }
    onClose();
  }

  async function submit() {
    if (saving || loadingBasis || conflict) return;
    const invalid = runtimeDraftErrors(draft, mode);
    setFields(invalid);
    if (Object.keys(invalid).length) {
      setError("请检查标出的字段。");
      focusFirstError(invalid);
      return;
    }
    if (mode === "edit" && !basis) {
      setError("尚未读取到最新的运行时版本，无法保存。");
      return;
    }
    const body: UpdateSiteRuntime =
      mode === "edit" && basis ? updateBodyFromDraft(draft, basis.runtime) : {};
    setSaving(true);
    setError("");
    try {
      const tagged =
        mode === "create"
          ? await service.create(organizationId, createBodyFromDraft(draft))
          : await service.update(
              organizationId,
              runtime!.runtimeId,
              basis!.etag,
              body,
            );
      onSaved(tagged);
      onClose();
    } catch (failure) {
      handleEditorFailure(failure);
    } finally {
      setSaving(false);
    }
  }

  function edit<K extends keyof SiteRuntimeDraft>(
    key: K,
    value: SiteRuntimeDraft[K],
  ) {
    setDraft((current) => ({ ...current, [key]: value }));
    setFields((current) => ({ ...current, [key]: undefined }));
  }

  return (
    <>
      <Dialog
        open
        onOpenChange={(open) => {
          if (!open) requestClose();
        }}
      >
        <DialogContent
          layout="panel"
          size="lg"
          showCloseButton={!saving}
          aria-describedby={undefined}
        >
          <OverlayFocusRestorer />
          <DialogHeader>
            <DialogTitle>
              {mode === "create" ? "新建站点渲染器" : "编辑站点渲染器"}
            </DialogTitle>
            <DialogDescription>
              {mode === "create"
                ? "托管多站点运行时承接组织内所有站点的默认入口；外部静态运行时用于 CDN/OSS 导出。"
                : "对外基址与路由模式会改变新生成的默认入口；历史不可变发布快照不会被改写。"}
            </DialogDescription>
          </DialogHeader>

          <form
            className="flex min-h-0 flex-1 flex-col overflow-hidden"
            onSubmit={(event) => {
              event.preventDefault();
              void submit();
            }}
          >
            <DialogBody className="space-y-4 overflow-x-hidden">
              {loadingBasis && (
                <AsyncState
                  state="loading"
                  variant="compact"
                  loadingLabel="正在读取运行时最新版本…"
                />
              )}
              {error && (
                <Alert variant="destructive" role="alert">
                  <ConsoleIcon name="error" size={16} />
                  <AlertDescription>{error}</AlertDescription>
                </Alert>
              )}

              {conflict && (
                <div className="space-y-3 rounded-lg border border-border bg-muted/40 p-3.5">
                  <p className="text-[13px] text-foreground">
                    服务器拒绝了本次保存：运行时已被其他人修改。当前表单输入完整保留，可先核对最新版本，再决定是否重载。
                  </p>
                  <div className="flex flex-wrap gap-2">
                    <Button
                      type="button"
                      variant="outline"
                      loading={readingLatest}
                      loadingText="正在读取…"
                      onClick={() => void readLatest()}
                    >
                      查看最新版本
                    </Button>
                    {latest && (
                      <Button
                        ref={reloadButtonRef}
                        type="button"
                        variant="outline"
                        onClick={() => setReloadConfirm(true)}
                      >
                        重新载入最新版本
                      </Button>
                    )}
                  </div>
                  {latest && (
                    <dl
                      aria-label="最新运行时版本"
                      className="grid min-w-0 gap-2 text-[13px] sm:grid-cols-2"
                    >
                      <div className="min-w-0">
                        <dt className="text-xs text-muted-foreground">名称</dt>
                        <dd className="break-words text-foreground">
                          {latest.runtime.name}
                        </dd>
                      </div>
                      <div className="min-w-0">
                        <dt className="text-xs text-muted-foreground">
                          对外基址
                        </dt>
                        <dd className="min-w-0">
                          <CopyableId
                            value={latest.runtime.publicBaseUrl}
                            label="最新对外基址"
                            truncate={false}
                            className="max-w-full"
                          />
                        </dd>
                      </div>
                      <div className="min-w-0">
                        <dt className="text-xs text-muted-foreground">
                          路由模式
                        </dt>
                        <dd className="break-words text-foreground">
                          {ROUTING_LABEL[latest.runtime.routingMode]}
                        </dd>
                      </div>
                      <div className="min-w-0">
                        <dt className="text-xs text-muted-foreground">
                          更新时间
                        </dt>
                        <dd className="break-words text-foreground">
                          {new Date(latest.runtime.updatedAt).toLocaleString(
                            "zh-CN",
                          )}
                        </dd>
                      </div>
                    </dl>
                  )}
                </div>
              )}

              <FormField
                id="site-runtime-name"
                label="名称"
                required
                error={fields.name}
              >
                {(controlProps) => (
                  <Input
                    {...controlProps}
                    ref={nameRef}
                    autoFocus
                    required
                    maxLength={200}
                    disabled={saving || loadingBasis}
                    value={draft.name}
                    onChange={(event) => edit("name", event.target.value)}
                  />
                )}
              </FormField>

              <div className="grid min-w-0 gap-4 sm:grid-cols-2">
                <div className="min-w-0">
                  {mode === "create" ? (
                    <Field>
                      <FieldLabel htmlFor="site-runtime-kind">类型</FieldLabel>
                      <SelectControl
                        id="site-runtime-kind"
                        value={draft.kind}
                        disabled={saving || loadingBasis}
                        onChange={(value) =>
                          edit("kind", value as SiteRuntime["kind"])
                        }
                        options={[
                          { value: "managed_multi_site", label: "托管多站点" },
                          { value: "external_static", label: "外部静态" },
                        ]}
                      />
                      <FieldDescription>
                        托管多站点由本平台的 site-renderer 服务；外部静态用于
                        CDN/OSS 导出。
                      </FieldDescription>
                    </Field>
                  ) : (
                    <Field>
                      <FieldLabel>类型</FieldLabel>
                      <p className="flex min-h-9 flex-wrap items-center gap-2 text-[13px] text-foreground">
                        <StatusBadge tone="info">
                          {KIND_LABEL[draft.kind]}
                        </StatusBadge>
                        <span className="text-xs text-muted-foreground">
                          运行时类型创建后不可更改
                        </span>
                      </p>
                    </Field>
                  )}
                </div>

                <div className="min-w-0">
                  <Field>
                    <FieldLabel htmlFor="site-runtime-routing">
                      路由模式
                    </FieldLabel>
                    <SelectControl
                      id="site-runtime-routing"
                      value={draft.routingMode}
                      disabled={saving || loadingBasis}
                      onChange={(value) =>
                        edit("routingMode", value as SiteRuntime["routingMode"])
                      }
                      options={[
                        { value: "path", label: "路径模式 /s/{slug}" },
                        {
                          value: "subdomain",
                          label: "子域名模式 {slug}.{host}",
                        },
                      ]}
                    />
                    <FieldDescription>
                      决定托管站点默认入口的生成方式。
                    </FieldDescription>
                  </Field>
                </div>
              </div>

              <FormField
                id="site-runtime-public-base-url"
                label="对外访问基址"
                required
                error={fields.publicBaseUrl}
                description={
                  draft.routingMode === "path"
                    ? "浏览器访问入口为 {基址}/s/{站点 slug}；不得包含查询串或片段。"
                    : "浏览器访问入口为 {站点 slug}.{基址主机}；基址不能带路径前缀。"
                }
              >
                {(controlProps) => (
                  <Input
                    {...controlProps}
                    ref={baseUrlRef}
                    required
                    inputMode="url"
                    placeholder="https://docs.example.com"
                    disabled={saving || loadingBasis}
                    value={draft.publicBaseUrl}
                    onChange={(event) =>
                      edit("publicBaseUrl", event.target.value)
                    }
                    // A pasted address often arrives with an invisible tail that
                    // only surfaces as a validation error. Normalize on blur so
                    // the value the user sees is the value that gets sent.
                    onBlur={() => {
                      const next = canonicalizeRuntimeUrlInput(
                        draft.publicBaseUrl,
                      );
                      if (next !== draft.publicBaseUrl)
                        edit("publicBaseUrl", next);
                    }}
                  />
                )}
              </FormField>

              {draft.kind === "managed_multi_site" ? (
                <FormField
                  id="site-runtime-internal-url"
                  label="内网探活地址（仅组织管理员可见）"
                  error={fields.internalUrl}
                  description="Core 服务端用它探活 /_healthz 与推送失效；浏览器不会连接此地址。留空时探活返回 INTERNAL_URL_UNCONFIGURED。"
                >
                  {(controlProps) => (
                    <Input
                      {...controlProps}
                      ref={internalRef}
                      inputMode="url"
                      placeholder="http://127.0.0.1:4321"
                      disabled={saving || loadingBasis}
                      value={draft.internalUrl}
                      onChange={(event) =>
                        edit("internalUrl", event.target.value)
                      }
                      onBlur={() => {
                        const next = canonicalizeRuntimeUrlInput(
                          draft.internalUrl,
                        );
                        if (next !== draft.internalUrl)
                          edit("internalUrl", next);
                      }}
                    />
                  )}
                </FormField>
              ) : (
                <FieldDescription>
                  外部静态运行时不使用内网地址；构建产物由 CDN/OSS 托管。
                </FieldDescription>
              )}

              <div className="grid min-w-0 gap-4 sm:grid-cols-2">
                <Field className="min-w-0">
                  <div className="flex items-center justify-between gap-3">
                    <div className="min-w-0">
                      <FieldLabel htmlFor="site-runtime-default">
                        设为组织默认
                      </FieldLabel>
                      <FieldDescription id="site-runtime-default-description">
                        同一组织最多一个活跃默认运行时；新站点优先使用它生成默认入口。
                      </FieldDescription>
                    </div>
                    <Switch
                      id="site-runtime-default"
                      checked={draft.isDefault}
                      disabled={
                        saving ||
                        loadingBasis ||
                        (draft.state === "disabled" && draft.isDefault)
                      }
                      onCheckedChange={(checked) => edit("isDefault", checked)}
                      aria-describedby="site-runtime-default-description"
                    />
                  </div>
                  {fields.isDefault && (
                    <p role="alert" className="text-xs text-destructive">
                      {fields.isDefault}
                    </p>
                  )}
                </Field>

                {mode === "edit" && (
                  <div className="min-w-0">
                    <Field>
                      <FieldLabel htmlFor="site-runtime-state">状态</FieldLabel>
                      <SelectControl
                        id="site-runtime-state"
                        value={draft.state}
                        disabled={saving || loadingBasis}
                        onChange={(value) => {
                          const state = value as SiteRuntime["state"];
                          setDraft((current) => ({
                            ...current,
                            state,
                            isDefault:
                              state === "disabled" ? false : current.isDefault,
                          }));
                          setFields((current) => ({
                            ...current,
                            state: undefined,
                          }));
                        }}
                        options={[
                          { value: "active", label: "活跃" },
                          { value: "disabled", label: "停用" },
                        ]}
                      />
                      <FieldDescription>
                        停用后不再承接新入口；仍有站点依赖的唯一默认运行时会被
                        Core 拒绝停用。
                      </FieldDescription>
                    </Field>
                  </div>
                )}
              </div>
            </DialogBody>

            <DialogFooter>
              <FormActions
                borderless
                saving={saving}
                dirty={dirty}
                dirtyHint="有未保存的修改。"
                submitLabel={mode === "create" ? "创建运行时" : "保存修改"}
                cancelLabel="取消"
                submitDisabled={loadingBasis || conflict}
                cancelDisabled={saving}
                onCancel={requestClose}
              />
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <ConfirmAction
        open={reloadConfirm}
        onOpenChange={(open) => {
          if (!open) setReloadConfirm(false);
        }}
        ariaLabel="确认重新载入运行时最新版本"
        title="重新载入最新版本？"
        description="重新载入会丢弃当前表单中的本地修改，并改用服务器最新版本继续编辑。"
        cancelLabel="保留本地修改"
        confirmLabel="确认重新载入"
        confirmVariant="destructive"
        onConfirm={() => {
          reloadFocusPending.current = true;
          installLatest();
          setReloadConfirm(false);
        }}
        onCloseAutoFocus={(event) => {
          if (reloadFocusPending.current || !latest) {
            reloadFocusPending.current = false;
            event.preventDefault();
            nameRef.current?.focus();
          }
        }}
      />

      <ConfirmAction
        open={discardConfirm}
        onOpenChange={(open) => {
          if (!open) setDiscardConfirm(false);
        }}
        ariaLabel="确认放弃未保存的修改"
        title="放弃未保存的修改？"
        description="关闭窗口会丢弃当前输入；已保存的运行时不受影响。"
        cancelLabel="继续编辑"
        confirmLabel="放弃修改"
        confirmVariant="destructive"
        onConfirm={() => {
          setDiscardConfirm(false);
          onClose();
        }}
      />
    </>
  );
};

export interface OrganizationSiteRuntimesViewProps {
  currentOrg: Organization;
  /** Offline fixture mode (`?demo=fixture`); still never substitutes real Core validation. */
  demo?: boolean;
  /** Organization administrators may write and see `internalUrl`; members are read-only. */
  canManage?: boolean;
  /** Optional injected service for testing/showcase. */
  service?: SiteRuntimeService;
  /** Organization navigation href builder, used for the settings cross-link. */
  href?: (nav: string) => string;
}

/**
 * Organization-level SiteRuntime registry (P3-T023 / Spec §5.1).
 *
 * Default runtime, routing mode, public base URL, health conclusion and the
 * deployment env guide are visible to every Organization member. Only an
 * Organization administrator gets write actions, the editor, health probes
 * and the `internalUrl` field; all probes are Core-side and the browser never
 * contacts `internalUrl`.
 */
export const OrganizationSiteRuntimesView: React.FC<
  OrganizationSiteRuntimesViewProps
> = ({
  currentOrg,
  demo = false,
  canManage,
  service,
  href = (nav) => `#/org/${nav}`,
}) => {
  const demoMode = demo && !service;
  const manage = canManage ?? demo;
  const organizationId = demoMode ? "org-1" : currentOrg.id;
  const activeService = useMemo<SiteRuntimeService>(
    () =>
      service ??
      (demoMode
        ? new FixtureSiteRuntimeService({
            organizationId: "org-1",
            readOnly: !manage,
          })
        : new HttpSiteRuntimeService()),
    [service, demoMode, manage],
  );

  const heading = useRef<HTMLHeadingElement>(null);
  const loadSeqRef = useRef(0);
  const [runtimes, setRuntimes] = useState<SiteRuntime[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<ViewError | null>(null);
  const [notice, setNotice] = useState("");
  const [actionError, setActionError] = useState("");
  const [health, setHealth] = useState<
    Record<string, SiteRuntimeHealthResult | "pending">
  >({});
  const [healthError, setHealthError] = useState<Record<string, string>>({});
  const [announcement, setAnnouncement] = useState("");
  const [editor, setEditor] = useState<
    { mode: "create" } | { mode: "edit"; runtime: SiteRuntime } | null
  >(null);
  const [confirm, setConfirm] = useState<{
    kind: "default" | "disable";
    runtime: SiteRuntime;
  } | null>(null);
  const [confirmBusy, setConfirmBusy] = useState(false);
  const [busyRuntimeId, setBusyRuntimeId] = useState<string | null>(null);
  const [guideOpen, setGuideOpen] = useState(false);
  const [guideCopied, setGuideCopied] = useState("");

  const refresh = useCallback(async () => {
    const seq = ++loadSeqRef.current;
    setLoading(true);
    setError(null);
    try {
      const page = await activeService.list(organizationId);
      if (seq !== loadSeqRef.current) return;
      setRuntimes(
        page.items.map((runtime) => maskSiteRuntimeForViewer(runtime, manage)),
      );
    } catch (failure) {
      if (seq !== loadSeqRef.current) return;
      setRuntimes([]);
      setError(viewErrorFrom(failure));
    } finally {
      if (seq === loadSeqRef.current) setLoading(false);
    }
  }, [activeService, organizationId, manage]);

  useEffect(() => {
    setHealth({});
    setHealthError({});
    setNotice("");
    setActionError("");
    setEditor(null);
    setConfirm(null);
    void refresh();
    if (typeof heading.current?.focus === "function") {
      heading.current.focus({ preventScroll: true });
    }
  }, [refresh]);

  const defaultRuntime =
    runtimes.find(
      (runtime) => runtime.isDefault && runtime.state === "active",
    ) ??
    runtimes.find((runtime) => runtime.isDefault) ??
    null;
  const totalSites = runtimes.reduce(
    (total, runtime) => total + runtime.siteCount,
    0,
  );
  const completedChecks = runtimes.filter((runtime) => {
    const result = health[runtime.runtimeId];
    return result !== undefined && result !== "pending";
  });
  const healthy = completedChecks.filter((runtime) => {
    const result = health[runtime.runtimeId];
    return result !== "pending" && result?.status === "healthy";
  });

  function replaceRuntime(tagged: TaggedSiteRuntime, created = false) {
    const visible = maskSiteRuntimeForViewer(tagged.runtime, manage);
    setRuntimes((current) => {
      const next = created
        ? [visible, ...current]
        : current.map((runtime) =>
            runtime.runtimeId === visible.runtimeId ? visible : runtime,
          );
      // Core atomically clears other defaults; mirror it so the list never
      // shows two Organization defaults before the next refresh.
      if (!visible.isDefault) return next;
      return next.map((runtime) =>
        runtime.runtimeId === visible.runtimeId || !runtime.isDefault
          ? runtime
          : { ...runtime, isDefault: false },
      );
    });
    setNotice(
      created
        ? `已创建运行时「${visible.name}」。`
        : `已保存运行时「${visible.name}」。`,
    );
    setAnnouncement(
      created ? `已创建运行时 ${visible.name}` : `已保存运行时 ${visible.name}`,
    );
  }

  async function runHealth(runtime: SiteRuntime) {
    setHealth((current) => ({ ...current, [runtime.runtimeId]: "pending" }));
    setHealthError((current) => {
      const next = { ...current };
      delete next[runtime.runtimeId];
      return next;
    });
    setActionError("");
    try {
      const result = await activeService.checkHealth(
        organizationId,
        runtime.runtimeId,
      );
      setHealth((current) => ({ ...current, [runtime.runtimeId]: result }));
      const summary = describeRuntimeHealth(result);
      setAnnouncement(`${runtime.name}：${summary.label}，${summary.detail}`);
    } catch (failure) {
      setHealth((current) => {
        const next = { ...current };
        delete next[runtime.runtimeId];
        return next;
      });
      setHealthError((current) => ({
        ...current,
        [runtime.runtimeId]: describeRuntimeProblem(failure),
      }));
      setAnnouncement(`${runtime.name}：探活失败`);
    }
  }

  async function applyStateUpdate(
    runtime: SiteRuntime,
    body: UpdateSiteRuntime,
    success: string,
  ) {
    setBusyRuntimeId(runtime.runtimeId);
    setActionError("");
    try {
      const tagged = await activeService.get(organizationId, runtime.runtimeId);
      const updated = await activeService.update(
        organizationId,
        runtime.runtimeId,
        tagged.etag,
        body,
      );
      replaceRuntime(updated);
      setNotice(success);
      setAnnouncement(success);
      await refresh();
    } catch (failure) {
      setActionError(describeRuntimeProblem(failure));
    } finally {
      setBusyRuntimeId(null);
    }
  }

  function describeRuntimeProblem(failure: unknown): string {
    if (failure instanceof SiteRuntimeError)
      return describeSiteRuntimeProblem(
        failure.status,
        failure.problem?.code,
        failure.problem?.errors?.[0]?.pointer,
      );
    return "无法完成请求，请检查连接后重试。";
  }

  async function confirmAction() {
    if (!confirm) return;
    const runtime = confirm.runtime;
    if (confirm.kind === "default") {
      setConfirmBusy(true);
      await applyStateUpdate(
        runtime,
        { isDefault: true },
        `已将「${runtime.name}」设为组织默认运行时。`,
      );
      setConfirmBusy(false);
      setConfirm(null);
      return;
    }
    setConfirmBusy(true);
    await applyStateUpdate(
      runtime,
      { state: "disabled" },
      `已停用运行时「${runtime.name}」。`,
    );
    setConfirmBusy(false);
    setConfirm(null);
  }

  async function copyGuide() {
    if (await copyTextToClipboard(MANAGED_RENDERER_ENV)) {
      setGuideCopied("已复制环境变量。");
    } else {
      setGuideCopied("无法访问剪贴板，请从指引中手动复制。");
    }
  }

  const errorBanner = error;

  return (
    <>
      <ListPage
        header={{
          title: "站点渲染器",
          headingRef: heading,
          description:
            "维护承载站点渲染的运行时、对外基址与路由模式；健康探活由 Core 服务端执行。",
          meta: (
            <StatusBadge tone={manage ? "accent" : "neutral"}>
              {manage ? "组织管理员" : "只读查看"}
            </StatusBadge>
          ),
          actions: (
            <>
              <Button
                type="button"
                variant="outline"
                disabled={loading}
                onClick={() => void refresh()}
              >
                <ConsoleIcon name="refresh" size={14} />
                刷新
              </Button>
              {manage && (
                <Button
                  type="button"
                  onClick={() => {
                    setActionError("");
                    setEditor({ mode: "create" });
                  }}
                >
                  <ConsoleIcon name="add" size={16} />
                  新建运行时
                </Button>
              )}
            </>
          ),
        }}
        banners={
          <>
            {!manage && (
              <Alert variant="info" role="status">
                <ConsoleIcon name="lock" size={16} />
                <AlertDescription>
                  普通组织成员为只读视图：内网地址、编辑、停用与探活仅组织管理员可用。
                </AlertDescription>
              </Alert>
            )}
            {notice && (
              <Alert variant="success" role="status">
                <ConsoleIcon name="check_circle" size={16} />
                <AlertDescription>{notice}</AlertDescription>
              </Alert>
            )}
            {actionError && (
              <Alert variant="destructive" role="alert">
                <ConsoleIcon name="error" size={16} />
                <AlertDescription>{actionError}</AlertDescription>
              </Alert>
            )}
            {errorBanner && runtimes.length > 0 && (
              <Alert variant="destructive" role="alert">
                <ConsoleIcon name="error" size={16} />
                <AlertDescription>{errorBanner.message}</AlertDescription>
                <AlertAction>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => void refresh()}
                  >
                    重试
                  </Button>
                </AlertAction>
              </Alert>
            )}
          </>
        }
        summary={
          <div className="grid min-w-0 gap-3 sm:grid-cols-3">
            <Card className="min-w-0 py-0 shadow-xs">
              <CardContent className="min-w-0 p-4">
                <p className="text-xs font-medium text-muted-foreground">
                  组织默认运行时
                </p>
                <p className="mt-1 truncate text-[15px] font-semibold text-foreground">
                  {loading ? "正在加载…" : (defaultRuntime?.name ?? "未设置")}
                </p>
                <p className="mt-1 break-words text-xs text-muted-foreground">
                  {defaultRuntime
                    ? ROUTING_LABEL[defaultRuntime.routingMode]
                    : "新建站点前请配置一个活跃的默认运行时。"}
                </p>
              </CardContent>
            </Card>
            <Card className="min-w-0 py-0 shadow-xs">
              <CardContent className="min-w-0 p-4">
                <p className="text-xs font-medium text-muted-foreground">
                  托管站点总数
                </p>
                <p className="mt-1 text-[15px] font-semibold text-foreground">
                  {loading ? "—" : `${totalSites} 个`}
                </p>
                <p className="mt-1 break-words text-xs text-muted-foreground">
                  一个运行时实例可同时服务所有站点，无需逐站配置 SITE_ID。
                </p>
              </CardContent>
            </Card>
            <Card className="min-w-0 py-0 shadow-xs">
              <CardContent className="min-w-0 p-4">
                <p className="text-xs font-medium text-muted-foreground">
                  最近探活
                </p>
                <p className="mt-1 text-[15px] font-semibold text-foreground">
                  {completedChecks.length
                    ? `已检测 ${completedChecks.length}/${runtimes.length} · ${healthy.length} 健康`
                    : loading
                      ? "—"
                      : "尚未检测"}
                </p>
                <p className="mt-1 break-words text-xs text-muted-foreground">
                  探活只调用 Core 的 health-check，浏览器不会直连内网地址。
                </p>
              </CardContent>
            </Card>
          </div>
        }
      >
        <Section
          title="运行时列表"
          description="默认标识、对外基址、路由模式与最近一次探活结论。"
          actions={
            <span className="text-xs text-muted-foreground">
              {runtimes.length} 个运行时
            </span>
          }
        >
          {loading && !runtimes.length ? (
            <AsyncState
              state="loading"
              variant="compact"
              loadingLabel="正在加载站点渲染器…"
            />
          ) : !runtimes.length ? (
            error ? (
              <AsyncState
                state="error"
                variant="compact"
                error={error}
                title="无法加载站点渲染器"
                description={error.message}
                primaryAction={{
                  label: "重试",
                  onClick: () => void refresh(),
                }}
              />
            ) : (
              <AsyncState
                state="empty"
                variant="compact"
                icon="hub"
                title="尚未配置站点渲染器"
                description={
                  manage
                    ? "新建一个托管多站点运行时，或将现有渲染器登记为外部静态运行时。"
                    : "组织管理员尚未配置渲染运行时；请联系管理员。"
                }
                primaryAction={
                  manage
                    ? {
                        label: "新建运行时",
                        onClick: () => setEditor({ mode: "create" }),
                      }
                    : undefined
                }
              />
            )
          ) : (
            <div className="grid min-w-0 gap-4 xl:grid-cols-2">
              {runtimes.map((runtime) => (
                <RuntimeCard
                  key={runtime.runtimeId}
                  runtime={runtime}
                  canManage={manage}
                  health={health[runtime.runtimeId]}
                  healthError={healthError[runtime.runtimeId]}
                  busy={busyRuntimeId === runtime.runtimeId || confirmBusy}
                  onCheckHealth={() => void runHealth(runtime)}
                  onEdit={() => setEditor({ mode: "edit", runtime })}
                  onSetDefault={() => setConfirm({ kind: "default", runtime })}
                  onDisable={() => setConfirm({ kind: "disable", runtime })}
                />
              ))}
            </div>
          )}
        </Section>

        <Section
          title="部署接入指引"
          description="托管多站点运行时共享一个无状态 site-renderer 实例；所有站点无需逐站配置 SITE_ID。"
          actions={
            <Button
              type="button"
              size="sm"
              variant="outline"
              aria-expanded={guideOpen}
              aria-controls="site-runtime-deployment-guide"
              onClick={() => setGuideOpen((open) => !open)}
            >
              <ConsoleIcon
                name={guideOpen ? "expand_less" : "expand_more"}
                size={14}
              />
              {guideOpen ? "收起指引" : "查看部署配置指引"}
            </Button>
          }
        >
          {guideOpen && (
            <div
              id="site-runtime-deployment-guide"
              className="min-w-0 space-y-3 p-4 sm:p-5"
            >
              <p className="break-words text-[13px] text-foreground">
                启动 site-renderer 只需两类配置；Core
                通过组织默认运行时自动发现渲染器，多站点共享同一实例。
              </p>
              <pre className="min-w-0 overflow-x-auto rounded-lg border border-border bg-muted/40 p-3 font-mono text-[11px] leading-5 text-foreground">
                {MANAGED_RENDERER_ENV}
              </pre>
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => void copyGuide()}
                >
                  <ConsoleIcon name="content_copy" size={14} />
                  复制环境变量
                </Button>
                {guideCopied && (
                  <span role="status" className="text-xs text-muted-foreground">
                    {guideCopied}
                  </span>
                )}
              </div>
              <ul className="list-disc space-y-1 pl-5 text-[13px] text-muted-foreground">
                <li className="break-words">
                  所有托管站点共享此实例，无需逐站配置{" "}
                  <code>DOCFABRIC_SITE_ID</code>。
                </li>
                <li className="break-words">
                  Core 侧需配置 <code>DOCFABRIC_RENDERER_SECRET</code>
                  、对外/内网地址与路由模式；本地开发另需{" "}
                  <code>DOCFABRIC_RENDERER_ALLOW_LOOPBACK=true</code>。
                </li>
                <li className="break-words">
                  外部静态运行时由 SSG 导出产物托管至 CDN/OSS（显式{" "}
                  <code>DOCFABRIC_RENDERER_MODE=export</code>
                  ），不需要内网探活。
                </li>
              </ul>
            </div>
          )}
          {!guideOpen && (
            <p className="p-4 text-[13px] text-muted-foreground sm:p-5">
              展开后可复制 <code>DOCFABRIC_CORE_URL</code> 与{" "}
              <code>DOCFABRIC_RENDERER_SECRET</code> 启动模板。
            </p>
          )}
        </Section>

        <Section
          title="相关设置"
          description="组织资料、成员与身份集成仍由组织设置维护；站点级访问入口在其「域名与入口」页签维护。"
        >
          <p className="p-4 text-[13px] sm:p-5">
            <a
              href={href("settings")}
              className="font-medium text-primary underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-ring focus-visible:outline-offset-2"
            >
              前往组织设置
            </a>
            <span className="ml-2 text-muted-foreground">
              管理组织名称、成员与登录方式。
            </span>
          </p>
        </Section>
      </ListPage>

      <aside className="sr-only" aria-live="polite">
        {announcement}
      </aside>

      {editor && (
        <RuntimeEditorDialog
          mode={editor.mode}
          runtime={editor.mode === "edit" ? editor.runtime : null}
          organizationId={organizationId}
          service={activeService}
          onClose={() => setEditor(null)}
          onSaved={(tagged) => replaceRuntime(tagged, editor.mode === "create")}
        />
      )}

      <ConfirmAction
        open={Boolean(confirm)}
        onOpenChange={(open) => {
          if (!open && !confirmBusy) setConfirm(null);
        }}
        ariaLabel={
          confirm?.kind === "default"
            ? "确认设为组织默认运行时"
            : "确认停用运行时"
        }
        title={
          confirm?.kind === "default"
            ? `将「${confirm.runtime.name}」设为组织默认？`
            : `停用运行时「${confirm?.runtime.name}」？`
        }
        description={
          confirm?.kind === "default"
            ? "之后新建站点将使用该运行时的对外基址与路由模式生成默认入口；已有站点入口不会被改写。"
            : "停用后该运行时不再承接新的默认入口。若它是唯一活跃默认且有托管站点依赖，Core 会拒绝并提示先配置替代运行时。"
        }
        cancelLabel="取消"
        confirmLabel={confirm?.kind === "default" ? "设为默认" : "停用"}
        confirmVariant={confirm?.kind === "default" ? "default" : "destructive"}
        confirming={confirmBusy}
        onConfirm={() => void confirmAction()}
      />
    </>
  );
};
