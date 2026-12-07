// 边框面板（P2-T033）。单元格边框与表格外框共用同一套控件：
// 样式四选一（无/实线/虚线/点线）+ 粗细四档 + 颜色色板/自定义 + 不透明度。
//
// 合同语义：一组 attrs 作用于四条边；「默认」= 不写 attrs（继承渲染端默认
// 边框），「无」= 显式 borderStyle:"none"（明确不画边框）。两者必须可区分，
// 因此面板同时提供「恢复默认」。颜色/粗细/透明度选择会把未设置的样式提升为
// 实线，避免"选了颜色却看不到边框"。
import { useEffect, useRef, useState } from "react";
import {
  BORDER_WIDTH_OPTIONS,
  DEFAULT_BORDER_COLOR,
  type BorderState,
  type BorderStyle,
} from "../../core/index.ts";
import {
  colorWithOpacity,
  fillDarkPresets,
  fillLightPresets,
  isContractOpacity,
  normalizeHex,
} from "../../core/index.ts";
import { Button } from "./EditorPrimitives.tsx";
import { CustomColorPanel, FloatingCards } from "./ColorPickerPanels.tsx";
import { EditorIcon } from "./EditorIcon.tsx";

const STYLE_OPTIONS: Array<{ value: BorderStyle; label: string }> = [
  { value: "none", label: "无" },
  { value: "solid", label: "实线" },
  { value: "dashed", label: "虚线" },
  { value: "dotted", label: "点线" },
];

const withPatch = (state: BorderState, patch: Partial<BorderState>) => ({
  ...state,
  ...patch,
});

function Swatch({
  color,
  label,
  active,
  onSelect,
}: {
  color: string;
  label: string;
  active: boolean;
  onSelect: () => void;
}) {
  return (
    <Button
      variant="ghost"
      type="button"
      title={label}
      aria-label={label}
      aria-pressed={active}
      className={`h-[26px] w-[26px] rounded-md border transition-transform hover:scale-105 ${
        active ? "ring-2 ring-ring border-transparent" : "border-border"
      }`}
      style={{ backgroundColor: color }}
      onClick={onSelect}
    />
  );
}

