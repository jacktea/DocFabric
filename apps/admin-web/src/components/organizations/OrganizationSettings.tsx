import { useEffect, useRef, useState, type FormEvent } from "react";
import {
  Alert,
  AlertAction,
  AlertDescription,
  Button,
  ConsoleIcon,
  Input,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  Textarea,
} from "@docfabric/ui";
import { OrganizationAiSettingsTab } from "./OrganizationAiSettingsTab.tsx";
import { cn } from "@docfabric/ui/lib/utils";
import { useAuth } from "../../auth/AuthProvider.tsx";
import {
  OrganizationProfileError,
  type OrganizationProfileScope,
  type OrganizationProfileService,
  type TaggedOrganizationProfile,
  type UpdateOrganizationProfile,
} from "../../services/organizationProfileService.ts";
import { useConsoleServices } from "../../services/consoleServices.ts";
import { ORG_NAV_ITEMS } from "../../constants/navigation.ts";
import { viewErrorFrom, type ViewError } from "../common/listStates.ts";
import {
  AsyncState,
  ConfirmAction,
  CopyableId,
  copyTextToClipboard,
  FormActions,
  FormField,
  Section,
  SettingsPage,
  StatusBadge,
} from "../patterns/index.ts";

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

export interface OrganizationSettingsProps {
  scope: OrganizationProfileScope | null;
  href: (nav: string) => string;
  navigate: (nav: string) => void;
  registerLeave: (check: (() => boolean) | null) => void;
  /** Optional injected service for showcase/unit testing; defaults to real Core service. */
  service?: OrganizationProfileService;
  /** Optional organization name refresh hook; defaults to `useAuth().refreshOrganizationNames`. */
  onRefreshNames?: () => Promise<void>;
  /** Embedded showcase mode prevents duplicate `<main>` landmarks and initial focus stealing. */
  embedded?: boolean;
  /** Offline fixture demo mode for AI settings tab. */
  demo?: boolean;
}

/**
 * Organization profile settings view built with `SettingsPage`, `Section`,
 * `FormField`, `FormActions`, `AsyncState`, and `ConfirmAction` patterns.
 * Preserves strong `If-Match` conditional writes, dirty leave guard,
 * 412/428/422 local input preservation, and confirmed reload semantics.
 */
