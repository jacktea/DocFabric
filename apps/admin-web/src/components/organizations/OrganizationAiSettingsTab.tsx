import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
} from "react";
import {
  Alert,
  AlertDescription,
  Button,
  ConsoleIcon,
  Input,
  Label,
  Switch,
} from "@docfabric/ui";
import {
  aiService,
  AiServiceError,
  type AiConnectionTestResult,
  type AiService,
  type OrganizationAiSettings,
  type ReplaceOrganizationAiSettings,
  type TaggedAi,
} from "../../services/aiService.ts";
import type { OrganizationProfileScope } from "../../services/organizationProfileService.ts";
import { viewErrorFrom, type ViewError } from "../common/listStates.ts";
import {
  AsyncState,
  ConfirmAction,
  FormActions,
  FormField,
  Section,
  StatusBadge,
} from "../patterns/index.ts";
import { AiUsageSummaryCard } from "../ai/AiUsageSummaryCard.tsx";
import { demoServices } from "../../services/demoServices.ts";

interface ChatDraft {
  configured: boolean;
  baseUrl: string;
  model: string;
  temperature: string;
  maxOutputTokens: string;
  apiKeyInput: string;
  clearApiKey: boolean;
}

interface EmbeddingDraft {
  configured: boolean;
  baseUrl: string;
  model: string;
  dimensions: string;
  apiKeyInput: string;
  clearApiKey: boolean;
}

interface OrgAiDraft {
  enabled: boolean;
  chat: ChatDraft;
  embedding: EmbeddingDraft;
}

function draftFromSettings(settings: OrganizationAiSettings): OrgAiDraft {
  return {
    enabled: settings.enabled,
    chat: {
      configured: Boolean(settings.chat),
      baseUrl: settings.chat?.baseUrl ?? "",
      model: settings.chat?.model ?? "",
      temperature:
        settings.chat?.temperature !== undefined &&
        settings.chat?.temperature !== null
          ? String(settings.chat.temperature)
          : "",
      maxOutputTokens:
        settings.chat?.maxOutputTokens !== undefined &&
        settings.chat?.maxOutputTokens !== null
          ? String(settings.chat.maxOutputTokens)
          : "",
      apiKeyInput: "",
      clearApiKey: false,
    },
    embedding: {
      configured: Boolean(settings.embedding),
      baseUrl: settings.embedding?.baseUrl ?? "",
      model: settings.embedding?.model ?? "",
      dimensions: settings.embedding?.dimensions
        ? String(settings.embedding.dimensions)
        : "1536",
      apiKeyInput: "",
      clearApiKey: false,
    },
  };
}

function isDraftDirty(
  basis: OrganizationAiSettings | null,
  draft: OrgAiDraft,
): boolean {
  if (!basis) return false;
  const orig = draftFromSettings(basis);
  if (draft.enabled !== orig.enabled) return true;
  if (
    draft.chat.configured !== orig.chat.configured ||
    draft.chat.baseUrl !== orig.chat.baseUrl ||
    draft.chat.model !== orig.chat.model ||
    draft.chat.temperature !== orig.chat.temperature ||
    draft.chat.maxOutputTokens !== orig.chat.maxOutputTokens ||
    draft.chat.apiKeyInput !== "" ||
    draft.chat.clearApiKey
  ) {
    return true;
  }
  if (
    draft.embedding.configured !== orig.embedding.configured ||
    draft.embedding.baseUrl !== orig.embedding.baseUrl ||
    draft.embedding.model !== orig.embedding.model ||
    draft.embedding.dimensions !== orig.embedding.dimensions ||
    draft.embedding.apiKeyInput !== "" ||
    draft.embedding.clearApiKey
  ) {
    return true;
  }
  return false;
}

function buildChatWrite(chat: ChatDraft) {
  if (!chat.configured) return null;
  const temp = chat.temperature.trim();
  const maxTok = chat.maxOutputTokens.trim();
  return {
    providerType: "openai_compatible" as const,
    baseUrl: chat.baseUrl.trim(),
    model: chat.model.trim(),
    ...(temp !== "" ? { temperature: Number(temp) } : {}),
    ...(maxTok !== "" ? { maxOutputTokens: Number(maxTok) } : {}),
    ...(chat.clearApiKey
      ? { apiKey: null }
      : chat.apiKeyInput !== ""
        ? { apiKey: chat.apiKeyInput }
        : {}),
  };
}

