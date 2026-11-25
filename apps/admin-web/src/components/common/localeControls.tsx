import { useMemo, useState } from "react";
import { Button, ConsoleIcon } from "@docfabric/ui";
import { SelectControl } from "../patterns/SelectControl.tsx";
import { LOCALE_PRESETS } from "./localeCatalog.ts";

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
 * 单选语言控件（2026-11-25 用户直报）：预设目录供选择；预设之外的存量值
 * （历史自定义语言）仅作展示可选，不再提供自由新增入口——语种词表将收敛到
 * 全局/组织级维护。与文档/FAQ「添加语言变体」弹窗同一份词表（localeCatalog）。
 */
export function LocaleSelect({
  id,
  value,
  onChange,
  disabled,
  required,
  ariaLabel,
}: LocaleSelectProps) {
  const options = useMemo(() => {
    const base: { value: string; label: string }[] = LOCALE_PRESETS.map(
      (preset) => ({
        value: preset.value,
        label: preset.label,
      }),
    );
    if (value && !LOCALE_PRESETS.some((preset) => preset.value === value)) {
      base.push({ value, label: customLabel(value) });
    }
    return base;
  }, [value]);
  return (
    <SelectControl
      id={id}
      aria-label={ariaLabel}
      value={value}
      onChange={onChange}
      disabled={disabled}
      required={required}
      options={options}
      placeholder="选择语言"
    />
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
 * 启用语言多选控件（2026-11-25 用户直报）：预设语言以可点选 chips 呈现；
 * 站点存量自定义语言仍渲染为 chips 可切换/移除，但不再提供新增自定义入口——
 * 语种词表将收敛到全局/组织级维护。
 * 默认语言 chip 不可移除（合同要求启用语言必须包含默认语言）。
 */
export function LocaleChips({
  values,
  defaultLocale,
  onChange,
  disabled,
  error,
}: LocaleChipsProps) {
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