export function OrganizationSettings({
  scope,
  href,
  navigate,
  registerLeave,
  service,
  onRefreshNames,
  embedded = false,
  demo = false,
}: OrganizationSettingsProps) {
  const consoleServices = useConsoleServices(demo);
  const activeService = service ?? consoleServices.organizationProfile;
  const organizationId = scope?.organizationId;
  const principalId = scope?.principalId;
  const { refreshOrganizationNames } = useAuth();
  const refreshNames = onRefreshNames ?? refreshOrganizationNames;
  const requestScope = useRef<AbortController | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const nameInputRef = useRef<HTMLInputElement>(null);
  const descriptionInputRef = useRef<HTMLTextAreaElement>(null);
  const reloadButtonRef = useRef<HTMLButtonElement>(null);
  const reloadFocusPending = useRef(false);
  const [reloadConfirm, setReloadConfirm] = useState(false);
  const wasReloadConfirmRef = useRef(false);

  useEffect(() => {
    if (wasReloadConfirmRef.current && !reloadConfirm) {
      if (reloadFocusPending.current) {
        heading.current?.focus();
      } else {
        const btn = reloadButtonRef.current;
        if (btn?.isConnected) {
          btn.focus();
          window.setTimeout(() => {
            if (btn.isConnected && document.activeElement !== btn) {
              btn.focus();
            }
          }, 0);
        }
      }
    }
    wasReloadConfirmRef.current = reloadConfirm;
  }, [reloadConfirm]);

  const [basis, setBasis] = useState<TaggedOrganizationProfile | null>(null);
  const [draft, setDraft] = useState<Draft>(empty);
  const [loading, setLoading] = useState(Boolean(organizationId));
  const [saving, setSaving] = useState(false);
  const writePending = useRef(false);
  const [saved, setSaved] = useState(false);
  const [revoked, setRevoked] = useState(false);
  const [error, setError] = useState("");
  const [errorCause, setErrorCause] = useState<ViewError | null>(null);
  const [fields, setFields] = useState<Partial<Draft>>({});
  const [conflict, setConflict] = useState(false);
  const [latest, setLatest] = useState<TaggedOrganizationProfile | null>(null);
  const [readingLatest, setReadingLatest] = useState(false);
  const [syncFailed, setSyncFailed] = useState(false);
  const [clipboardMessage, setClipboardMessage] = useState("");

  const dirty =
    Boolean(basis) &&
    (draft.name !== basis!.profile.name ||
      draft.description !== basis!.profile.description);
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
    setErrorCause(null);
    setFields({});
    setConflict(false);
    setLatest(null);
  }

  function focusInvalidField(invalidFields: Partial<Draft>) {
    if (invalidFields.name) {
      nameInputRef.current?.focus();
    } else if (invalidFields.description) {
      descriptionInputRef.current?.focus();
    }
  }

  async function load(verified: OrganizationProfileScope, signal: AbortSignal) {
    setLoading(true);
    setError("");
    setErrorCause(null);
    try {
      const result = await activeService.read(verified, signal);
      if (!signal.aborted) install(result);
    } catch (failure) {
      if (!signal.aborted) {
        const message = errorMessage(failure);
        setError(message);
        setErrorCause({ ...viewErrorFrom(failure), message });
      }
    } finally {
      if (!signal.aborted) setLoading(false);
    }
  }

  useEffect(() => {
    const controller = new AbortController();
    requestScope.current = controller;
    if (organizationId && principalId) {
      void load({ organizationId, principalId }, controller.signal);
    } else {
      setLoading(false);
      setBasis(null);
      setDraft(empty);
    }
    if (!embedded) {
      heading.current?.focus({ preventScroll: true });
    }
    return () => controller.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [organizationId, principalId, activeService, embedded]);

  useEffect(() => {
    registerLeave(
      () =>
        !writePending.current &&
        (!dirty || window.confirm("离开会丢弃未保存的组织资料。确认离开？")),
    );
    return () => registerLeave(null);
  }, [dirty, registerLeave]);

  useEffect(() => {
    if (embedded || (!dirty && !saving)) return;
    const beforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = true;
    };
    window.addEventListener("beforeunload", beforeUnload);
    return () => window.removeEventListener("beforeunload", beforeUnload);
  }, [dirty, saving, embedded]);

  function handleFailure(failure: unknown) {
    const message = errorMessage(failure);
    setError(message);
    setErrorCause({ ...viewErrorFrom(failure), message });
    if (!(failure instanceof OrganizationProfileError)) return;
    if ([409, 412, 428].includes(failure.status)) setConflict(true);
    if (failure.status === 422) {
      const parsedFields = fieldsFrom(failure);
      setFields(parsedFields);
      focusInvalidField(parsedFields);
    }
    if (failure.status === 403) setRevoked(true);
    if (failure.status === 401 || failure.status === 404) {
      setBasis(null);
      setDraft(empty);
      setLatest(null);
    }
  }

  async function syncNames(signal: AbortSignal) {
    try {
      await refreshNames();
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
      focusInvalidField(invalid);
      return;
    }
    writePending.current = true;
    setSaving(true);
    setError("");
    setErrorCause(null);
    setSaved(false);
    try {
      const result = await activeService.update(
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
      const result = await activeService.read(scope, signal);
      if (!signal.aborted) {
        setLatest(result);
        setError("");
        setErrorCause(null);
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
    if (await copyTextToClipboard(value)) {
      setClipboardMessage("已复制。");
    } else {
      setClipboardMessage("无法访问剪贴板，请从字段复制。");
    }
  }

  function edit(field: Field, value: string) {
    setDraft((current) => ({ ...current, [field]: value }));
    setFields((current) => ({ ...current, [field]: undefined }));
    setSaved(false);
  }

  return (
    <SettingsPage
      as={embedded ? "div" : "main"}
      header={{
        title: "组织设置",
        headingRef: heading,
        description: "维护组织基本资料",
        meta: basis ? (
          <StatusBadge tone={canWrite ? "accent" : "neutral"}>
            {canWrite ? "组织管理员" : "只读查看"}
          </StatusBadge>
        ) : undefined,
      }}
      aside={
        <Section id="org-management-heading" title="管理入口">
          <ul className="space-y-1">
            {ORG_NAV_ITEMS.filter(
              ({ id }) =>
                id !== "projects" &&
                id !== "settings" &&
                (canWrite || (id !== "audit-logs" && id !== "outbox-dlq")),
            ).map(({ id, label, icon }) => (
              <li key={id}>
                <a
                  href={href(id)}
                  className={cn(
                    "flex min-h-11 sm:min-h-9 w-full items-center justify-between gap-2 rounded-lg px-3 text-[13px] font-medium text-secondary-foreground transition-colors hover:bg-secondary hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring focus-visible:outline-offset-2",
                  )}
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
                    <ConsoleIcon name={icon} size={16} />
                    {id === "integrations" ? "身份集成" : label}
                  </span>
                  <ConsoleIcon
                    name="chevron_right"
                    size={16}
                    className="text-muted-foreground"
                  />
                </a>
              </li>
            ))}
          </ul>
          <p className="mt-3 px-3 text-xs leading-5 text-muted-foreground">
            站点渲染器维护组织级渲染运行时、对外基址与内网探活地址；仅组织管理员可编辑与探活。站点访问入口归各站点的「域名与入口」。
          </p>
        </Section>
      }
    >
      <Tabs defaultValue="profile" className="space-y-4">
        <TabsList>
          <TabsTrigger value="profile">基本资料</TabsTrigger>
          <TabsTrigger value="ai">AI 与模型</TabsTrigger>
        </TabsList>

        <TabsContent value="profile">
          <Section id="org-profile-heading" title="基本资料">
            {!scope ? (
              <AsyncState
                state="empty"
                variant="compact"
                icon="business"
                title="未登录组织作用域"
                description="登录组织后可查看基本资料。"
              />
            ) : loading ? (
              <AsyncState
                state="loading"
                variant="compact"
                loadingLabel="正在加载组织资料…"
              />
            ) : !basis ? (
              <AsyncState
                state="error"
                variant="compact"
                error={
                  errorCause ?? {
                    message: error || "无法完成请求，请检查连接后重试。",
                    err: null,
                  }
                }
                title="无法加载组织资料"
                description={error || "无法完成请求，请检查连接后重试。"}
                primaryAction={{
                  label: "重试",
                  onClick: () => {
                    const signal = requestScope.current?.signal;
                    if (signal) void load(scope, signal);
                  },
                }}
              />
            ) : (
              <form
                noValidate
                onSubmit={(event) => void save(event)}
                className="space-y-4"
              >
                {error && (
                  <Alert variant="destructive">
                    <ConsoleIcon name="error" size={16} />
                    <AlertDescription>{error}</AlertDescription>
                  </Alert>
                )}

                {!canWrite && (
                  <Alert variant="info" role="status">
                    <ConsoleIcon name="lock" size={16} />
                    <AlertDescription>
                      仅组织管理员可以编辑基本资料。
                    </AlertDescription>
                  </Alert>
                )}

                <FormField
                  id="org-profile-name"
                  label={fieldLabels.name}
                  required
                  error={fields.name}
                >
                  {(controlProps) => (
                    <Input
                      {...controlProps}
                      ref={nameInputRef}
                      value={draft.name}
                      readOnly={!canWrite || saving}
                      required
                      onChange={(event) => edit("name", event.target.value)}
                    />
                  )}
                </FormField>

                <FormField
                  id="org-profile-description"
                  label={fieldLabels.description}
                  error={fields.description}
                >
                  {(controlProps) => (
                    <Textarea
                      {...controlProps}
                      ref={descriptionInputRef}
                      rows={4}
                      value={draft.description}
                      readOnly={!canWrite || saving}
                      placeholder="未填写描述"
                      onChange={(event) =>
                        edit("description", event.target.value)
                      }
                    />
                  )}
                </FormField>

                <FormField id="org-profile-id" label="组织 ID">
                  {(controlProps) => (
                    <CopyableId
                      id={controlProps.id}
                      aria-describedby={controlProps["aria-describedby"]}
                      value={basis.profile.organizationId}
                      label="组织 ID"
                      className="min-h-9 w-full justify-between rounded-lg border border-border bg-muted/40 px-3 py-1.5"
                    />
                  )}
                </FormField>

                {conflict && (
                  <div className="space-y-3 border-t border-border pt-4">
                    <div className="flex flex-wrap gap-2">
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={() =>
                          void copy(`${draft.name}\n${draft.description}`)
                        }
                      >
                        复制本地值
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        loading={readingLatest}
                        loadingText="正在读取…"
                        onClick={() => void readLatest()}
                      >
                        查看最新资料
                      </Button>
                    </div>
                    {latest && (
                      <div className="space-y-3 rounded-lg border border-border bg-muted/40 p-3.5">
                        <dl
                          aria-label="最新组织资料"
                          className="space-y-2 text-[13px]"
                        >
                          <div>
                            <dt className="text-xs font-medium text-muted-foreground">
                              最新名称
                            </dt>
                            <dd className="mt-0.5 break-words text-foreground">
                              {latest.profile.name}
                            </dd>
                          </div>
                          <div>
                            <dt className="text-xs font-medium text-muted-foreground">
                              最新描述
                            </dt>
                            <dd className="mt-0.5 whitespace-pre-wrap break-words text-foreground">
                              {latest.profile.description || "未填写"}
                            </dd>
                          </div>
                        </dl>
                        <Button
                          ref={reloadButtonRef}
                          type="button"
                          size="sm"
                          variant="outline"
                          onClick={() => setReloadConfirm(true)}
                        >
                          重新载入最新资料
                        </Button>
                      </div>
                    )}
                  </div>
                )}

                {syncFailed && (
                  <Alert variant="warning">
                    <ConsoleIcon name="warning" size={16} />
                    <AlertDescription>暂时无法刷新组织名称。</AlertDescription>
                    <AlertAction>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={() => {
                          const signal = requestScope.current?.signal;
                          if (signal) void syncNames(signal);
                        }}
                      >
                        重试刷新名称
                      </Button>
                    </AlertAction>
                  </Alert>
                )}

                <FormActions
                  dirty={dirty}
                  saving={saving}
                  hideActions={!canWrite}
                  cancelLabel="取消修改"
                  submitLabel="保存修改"
                  cancelDisabled={!dirty || saving || conflict}
                  submitDisabled={!dirty || saving || conflict}
                  onCancel={() => install(basis)}
                  status={
                    saving || saved || clipboardMessage ? (
                      <>
                        {saving
                          ? "正在保存组织资料…"
                          : saved
                            ? "组织资料已保存。"
                            : null}
                        {clipboardMessage && (
                          <span className="block">{clipboardMessage}</span>
                        )}
                      </>
                    ) : undefined
                  }
                />
              </form>
            )}
          </Section>
        </TabsContent>

        <TabsContent value="ai">
          <OrganizationAiSettingsTab
            scope={scope}
            canWrite={Boolean(demo || canWrite || !basis)}
            demo={demo}
          />
        </TabsContent>
      </Tabs>

      <ConfirmAction
        open={Boolean(latest && reloadConfirm)}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) setReloadConfirm(false);
        }}
        ariaLabel="确认重新载入"
        title="重新载入最新资料？"
        description="重新载入会丢弃当前表单中的本地修改。"
        cancelLabel="保留本地修改"
        confirmLabel="确认重新载入"
        confirmVariant="destructive"
        onConfirm={() => {
          if (!latest) return;
          reloadFocusPending.current = true;
          install(latest);
          setReloadConfirm(false);
          const signal = requestScope.current?.signal;
          if (signal) void syncNames(signal);
        }}
        onCloseAutoFocus={(event) => {
          if (reloadFocusPending.current || !latest) {
            reloadFocusPending.current = false;
            event.preventDefault();
            heading.current?.focus();
          }
        }}
      />
    </SettingsPage>
  );
}