function buildEmbeddingWrite(embedding: EmbeddingDraft) {
  if (!embedding.configured) return null;
  return {
    providerType: "openai_compatible" as const,
    baseUrl: embedding.baseUrl.trim(),
    model: embedding.model.trim(),
    dimensions: Number(embedding.dimensions.trim()),
    ...(embedding.clearApiKey
      ? { apiKey: null }
      : embedding.apiKeyInput !== ""
        ? { apiKey: embedding.apiKeyInput }
        : {}),
  };
}

export interface OrganizationAiSettingsTabProps {
  scope: OrganizationProfileScope | null;
  canWrite: boolean;
  service?: AiService;
  demo?: boolean;
}

export function OrganizationAiSettingsTab({
  scope,
  canWrite,
  service,
  demo = false,
}: OrganizationAiSettingsTabProps) {
  const effectiveService = useMemo(
    () => service ?? (demo ? demoServices().ai() : aiService),
    [service, demo],
  );
  const organizationId = scope?.organizationId ?? (demo ? "org-1" : "");

  const [basis, setBasis] = useState<TaggedAi<OrganizationAiSettings> | null>(
    null,
  );
  const [draft, setDraft] = useState<OrgAiDraft | null>(null);
  const [loading, setLoading] = useState(Boolean(organizationId));
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string>("");
  const [errorCause, setErrorCause] = useState<ViewError | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [conflict, setConflict] = useState(false);
  const [reloadConfirm, setReloadConfirm] = useState(false);
  const [testingCap, setTestingCap] = useState<"chat" | "embedding" | null>(
    null,
  );
  const [probeResults, setProbeResults] = useState<{
    chat?: AiConnectionTestResult;
    embedding?: AiConnectionTestResult;
  }>({});
  const abortRef = useRef<AbortController | null>(null);

  const load = useCallback(async () => {
    if (!organizationId) {
      setLoading(false);
      setBasis(null);
      setDraft(null);
      return;
    }
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setLoading(true);
    setError("");
    setErrorCause(null);
    try {
      const tagged = await effectiveService.getOrganizationAiSettings(
        organizationId,
        controller.signal,
      );
      if (controller.signal.aborted) return;
      setBasis(tagged);
      setDraft(draftFromSettings(tagged.value));
      setConflict(false);
      setFieldErrors({});
    } catch (err) {
      if (!controller.signal.aborted) {
        const viewErr = viewErrorFrom(err);
        setError(viewErr.message);
        setErrorCause(viewErr);
      }
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }, [organizationId, effectiveService]);

  useEffect(() => {
    void load();
    return () => abortRef.current?.abort();
  }, [load]);

  const dirty = draft ? isDraftDirty(basis?.value ?? null, draft) : false;

  function validateDraft(current: OrgAiDraft): Record<string, string> {
    const errs: Record<string, string> = {};
    if (current.chat.configured) {
      if (!/^https?:\/\/\S+$/i.test(current.chat.baseUrl.trim())) {
        errs.chatBaseUrl = "请输入合法的 http(s) Base URL。";
      }
      if (!current.chat.model.trim()) {
        errs.chatModel = "请输入 Chat 模型名称。";
      }
      if (current.chat.temperature.trim() !== "") {
        const t = Number(current.chat.temperature);
        if (!Number.isFinite(t) || t < 0 || t > 2) {
          errs.chatTemperature = "Temperature 须在 0 到 2 之间。";
        }
      }
      if (current.chat.maxOutputTokens.trim() !== "") {
        const m = Number(current.chat.maxOutputTokens);
        if (!Number.isInteger(m) || m < 1 || m > 128000) {
          errs.chatMaxTokens = "最大输出 Token 须为 1–128000 整数。";
        }
      }
    }
    if (current.embedding.configured) {
      if (!/^https?:\/\/\S+$/i.test(current.embedding.baseUrl.trim())) {
        errs.embeddingBaseUrl = "请输入合法的 http(s) Base URL。";
      }
      if (!current.embedding.model.trim()) {
        errs.embeddingModel = "请输入 Embedding 模型名称。";
      }
      const d = Number(current.embedding.dimensions);
      if (!Number.isInteger(d) || d < 1 || d > 32768) {
        errs.embeddingDimensions = "向量维度须为 1–32768 正整数。";
      }
    }
    return errs;
  }

  async function handleSave(event: FormEvent) {
    event.preventDefault();
    if (!organizationId || !basis || !draft || !canWrite || saving || conflict)
      return;
    const errs = validateDraft(draft);
    setFieldErrors(errs);
    if (Object.keys(errs).length > 0) {
      setError("请检查标出的 AI 模型配置字段。");
      return;
    }

    const body: ReplaceOrganizationAiSettings = {
      enabled: draft.enabled,
      chat: buildChatWrite(draft.chat),
      embedding: buildEmbeddingWrite(draft.embedding),
      vision: basis.value.vision
        ? {
            providerType: basis.value.vision.providerType,
            baseUrl: basis.value.vision.baseUrl,
            model: basis.value.vision.model,
          }
        : null,
    };

    setSaving(true);
    setError("");
    setSaved(false);
    try {
      const updated = await effectiveService.replaceOrganizationAiSettings(
        organizationId,
        body,
        basis.etag,
      );
      setBasis(updated);
      setDraft(draftFromSettings(updated.value));
      setConflict(false);
      setSaved(true);
    } catch (err) {
      if (err instanceof AiServiceError) {
        setError(err.message);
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

  async function handleTestConnection(capability: "chat" | "embedding") {
    if (!organizationId || !draft || !canWrite || testingCap) return;
    if (capability === "chat" && draft.chat.configured) {
      const errs = validateDraft({
        ...draft,
        embedding: { ...draft.embedding, configured: false },
      });
      if (Object.keys(errs).length > 0) {
        setFieldErrors(errs);
        setError("测试连接前请先修正 Chat 参数格式。");
        return;
      }
    }
    if (capability === "embedding" && draft.embedding.configured) {
      const errs = validateDraft({
        ...draft,
        chat: { ...draft.chat, configured: false },
      });
      if (Object.keys(errs).length > 0) {
        setFieldErrors(errs);
        setError("测试连接前请先修正 Embedding 参数格式。");
        return;
      }
    }

    setTestingCap(capability);
    setError("");
    try {
      const result = await effectiveService.testOrganizationAiConnection(
        organizationId,
        {
          capability,
          ...(capability === "chat" && draft.chat.configured
            ? { chat: buildChatWrite(draft.chat) }
            : {}),
          ...(capability === "embedding" && draft.embedding.configured
            ? { embedding: buildEmbeddingWrite(draft.embedding) }
            : {}),
        },
      );
      setProbeResults((prev) => ({ ...prev, [capability]: result }));
    } catch (err) {
      setError(viewErrorFrom(err).message);
    } finally {
      setTestingCap(null);
    }
  }

  function renderProbeFeedback(res: AiConnectionTestResult | undefined) {
    if (!res) return null;
    if (res.ok) {
      return (
        <Alert variant="info" role="status">
          <ConsoleIcon name="check_circle" size={16} />
          <AlertDescription>
            连接成功（来源：
            {res.source === "environment" ? "平台环境变量兜底" : "组织配置"}
            {res.model ? ` · 模型 ${res.model}` : ""}
            {res.latencyMs !== null ? ` · 延迟 ${res.latencyMs} ms` : ""}）
          </AlertDescription>
        </Alert>
      );
    }
    return (
      <Alert variant="destructive" role="alert">
        <ConsoleIcon name="error" size={16} />
        <AlertDescription>
          连接失败（{res.diagnosticCode ?? "FAILED"}）：
          {res.errorMessage ?? "请检查端点地址、网络策略与密钥配置。"}
        </AlertDescription>
      </Alert>
    );
  }

  return (
    <div className="space-y-3.5">
      <Section
        id="org-ai-settings-heading"
        title="AI 与模型"
        description="统一配置组织级 OpenAI-Compatible 模型端点与密钥（服务端 AES-GCM 加密存储，只写不回显）。未配置任何模型时核心编校与发布完全正常。"
      >
        {!organizationId ? (
          <AsyncState
            state="empty"
            variant="compact"
            icon="snippet"
            title="未登录组织作用域"
            description="登录组织后可查看或管理组织 AI 模型配置。"
          />
        ) : loading ? (
          <AsyncState
            state="loading"
            variant="compact"
            loadingLabel="正在加载组织 AI 配置…"
          />
        ) : !basis || !draft ? (
          <AsyncState
            state="error"
            variant="compact"
            error={
              errorCause ?? {
                message: error || "无法加载组织 AI 配置。",
                err: null,
              }
            }
            title="无法加载组织 AI 配置"
            primaryAction={{ label: "重试", onClick: () => void load() }}
          />
        ) : (
          <form
            noValidate
            onSubmit={(event) => void handleSave(event)}
            className="space-y-3.5"
          >
            {!canWrite && (
              <Alert variant="info" role="status">
                <ConsoleIcon name="lock" size={16} />
                <AlertDescription>
                  当前为只读视图：仅组织管理员可编辑模型配置、更新密钥或执行连接探测；API
                  Key 永不回显。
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
                      onClick={() => setReloadConfirm(true)}
                    >
                      重新载入最新配置
                    </Button>
                  )}
                </AlertDescription>
              </Alert>
            )}

            <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-muted/40 p-4">
              <div className="min-w-0 space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <Label
                    htmlFor="org-ai-enabled"
                    className="text-sm font-medium text-foreground"
                  >
                    启用组织级 AI 能力
                  </Label>
                  <StatusBadge tone={draft.enabled ? "success" : "neutral"}>
                    {draft.enabled ? "已开启" : "已关闭"}
                  </StatusBadge>
                </div>
                <p className="text-xs text-muted-foreground">
                  项目级与站点级 AI 开关均需在此总开关开启后才会实际生效。
                </p>
              </div>
              <Switch
                id="org-ai-enabled"
                aria-label="启用组织级 AI 能力"
                checked={draft.enabled}
                disabled={!canWrite || saving}
                onCheckedChange={(checked) => {
                  setDraft({ ...draft, enabled: checked });
                  setSaved(false);
                }}
              />
            </div>

            <div className="flex flex-wrap gap-2 text-xs">
              <StatusBadge
                tone={basis.value.envChatConfigured ? "info" : "neutral"}
              >
                平台 Chat 环境变量兜底：
                {basis.value.envChatConfigured ? "已配置" : "未配置"}
              </StatusBadge>
              <StatusBadge
                tone={basis.value.envEmbeddingConfigured ? "info" : "neutral"}
              >
                平台 Embedding 环境变量兜底：
                {basis.value.envEmbeddingConfigured ? "已配置" : "未配置"}
              </StatusBadge>
            </div>

            {/* Chat Model Provider */}
            <div className="space-y-4 rounded-xl border border-border p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="space-y-0.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <h3 className="text-sm font-semibold text-foreground">
                      对话与写作模型（Chat LLM）
                    </h3>
                    <StatusBadge
                      tone={basis.value.chat?.hasApiKey ? "success" : "neutral"}
                    >
                      {basis.value.chat?.hasApiKey
                        ? "已保存 API Key"
                        : "未保存 API Key"}
                    </StatusBadge>
                  </div>
                  <p className="text-xs text-muted-foreground">
                    用于编辑器行内 AI
                    写作、整篇变体翻译及问答生成（OpenAI-Compatible）。
                  </p>
                </div>
                <div className="flex items-center gap-3">
                  {canWrite && (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      loading={testingCap === "chat"}
                      loadingText="探测中…"
                      disabled={saving || testingCap !== null}
                      onClick={() => void handleTestConnection("chat")}
                    >
                      测试 Chat 连接
                    </Button>
                  )}
                  <Switch
                    id="org-ai-chat-configured"
                    aria-label="配置组织自定义 Chat 模型"
                    checked={draft.chat.configured}
                    disabled={!canWrite || saving}
                    onCheckedChange={(checked) => {
                      setDraft({
                        ...draft,
                        chat: { ...draft.chat, configured: checked },
                      });
                      setSaved(false);
                    }}
                  />
                </div>
              </div>

              {renderProbeFeedback(probeResults.chat)}

              {draft.chat.configured ? (
                <div className="grid gap-4 sm:grid-cols-2">
                  <FormField
                    id="org-ai-chat-base-url"
                    label="Base URL"
                    required
                    error={fieldErrors.chatBaseUrl}
                  >
                    {(controlProps) => (
                      <Input
                        {...controlProps}
                        readOnly={!canWrite || saving}
                        placeholder="https://api.openai.com/v1"
                        value={draft.chat.baseUrl}
                        onChange={(e) => {
                          setDraft({
                            ...draft,
                            chat: { ...draft.chat, baseUrl: e.target.value },
                          });
                          setSaved(false);
                        }}
                      />
                    )}
                  </FormField>
                  <FormField
                    id="org-ai-chat-model"
                    label="模型标识（Model）"
                    required
                    error={fieldErrors.chatModel}
                  >
                    {(controlProps) => (
                      <Input
                        {...controlProps}
                        readOnly={!canWrite || saving}
                        placeholder="gpt-4o-mini"
                        value={draft.chat.model}
                        onChange={(e) => {
                          setDraft({
                            ...draft,
                            chat: { ...draft.chat, model: e.target.value },
                          });
                          setSaved(false);
                        }}
                      />
                    )}
                  </FormField>
                  <FormField
                    id="org-ai-chat-temperature"
                    label="Temperature（0–2，可选）"
                    error={fieldErrors.chatTemperature}
                  >
                    {(controlProps) => (
                      <Input
                        {...controlProps}
                        readOnly={!canWrite || saving}
                        placeholder="0.2"
                        value={draft.chat.temperature}
                        onChange={(e) => {
                          setDraft({
                            ...draft,
                            chat: {
                              ...draft.chat,
                              temperature: e.target.value,
                            },
                          });
                          setSaved(false);
                        }}
                      />
                    )}
                  </FormField>
                  <FormField
                    id="org-ai-chat-max-tokens"
                    label="最大输出 Token（可选）"
                    error={fieldErrors.chatMaxTokens}
                  >
                    {(controlProps) => (
                      <Input
                        {...controlProps}
                        readOnly={!canWrite || saving}
                        placeholder="2048"
                        value={draft.chat.maxOutputTokens}
                        onChange={(e) => {
                          setDraft({
                            ...draft,
                            chat: {
                              ...draft.chat,
                              maxOutputTokens: e.target.value,
                            },
                          });
                          setSaved(false);
                        }}
                      />
                    )}
                  </FormField>
                  {canWrite && (
                    <div className="sm:col-span-2">
                      <FormField
                        id="org-ai-chat-api-key"
                        label="API Key（只写不回显）"
                        description={
                          draft.chat.clearApiKey
                            ? "保存时将清除已存储的 Chat API Key。"
                            : basis.value.chat?.hasApiKey
                              ? "留空保留现有密钥；输入新密钥将覆盖更新。"
                              : "未存储密钥（私有部署如无需鉴权可留空）。"
                        }
                      >
                        {(controlProps) => (
                          <div className="flex flex-wrap items-center gap-2">
                            <Input
                              {...controlProps}
                              type="password"
                              autoComplete="new-password"
                              className="min-w-0 flex-1"
                              disabled={saving || draft.chat.clearApiKey}
                              placeholder={
                                basis.value.chat?.hasApiKey
                                  ? "••••••••（留空保留已保存密钥）"
                                  : "sk-..."
                              }
                              value={draft.chat.apiKeyInput}
                              onChange={(e) => {
                                setDraft({
                                  ...draft,
                                  chat: {
                                    ...draft.chat,
                                    apiKeyInput: e.target.value,
                                  },
                                });
                                setSaved(false);
                              }}
                            />
                            {basis.value.chat?.hasApiKey && (
                              <Button
                                type="button"
                                variant="outline"
                                size="sm"
                                disabled={saving}
                                onClick={() => {
                                  setDraft({
                                    ...draft,
                                    chat: {
                                      ...draft.chat,
                                      clearApiKey: !draft.chat.clearApiKey,
                                      apiKeyInput: "",
                                    },
                                  });
                                  setSaved(false);
                                }}
                              >
                                {draft.chat.clearApiKey
                                  ? "撤销清除"
                                  : "清除密钥"}
                              </Button>
                            )}
                          </div>
                        )}
                      </FormField>
                    </div>
                  )}
                </div>
              ) : (
                <p className="text-xs text-muted-foreground">
                  当前未配置组织自定义 Chat 模型
                  {basis.value.envChatConfigured
                    ? "，开启组织总开关后将使用平台环境变量兜底。"
                    : "。"}
                </p>
              )}
            </div>

            {/* Embedding Model Provider */}
            <div className="space-y-4 rounded-xl border border-border p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="space-y-0.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <h3 className="text-sm font-semibold text-foreground">
                      向量嵌入模型（Embedding）
                    </h3>
                    <StatusBadge
                      tone={
                        basis.value.embedding?.hasApiKey ? "success" : "neutral"
                      }
                    >
                      {basis.value.embedding?.hasApiKey
                        ? "已保存 API Key"
                        : "未保存 API Key"}
                    </StatusBadge>
                  </div>
                  <p className="text-xs text-muted-foreground">
                    阶段 A 写作与翻译可留空；配置后将在阶段 B 解锁双端混合检索与
                    RAG 知识问答。
                  </p>
                </div>
                <div className="flex items-center gap-3">
                  {canWrite && (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      loading={testingCap === "embedding"}
                      loadingText="探测中…"
                      disabled={saving || testingCap !== null}
                      onClick={() => void handleTestConnection("embedding")}
                    >
                      测试 Embedding 连接
                    </Button>
                  )}
                  <Switch
                    id="org-ai-embedding-configured"
                    aria-label="配置组织自定义 Embedding 模型"
                    checked={draft.embedding.configured}
                    disabled={!canWrite || saving}
                    onCheckedChange={(checked) => {
                      setDraft({
                        ...draft,
                        embedding: { ...draft.embedding, configured: checked },
                      });
                      setSaved(false);
                    }}
                  />
                </div>
              </div>

              {renderProbeFeedback(probeResults.embedding)}

              {draft.embedding.configured ? (
                <div className="grid gap-4 sm:grid-cols-2">
                  <FormField
                    id="org-ai-embedding-base-url"
                    label="Base URL"
                    required
                    error={fieldErrors.embeddingBaseUrl}
                  >
                    {(controlProps) => (
                      <Input
                        {...controlProps}
                        readOnly={!canWrite || saving}
                        placeholder="https://api.openai.com/v1"
                        value={draft.embedding.baseUrl}
                        onChange={(e) => {
                          setDraft({
                            ...draft,
                            embedding: {
                              ...draft.embedding,
                              baseUrl: e.target.value,
                            },
                          });
                          setSaved(false);
                        }}
                      />
                    )}
                  </FormField>
                  <FormField
                    id="org-ai-embedding-model"
                    label="模型标识（Model）"
                    required
                    error={fieldErrors.embeddingModel}
                  >
                    {(controlProps) => (
                      <Input
                        {...controlProps}
                        readOnly={!canWrite || saving}
                        placeholder="text-embedding-3-small"
                        value={draft.embedding.model}
                        onChange={(e) => {
                          setDraft({
                            ...draft,
                            embedding: {
                              ...draft.embedding,
                              model: e.target.value,
                            },
                          });
                          setSaved(false);
                        }}
                      />
                    )}
                  </FormField>
                  <FormField
                    id="org-ai-embedding-dimensions"
                    label="向量维度（Dimensions）"
                    required
                    error={fieldErrors.embeddingDimensions}
                  >
                    {(controlProps) => (
                      <Input
                        {...controlProps}
                        type="number"
                        min={1}
                        max={32768}
                        readOnly={!canWrite || saving}
                        value={draft.embedding.dimensions}
                        onChange={(e) => {
                          setDraft({
                            ...draft,
                            embedding: {
                              ...draft.embedding,
                              dimensions: e.target.value,
                            },
                          });
                          setSaved(false);
                        }}
                      />
                    )}
                  </FormField>
                  {canWrite && (
                    <FormField
                      id="org-ai-embedding-api-key"
                      label="API Key（只写不回显）"
                      description={
                        draft.embedding.clearApiKey
                          ? "保存时将清除已存储的 Embedding API Key。"
                          : basis.value.embedding?.hasApiKey
                            ? "留空保留现有密钥；输入新密钥将覆盖更新。"
                            : "未存储密钥。"
                      }
                    >
                      {(controlProps) => (
                        <div className="flex flex-wrap items-center gap-2">
                          <Input
                            {...controlProps}
                            type="password"
                            autoComplete="new-password"
                            className="min-w-0 flex-1"
                            disabled={saving || draft.embedding.clearApiKey}
                            placeholder={
                              basis.value.embedding?.hasApiKey
                                ? "••••••••（留空保留已保存密钥）"
                                : "sk-..."
                            }
                            value={draft.embedding.apiKeyInput}
                            onChange={(e) => {
                              setDraft({
                                ...draft,
                                embedding: {
                                  ...draft.embedding,
                                  apiKeyInput: e.target.value,
                                },
                              });
                              setSaved(false);
                            }}
                          />
                          {basis.value.embedding?.hasApiKey && (
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              disabled={saving}
                              onClick={() => {
                                setDraft({
                                  ...draft,
                                  embedding: {
                                    ...draft.embedding,
                                    clearApiKey: !draft.embedding.clearApiKey,
                                    apiKeyInput: "",
                                  },
                                });
                                setSaved(false);
                              }}
                            >
                              {draft.embedding.clearApiKey
                                ? "撤销清除"
                                : "清除密钥"}
                            </Button>
                          )}
                        </div>
                      )}
                    </FormField>
                  )}
                </div>
              ) : (
                <p className="text-xs text-muted-foreground">
                  当前未配置组织自定义 Embedding 模型
                  {basis.value.envEmbeddingConfigured
                    ? "，将使用平台环境变量兜底。"
                    : "。"}
                </p>
              )}
            </div>

            {/* Reserved Vision Slot */}
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-dashed border-border px-4 py-3 text-xs text-muted-foreground">
              <span>
                多模态视觉槽位（Vision · 二期预留）：
                {basis.value.vision
                  ? `已配置 ${basis.value.vision.model}`
                  : "未配置（一期仅保留底层存储结构，不开放启用）"}
              </span>
              <StatusBadge tone="neutral">二期预留</StatusBadge>
            </div>

            <FormActions
              dirty={dirty}
              saving={saving}
              hideActions={!canWrite}
              cancelLabel="取消修改"
              submitLabel="保存 AI 配置"
              cancelDisabled={!dirty || saving || conflict}
              submitDisabled={!dirty || saving || conflict}
              onCancel={() => {
                setDraft(draftFromSettings(basis.value));
                setFieldErrors({});
                setError("");
                setSaved(false);
              }}
              status={
                saving
                  ? "正在保存 AI 配置…"
                  : saved
                    ? "组织 AI 配置已保存。"
                    : undefined
              }
            />
          </form>
        )}
      </Section>

      {organizationId && (
        <AiUsageSummaryCard
          scope="organization"
          targetId={organizationId}
          canRead={canWrite}
          service={effectiveService}
        />
      )}

      <ConfirmAction
        open={reloadConfirm}
        onOpenChange={setReloadConfirm}
        ariaLabel="确认重新载入组织 AI 配置"
        title="重新载入最新组织 AI 配置？"
        description="重新载入会丢弃当前表单中的本地修改。"
        cancelLabel="保留本地修改"
        confirmLabel="确认重新载入"
        confirmVariant="destructive"
        onConfirm={() => {
          setReloadConfirm(false);
          void load();
        }}
      />
    </div>
  );
}