export function BorderPanelContent({
  value,
  onChange,
  onReset,
  label = "边框",
}: {
  value: BorderState;
  onChange: (next: BorderState) => void;
  onReset: () => void;
  label?: string;
}) {
  const [customOpen, setCustomOpen] = useState(false);
  const currentColor = normalizeHex(value.color) ?? DEFAULT_BORDER_COLOR;
  const enabled = value.style !== null && value.style !== "none";
  const setColor = (hex: string) =>
    onChange(
      withPatch(value, {
        color: hex,
        style:
          value.style === null || value.style === "none"
            ? "solid"
            : value.style,
      }),
    );
  return (
    <div
      data-testid="border-panel"
      className="w-[320px] shrink-0 rounded-2xl border border-border bg-card text-card-foreground p-4 shadow-2xl"
    >
      <div className="mb-2 flex items-center justify-between">
        <div className="text-[11px] font-medium text-muted-foreground">
          {label}
        </div>
        <Button
          variant="ghost"
          type="button"
          className="text-[11px] text-muted-foreground hover:text-primary"
          onClick={() => {
            setCustomOpen(false);
            onReset();
          }}
        >
          恢复默认
        </Button>
      </div>

      <div className="flex gap-1">
        {STYLE_OPTIONS.map((option) => (
          <Button
            variant="ghost"
            key={option.value}
            type="button"
            aria-pressed={value.style === option.value}
            className={`h-8 flex-1 rounded-md border text-xs transition-colors ${
              value.style === option.value
                ? "border-primary bg-accent text-accent-foreground font-medium"
                : "border-border text-muted-foreground hover:bg-muted"
            }`}
            onClick={() => onChange(withPatch(value, { style: option.value }))}
          >
            {option.label}
          </Button>
        ))}
      </div>

      <div className="mt-3 text-[11px] text-muted-foreground">粗细</div>
      <div className="mt-1 flex gap-1">
        {BORDER_WIDTH_OPTIONS.map((width) => (
          <Button
            variant="ghost"
            key={width}
            type="button"
            disabled={!enabled}
            aria-pressed={value.width === width}
            className={`h-8 flex-1 rounded-md border text-xs transition-colors ${
              value.width === width
                ? "border-primary bg-accent text-accent-foreground font-medium"
                : "border-border text-muted-foreground hover:bg-muted"
            } ${enabled ? "" : "opacity-40 cursor-not-allowed"}`}
            onClick={() => onChange(withPatch(value, { width }))}
          >
            {width}px
          </Button>
        ))}
      </div>

      <div className="mt-3 text-[11px] text-muted-foreground">颜色</div>
      <div className="mt-1 flex flex-wrap gap-1">
        {fillLightPresets.map((preset) => (
          <Swatch
            key={preset.value}
            color={colorWithOpacity(preset.value, value.opacity)}
            label={preset.label}
            active={currentColor === preset.value}
            onSelect={() => setColor(preset.value)}
          />
        ))}
        {fillDarkPresets.map((preset) => (
          <Swatch
            key={preset.value}
            color={colorWithOpacity(preset.value, value.opacity)}
            label={preset.label}
            active={currentColor === preset.value}
            onSelect={() => setColor(preset.value)}
          />
        ))}
        <Button
          variant="ghost"
          type="button"
          title="自定义边框颜色"
          aria-label="自定义边框颜色"
          aria-expanded={customOpen}
          className={`flex h-[26px] w-[26px] items-center justify-center rounded-md text-lg leading-none transition-colors ${
            customOpen
              ? "bg-accent text-primary ring-2 ring-ring"
              : "bg-muted text-muted-foreground hover:bg-muted/80"
          }`}
          onClick={() => setCustomOpen((prev) => !prev)}
        >
          +
        </Button>
      </div>

      <div className="mt-3 flex items-center gap-2">
        <span className="text-[11px] text-muted-foreground">不透明度</span>
        <input
          type="range"
          min={1}
          max={100}
          value={value.opacity}
          disabled={!enabled}
          aria-label="边框不透明度"
          className={`color-range h-3 flex-1 ${enabled ? "" : "opacity-40"}`}
          style={{
            background: `linear-gradient(to right, transparent, ${currentColor})`,
          }}
          onChange={(e) =>
            onChange(withPatch(value, { opacity: Number(e.target.value) }))
          }
        />
        <span className="w-9 text-right text-[11px] text-slate-500">
          {value.opacity}%
        </span>
      </div>

      <div className="mt-3 rounded-md border border-slate-100 bg-slate-50 px-3 py-2">
        <div className="text-[10px] text-slate-400">预览</div>
        <div
          className="mt-1 h-6 rounded"
          style={{
            border: enabled
              ? `${value.width}px ${value.style} ${colorWithOpacity(currentColor, value.opacity)}`
              : value.style === "none"
                ? "none"
                : `1px solid ${DEFAULT_BORDER_COLOR}`,
          }}
        />
      </div>

      {customOpen && (
        <div className="mt-3 border-t border-slate-100 pt-3">
          <CustomColorPanel
            value={currentColor}
            alphaEnabled
            alpha={value.opacity}
            onAlphaChange={(opacity) => {
              if (isContractOpacity(opacity))
                onChange(withPatch(value, { opacity }));
            }}
            onPick={(hex, opacity) =>
              onChange(
                withPatch(value, {
                  color: hex,
                  opacity,
                  style:
                    value.style === null || value.style === "none"
                      ? "solid"
                      : value.style,
                }),
              )
            }
          />
        </div>
      )}
    </div>
  );
}

export function BorderControl({
  value,
  onChange,
  onReset,
  label = "边框",
  onOpenChange,
  disabled = false,
}: {
  value: BorderState;
  onChange: (next: BorderState) => void;
  onReset: () => void;
  label?: string;
  onOpenChange?: (open: boolean) => void;
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const anchorRef = useRef<HTMLButtonElement>(null);
  const close = () => {
    setOpen(false);
    onOpenChange?.(false);
  };
  useEffect(() => {
    if (disabled && open) close();
  }, [disabled, open]);
  const toggle = () => {
    if (disabled) return;
    if (open) close();
    else {
      setOpen(true);
      onOpenChange?.(true);
    }
  };
  return (
    <>
      <Button
        variant="ghost"
        size="icon-sm"
        ref={anchorRef}
        type="button"
        disabled={disabled}
        aria-disabled={disabled ? "true" : undefined}
        title={label}
        aria-label={label}
        aria-expanded={disabled ? false : open}
        onMouseDown={(e) => e.preventDefault()}
        onClick={toggle}
        className={`editor-icon-button has-chevron${open ? " is-active" : ""}`}
      >
        <EditorIcon name="border" size={16} accent={value.color ?? undefined} />
        <EditorIcon
          name="chevron-down"
          size={8}
          className="editor-icon-chevron"
        />
      </Button>
      {open && anchorRef.current && (
        <FloatingCards anchor={anchorRef.current} onClose={close} deps={null}>
          <BorderPanelContent
            value={value}
            onChange={onChange}
            onReset={onReset}
            label={label}
          />
        </FloatingCards>
      )}
    </>
  );
}
