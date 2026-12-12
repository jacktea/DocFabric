import { useState } from "react";
import {
  Alert,
  AlertDescription,
  Button,
  ConsoleIcon,
  Input,
  Label,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Textarea,
} from "@docfabric/ui";
import { ModalDialog } from "../../patterns/ModalDialog.tsx";
import { HelpTip } from "../../patterns/HelpTip.tsx";
import { LOCALE_PRESETS } from "../../common/localeCatalog.ts";
import { localePattern } from "../../spaces/SpaceMetadataFields.tsx";

/**
 * 添加语言变体（createFaqLocale）：与文档「添加语言变体」共用语言目录；
 * 新语言获得独立 WorkingCopy 与编校状态，内容不自动复制。
 */
export const AddLocaleDialog: React.FC<{
  existingLocales: readonly string[];
  deletedLocales?: readonly string[];
  initialTargetLocale: string | null;
  defaultAudience: string;
  busy: boolean;
  onConfirm: (locale: string, question: string, firstParagraph: string) => void;
  onClose: () => void;
}> = ({
  existingLocales,
  deletedLocales = [],
  initialTargetLocale,
  defaultAudience,
  busy,
  onConfirm,
  onClose,
}) => {
  const existing = new Set(existingLocales.map((l) => l.toLowerCase()));
  const deleted = new Set(deletedLocales.map((l) => l.toLowerCase()));
  const presetAvailable = (value: string) => !existing.has(value.toLowerCase());
  // 2026-11-25 用户直报：不再提供「自定义语言」新增入口；预设之外的存量语言
  // 只在深链指定时作为单个候选项出现。
  const requestedExtra =
    initialTargetLocale &&
    !LOCALE_PRESETS.some((p) => p.value === initialTargetLocale)
      ? initialTargetLocale
      : null;
  const defaultPreset = (() => {
    if (initialTargetLocale && presetAvailable(initialTargetLocale)) {
      return initialTargetLocale;
    }
    return (
      LOCALE_PRESETS.find((p) => presetAvailable(p.value))?.value ??
      requestedExtra ??
      LOCALE_PRESETS[0].value
    );
  })();
  const [preset, setPreset] = useState(defaultPreset);
  const [question, setQuestion] = useState("");
  const [firstParagraph, setFirstParagraph] = useState("");
  const targetLocale = preset;
  const localeValid = new RegExp(`^${localePattern}$`).test(targetLocale);
  const localeExists = existing.has(targetLocale.toLowerCase());
  const valid =
    localeValid &&
    !localeExists &&
    question.trim().length > 0 &&
    firstParagraph.trim().length > 0;
  return (
    <ModalDialog
      label="添加语言变体"
      title="添加语言变体"
      titleAction={
        <HelpTip
          label="查看语言变体说明"
          side="bottom"
          content="同一 FAQ 的不同语言版本各自维护草稿与编校状态，内容不会自动复制。"
        />
      }
      layout="panel"
      size="md"
      onClose={onClose}
      footer={
        <>
          <Button variant="outline" type="button" onClick={onClose}>
            取消
          </Button>
          <Button
            variant="default"
            type="button"
            disabled={!valid || busy}
            onClick={() => onConfirm(targetLocale, question, firstParagraph)}
          >
            添加语言变体
          </Button>
        </>
      }
    >
      <div className="space-y-1.5">
        <Label htmlFor="faq-add-locale-select">目标语言</Label>
        <Select value={preset} onValueChange={setPreset} disabled={busy}>
          <SelectTrigger
            id="faq-add-locale-select"
            aria-label="新语言"
            className="w-full bg-surface"
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {LOCALE_PRESETS.map((item) => {
              const exists = existing.has(item.value.toLowerCase());
              const wasDeleted = deleted.has(item.value.toLowerCase());
              return (
                <SelectItem
                  key={item.value}
                  value={item.value}
                  disabled={exists}
                >
                  {item.label}
                  {exists
                    ? "（已存在）"
                    : wasDeleted
                      ? "（曾删除，重建为新草稿）"
                      : ""}
                </SelectItem>
              );
            })}
            {requestedExtra && (
              <SelectItem value={requestedExtra}>
                {requestedExtra}（自定义）
              </SelectItem>
            )}
          </SelectContent>
        </Select>
      </div>
      {targetLocale &&
        localeValid &&
        !localeExists &&
        deleted.has(targetLocale.toLowerCase()) && (
          <Alert>
            <ConsoleIcon name="info" size={16} />
            <AlertDescription className="text-xs">
              该语言先前已被删除，重新创建将以全新草稿开始；如需保留历史内容，请先关闭此弹窗，从右侧属性栏「已删除语言」中恢复。
            </AlertDescription>
          </Alert>
        )}
      {targetLocale && !localeValid && (
        <p role="alert" className="text-xs text-destructive-surface-foreground">
          请输入合法的 BCP-47 语言标识（例如 en-US、ja-JP）。
        </p>
      )}
      {targetLocale && localeValid && localeExists && (
        <p role="alert" className="text-xs text-destructive-surface-foreground">
          语言变体 {targetLocale} 已存在，请直接切换到该语言编辑。
        </p>
      )}
      <div className="space-y-1.5">
        <Label htmlFor="faq-add-locale-question">问题（必填）</Label>
        <Input
          id="faq-add-locale-question"
          type="text"
          aria-label="新语言问题"
          value={question}
          maxLength={200}
          onChange={(e) => setQuestion(e.target.value)}
        />
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="faq-add-locale-answer">答案首段（必填）</Label>
        <Textarea
          id="faq-add-locale-answer"
          aria-label="新语言答案首段"
          value={firstParagraph}
          onChange={(e) => setFirstParagraph(e.target.value)}
          rows={3}
        />
      </div>
      <p className="text-xs text-muted-foreground">
        新语言沿用当前受众（{defaultAudience}），之后可单独调整。
      </p>
    </ModalDialog>
  );
};
