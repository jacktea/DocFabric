import { useEffect, useMemo, useState } from "react";
import { Button, ConsoleIcon, Input } from "@docfabric/ui";
import { SelectControl } from "../patterns/SelectControl.tsx";
import { CUSTOM_LOCALE_OPTION, LOCALE_PRESETS } from "./localeCatalog.ts";

/** 预设目录之外的当前值展示后缀，提示这是站点已有的自定义语言。 */
const customLabel = (value: string) => `${value}（自定义）`;

function presetLabel(value: string): string {
  return (
    LOCALE_PRESETS.find((preset) => preset.value === value)?.label ??
    customLabel(value)
  );
}

interface LocaleSelectProps {
  id: string;
  /** 当前语言标识（BCP-47，可为空）。 */
  value: string;
  onChange: (value: string) => void;
  disabled?: boolean;
  required?: boolean;
  ariaLabel?: string;
}

/**
 * 单选语言控件（2026-11-25 用户直报）：预设目录 + 「其他自定义语言标识…」，
 * 与文档/FAQ「添加语言变体」弹窗同一份词表（localeCatalog）。选择自定义后
 * 出现输入框，实时回传规范化前的原始输入。
 */
export function LocaleSelect({
  id,
  value,
  onChange,
  disabled,
  required,
  ariaLabel,
}: LocaleSelectProps) {
  const isPreset = LOCALE_PRESETS.some((preset) => preset.value === value);
  const isCustomMode = Boolean(value) && !isPreset;
  const [customMode, setCustomMode] = useState(isCustomMode);
  const [customValue, setCustomValue] = useState(isCustomMode ? value : "");
  useEffect(() => {
    const nextIsCustom = Boolean(value) && !isPreset;
    setCustomMode(nextIsCustom);
    setCustomValue(nextIsCustom ? value : "");
  }, [value, isPreset]);
  const options = useMemo(() => {
    const base: { value: string; label: string }[] = LOCALE_PRESETS.map(
      (preset) => ({
        value: preset.value,
        label: preset.label,
      }),
    );
    if (isCustomMode && value) base.push({ value, label: customLabel(value) });
    base.push({ value: CUSTOM_LOCALE_OPTION, label: "其他自定义语言标识…" });
    return base;
  }, [isCustomMode, value]);
  return (
    <div className="space-y-2">
      <SelectControl
        id={id}
        aria-label={ariaLabel}
        value={customMode ? CUSTOM_LOCALE_OPTION : value}
        onChange={(next) => {
          if (next === CUSTOM_LOCALE_OPTION) {
            setCustomMode(true);
            setCustomValue("");
            onChange("");
          } else {
            setCustomMode(false);
            onChange(next);
          }
        }}
        disabled={disabled}
        required={required}
        options={options}
        placeholder="选择语言"
      />
      {customMode && (
        <Input
          id={`${id}-custom`}
          aria-label="自定义 BCP-47 语言标识"
          placeholder="例如：zh-TW、pt-BR"
          value={customValue}
          disabled={disabled}
          onChange={(e) => {
            setCustomValue(e.target.value);
            onChange(e.target.value.trim());
          }}
        />
      )}
    </div>
  );
}

interface LocaleChipsProps {
  /** 已启用语言（含默认语言）。 */
  values: string[];
  defaultLocale: string;
  onChange: (values: string[]) => void;
  disabled?: boolean;
  /** 超出上限等校验错误提示；非空时红字展示。 */
  error?: string;
}

/**
 * 启用语言多选控件（2026-11-25 用户直报）：预设语言以可点选 chips 呈现，
 * 站点已有的自定义语言同样渲染为 chips；底部输入可追加自定义 BCP-47 语言。
 * 默认语言 chip 不可移除（合同要求启用语言必须包含默认语言）。
 */
