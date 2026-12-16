import { useCallback, useEffect, useMemo, useState } from "react";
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
  AiServiceError,
  type AiService,
  type SiteAiSettings,
  type TaggedAi,
} from "../../services/aiService.ts";
import { viewErrorFrom } from "../common/listStates.ts";
import {
  AsyncState,
  ConfirmAction,
  FormActions,
  FormField,
  Section,
  StatusBadge,
} from "../patterns/index.ts";
import { useConsoleServices } from "../../services/consoleServices.ts";

export interface SiteAiSettingsSectionProps {
  siteId: string;
  canEdit: boolean;
  frozen: boolean;
  service?: AiService;
  demo?: boolean;
  onDirtyChange?: (dirty: boolean) => void;
}

export function SiteAiSettingsSection({
  siteId,
  canEdit,
  frozen,
  service,
  demo = false,
  onDirtyChange,
}: SiteAiSettingsSectionProps) {
  const consoleServices = useConsoleServices(demo);
  const effectiveService = useMemo(
    () => service ?? consoleServices.ai,
    [service, consoleServices],
  );
  const writable = canEdit && !frozen;

  const [basis, setBasis] = useState<TaggedAi<SiteAiSettings> | null>(null);
  const [hybridSearchEnabled, setHybridSearchEnabled] = useState(false);
  const [readerQaEnabled, setReaderQaEnabled] = useState(false);
  const [rateLimitRpm, setRateLimitRpm] = useState("20");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState("");
  const [rateError, setRateError] = useState("");
  const [conflict, setConflict] = useState(false);
  const [reloadOpen, setReloadOpen] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    setRateError("");
    try {
      const tagged = await effectiveService.getSiteAiSettings(siteId);
      setBasis(tagged);
      setHybridSearchEnabled(tagged.value.hybridSearchEnabled);
      setReaderQaEnabled(tagged.value.readerQaEnabled);
      setRateLimitRpm(String(tagged.value.rateLimitRpm));
      setConflict(false);
    } catch (err) {
      setError(viewErrorFrom(err).message);
    } finally {
      setLoading(false);
    }
  }, [effectiveService, siteId]);

  useEffect(() => {
    void load();
  }, [load]);

  const parsedRpm = Number(rateLimitRpm.trim());
  const dirty =
    Boolean(basis) &&
    (hybridSearchEnabled !== basis!.value.hybridSearchEnabled ||
      readerQaEnabled !== basis!.value.readerQaEnabled ||
      rateLimitRpm.trim() !== String(basis!.value.rateLimitRpm));

  useEffect(() => {
    onDirtyChange?.(dirty);
  }, [dirty, onDirtyChange]);

  useEffect(() => () => onDirtyChange?.(false), [onDirtyChange]);

  async function handleSave() {
    if (!basis || !writable || !dirty || saving || conflict) return;
    if (
      !Number.isInteger(parsedRpm) ||
      parsedRpm < 1 ||
      parsedRpm > basis.value.maxRateLimitRpm
    ) {
      setRateError(`请输入 1 到 ${basis.value.maxRateLimitRpm} 之间的整数。`);
      return;
    }
    setRateError("");
    setSaving(true);
    setError("");
    setSaved(false);
    try {
      const updated = await effectiveService.replaceSiteAiSettings(
        siteId,
        {
          hybridSearchEnabled,
          readerQaEnabled,
          rateLimitRpm: parsedRpm,
        },
        basis.etag,
      );
      setBasis(updated);
      setHybridSearchEnabled(updated.value.hybridSearchEnabled);
      setReaderQaEnabled(updated.value.readerQaEnabled);
      setRateLimitRpm(String(updated.value.rateLimitRpm));
      setSaved(true);
      setConflict(false);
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

  return (
    <Section
      id="site-ai-settings-heading"
      title="AI 检索与问答"
      description="配置当前站点的混合语义检索、读者端问答抽屉及匿名访客速率限制（均默认关闭）。"
      actions={
        basis ? (
          <StatusBadge
            tone={basis.value.organizationAiEnabled ? "success" : "neutral"}
          >
            {basis.value.organizationAiEnabled
              ? "组织 AI 已开启"
              : "组织 AI 未开启"}
          </StatusBadge>
        ) : undefined
      }
    >
      {loading ? (
        <AsyncState
          state="loading"
          variant="compact"
          loadingLabel="正在加载站点 AI 设置…"
        />
      ) : !basis ? (
        <AsyncState
          state="error"
          variant="compact"
          error={{ message: error || "无法加载站点 AI 设置", err: null }}
          title="无法加载站点 AI 设置"
          primaryAction={{ label: "重试", onClick: () => void load() }}
        />
      ) : (
        <div className="space-y-4">
          {!basis.value.organizationAiEnabled && (
            <Alert variant="info" role="status">
              <ConsoleIcon name="info" size={16} />
              <AlertDescription>
                所属组织尚未启用 AI 总开关；保存配置后将在组织启用 AI
                与向量索引时生效。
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
                  htmlFor="site-ai-hybrid-search"
                  className="text-sm font-medium text-foreground"
                >
                  启用混合语义检索
                </Label>
                <p className="text-xs text-muted-foreground">
                  在站内搜索与 Cmd/Ctrl+K 中叠加 BM25 + 向量语义排序（仅检索当前
                  Active Publication，模型不可用时自动回退关键词检索）。
                </p>
              </div>
              <Switch
                id="site-ai-hybrid-search"
                aria-label="启用混合语义检索"
                checked={hybridSearchEnabled}
                disabled={!writable || saving}
                onCheckedChange={(checked) => {
                  setHybridSearchEnabled(checked);
                  setSaved(false);
                }}
              />
            </div>

            <div className="flex items-start justify-between gap-4 rounded-lg border border-border p-4">
              <div className="min-w-0 space-y-1">
                <Label
                  htmlFor="site-ai-reader-qa"
                  className="text-sm font-medium text-foreground"
                >
                  启用读者端 AI 问答抽屉
                </Label>
                <p className="text-xs text-muted-foreground">
                  在受管渲染站点启用右侧多轮问答与引用溯源抽屉（受限站点按实时读者权限校验，绝不泄露未授权内容）。
                </p>
              </div>
              <Switch
                id="site-ai-reader-qa"
                aria-label="启用读者端 AI 问答抽屉"
                checked={readerQaEnabled}
                disabled={!writable || saving}
                onCheckedChange={(checked) => {
                  setReaderQaEnabled(checked);
                  setSaved(false);
                }}
              />
            </div>

            <FormField
              id="site-ai-rate-limit-rpm"
              label="公开站问答限流（次/分钟）"
              description={`按访客 IP 与匿名会话滑动窗口限流；可配置范围 1–${basis.value.maxRateLimitRpm} 次/分钟（受平台部署上限封顶）。`}
              error={rateError}
            >
              {(controlProps) => (
                <Input
                  {...controlProps}
                  type="number"
                  min={1}
                  max={basis.value.maxRateLimitRpm}
                  className="max-w-xs"
                  readOnly={!writable || saving}
                  value={rateLimitRpm}
                  onChange={(e) => {
                    setRateLimitRpm(e.target.value);
                    setRateError("");
                    setSaved(false);
                  }}
                />
              )}
            </FormField>
          </div>

          <FormActions
            dirty={dirty}
            saving={saving}
            hideActions={!writable}
            cancelLabel="取消"
            submitLabel="保存站点 AI 设置"
            // 该区块未包裹 <form>，默认 type="submit" 的按钮点击不会触发任何提交；
            // 必须显式声明 button 模式让 onClick 直连 handleSave（P9-T006 真实栈缺陷修复）。
            submitType="button"
            cancelDisabled={!dirty || saving || conflict}
            submitDisabled={!dirty || saving || conflict}
            onCancel={() => {
              setHybridSearchEnabled(basis.value.hybridSearchEnabled);
              setReaderQaEnabled(basis.value.readerQaEnabled);
              setRateLimitRpm(String(basis.value.rateLimitRpm));
              setRateError("");
              setError("");
              setSaved(false);
            }}
            onSubmit={() => void handleSave()}
            status={
              saving
                ? "正在保存站点 AI 设置…"
                : saved
                  ? "站点 AI 设置已保存。"
                  : undefined
            }
          />
        </div>
      )}

      <ConfirmAction
        open={reloadOpen}
        onOpenChange={setReloadOpen}
        ariaLabel="确认重新载入站点 AI 设置"
        title="重新载入最新站点 AI 设置？"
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
