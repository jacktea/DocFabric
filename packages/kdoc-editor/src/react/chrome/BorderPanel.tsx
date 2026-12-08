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
      className={`kdoc-border-swatch${active ? " is-active" : ""}`}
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
    <div data-testid="border-panel" className="kdoc-border-panel">
      <div className="kdoc-border-head">
        <div className="kdoc-border-title">{label}</div>
        <Button
          variant="ghost"
          type="button"
          className="kdoc-border-reset"
          onClick={() => {
            setCustomOpen(false);
            onReset();
          }}
        >
          恢复默认
        </Button>
      </div>

      <div className="kdoc-border-row">
        {STYLE_OPTIONS.map((option) => (
          <Button
            variant="ghost"
            key={option.value}
            type="button"
            aria-pressed={value.style === option.value}
            className={`kdoc-border-chip${value.style === option.value ? " is-active" : ""}`}
            onClick={() => onChange(withPatch(value, { style: option.value }))}
          >
            {option.label}
          </Button>
        ))}
      </div>

      <div className="kdoc-border-section-label">粗细</div>
      <div className="kdoc-border-row kdoc-border-row--spaced">
        {BORDER_WIDTH_OPTIONS.map((width) => (
          <Button
            variant="ghost"
            key={width}
            type="button"
            disabled={!enabled}
            aria-pressed={value.width === width}
            className={`kdoc-border-chip${value.width === width ? " is-active" : ""}`}
            onClick={() => onChange(withPatch(value, { width }))}
          >
            {width}px
          </Button>
        ))}
      </div>

      <div className="kdoc-border-section-label">颜色</div>
      <div className="kdoc-border-swatch-grid">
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
          className={`kdoc-border-plus-tile${customOpen ? " is-active" : ""}`}
          onClick={() => setCustomOpen((prev) => !prev)}
        >
          +
        </Button>
      </div>

      <div className="kdoc-color-slider-row">
        <span className="kdoc-color-slider-label">不透明度</span>
        <input
          type="range"
          min={1}
          max={100}
          value={value.opacity}
          disabled={!enabled}
          aria-label="边框不透明度"
          className={`color-range kdoc-color-slider-track kdoc-color-slider-input${enabled ? "" : " is-disabled"}`}
          style={{
            background: `linear-gradient(to right, transparent, ${currentColor})`,
          }}
          onChange={(e) =>
            onChange(withPatch(value, { opacity: Number(e.target.value) }))
          }
        />
        <span className="kdoc-color-slider-value">{value.opacity}%</span>
      </div>

      <div className="kdoc-border-preview-box">
        <div className="kdoc-border-preview-label">预览</div>
        <div
          className="kdoc-border-preview-line"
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
        <div className="kdoc-border-custom-wrap">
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