export function LocaleChips({
  values,
  defaultLocale,
  onChange,
  disabled,
  error,
}: LocaleChipsProps) {
  const [customInput, setCustomInput] = useState("");
  const [localError, setLocalError] = useState("");
  const extraLocales = useMemo(
    () =>
      values.filter(
        (value) => !LOCALE_PRESETS.some((preset) => preset.value === value),
      ),
    [values],
  );
  const chips = useMemo(() => {
    const presetChips = LOCALE_PRESETS.map((preset) => ({
      value: preset.value,
      label: preset.label,
      enabled: values.some(
        (value) => value.toLowerCase() === preset.value.toLowerCase(),
      ),
    }));
    const customChips = extraLocales.map((value) => ({
      value,
      label: customLabel(value),
      enabled: true,
    }));
    return [...presetChips, ...customChips];
  }, [values, extraLocales]);
  const toggle = (value: string) => {
    if (disabled) return;
    if (
      value.toLowerCase() === defaultLocale.toLowerCase() &&
      values.some((v) => v.toLowerCase() === value.toLowerCase())
    ) {
      setLocalError("默认语言必须保留在启用语言中。");
      return;
    }
    setLocalError("");
    const exists = values.some((v) => v.toLowerCase() === value.toLowerCase());
    if (exists) {
      onChange(values.filter((v) => v.toLowerCase() !== value.toLowerCase()));
    } else {
      if (values.length >= 30) {
        setLocalError("启用语言最多 30 种。");
        return;
      }
      onChange([...values, value]);
    }
  };
  const addCustom = () => {
    const candidate = customInput.trim();
    if (!candidate) return;
    if (
      values.some((v) => v.toLowerCase() === candidate.toLowerCase()) ||
      LOCALE_PRESETS.some(
        (p) => p.value.toLowerCase() === candidate.toLowerCase(),
      )
    ) {
      setLocalError(`语言 ${candidate} 已在启用列表中。`);
      return;
    }
    if (values.length >= 30) {
      setLocalError("启用语言最多 30 种。");
      return;
    }
    setLocalError("");
    onChange([...values, candidate]);
    setCustomInput("");
  };
  return (
    <div className="space-y-2">
      <div
        role="group"
        aria-label="启用语言"
        data-testid="site-enabled-locales"
        className="flex flex-wrap gap-1.5"
      >
        {chips.map((chip) => {
          const locked =
            chip.enabled &&
            chip.value.toLowerCase() === defaultLocale.toLowerCase();
          return (
            <Button
              key={chip.value}
              type="button"
              role="checkbox"
              aria-checked={chip.enabled}
              disabled={disabled}
              title={locked ? "默认语言不可移除" : undefined}
              variant={chip.enabled ? "secondary" : "outline"}
              size="sm"
              onClick={() => toggle(chip.value)}
              className={`h-7 rounded-full gap-1 px-2.5 text-xs font-medium ${
                chip.enabled
                  ? "border-primary/30 bg-accent text-primary hover:bg-accent hover:text-primary"
                  : "text-muted-foreground hover:text-primary"
              }`}
            >
              {chip.enabled && <ConsoleIcon name="check" size={12} />}
              {chip.label}
            </Button>
          );
        })}
      </div>
      <div className="flex max-w-xs items-center gap-2">
        <Input
          aria-label="自定义 BCP-47 语言标识"
          placeholder="添加自定义语言，如 zh-TW"
          className="h-8 text-xs"
          value={customInput}
          disabled={disabled}
          onChange={(e) => setCustomInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              addCustom();
            }
          }}
        />
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="shrink-0"
          disabled={disabled || !customInput.trim()}
          onClick={addCustom}
        >
          <ConsoleIcon name="add" size={12} />
          添加
        </Button>
      </div>
      {(localError || error) && (
        <p className="text-xs text-destructive-surface-foreground" role="alert">
          {localError || error}
        </p>
      )}
    </div>
  );
}

/** 语言标识的展示名：预设给双语 label，自定义原样展示。 */
export function localeDisplayName(value: string): string {
  return presetLabel(value);
}
