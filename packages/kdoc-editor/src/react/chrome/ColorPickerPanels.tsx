// 编辑器统一取色器（2026-11-05 用户提供的设计规范）。
//
// 结构按截图：主面板（预设色板）与「+」打开的**自定义取色面板是两张独立
// 卡片**，不共用一个容器；两者一起渲染在 body 上的 portal 里（position:
// fixed），彻底避开编辑器画布 overflow / 属性栏层叠造成的裁切与遮挡。
//
// 合同边界（P2-T033）：
// - 持久化颜色为 6 位 HEX（textStyle.color / highlight.attrs.color /
//   tableCell.backgroundColor / borderColor）；
// - 文字背景、单元格底色与边框支持整数百分比透明度（1..100，省略 = 100）；
// - 文字颜色本身保持不透明（文字 alpha 会损害可读性，见 Issue 定案），
//   因此文字颜色自定义面板的 A 滑杆仍禁用并注明。
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  colorWithOpacity,
  cssRgba,
  fillDarkPresets,
  fillLightPresets,
  hexToHsv,
  hexToRgb,
  highlightColor,
  highlightPresets,
  hsvToHex,
  isContractOpacity,
  normalizeHex,
  rgbToHex,
  textColorPresets,
  type Hsv,
} from "../../core/index.ts";
import { isEventInsideNode } from "../../core/domRoot.ts";
import {
  Button,
  Input,
  useKdocEditorPortalContainer,
} from "./EditorPrimitives.tsx";
import { EditorIcon } from "./EditorIcon.tsx";

const DEFAULT_COLOR_NOTE = "文字颜色保持不透明（P2-T033 定案）";

function SectionLabel({ children }: { children: React.ReactNode }) {
  return (
    <div className="text-[11px] font-medium text-slate-500 mb-2 px-0.5">
      {children}
    </div>
  );
}

function NoColorSwatch({
  active,
  onSelect,
}: {
  active: boolean;
  onSelect: () => void;
}) {
  return (
    <Button
      variant="ghost"
      type="button"
      title="无"
      aria-label="无"
      aria-pressed={active}
      className={`flex h-[30px] w-[30px] items-center justify-center rounded-md border bg-card text-muted-foreground transition-transform hover:scale-105 ${
        active ? "ring-2 ring-ring border-transparent" : "border-border"
      }`}
      onMouseDown={(e) => e.preventDefault()}
      onClick={onSelect}
    >
      <EditorIcon name="no-color" size={16} />
    </Button>
  );
}

function FillSwatch({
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
      className={`h-[30px] w-[30px] rounded-md border transition-transform hover:scale-105 ${
        active ? "ring-2 ring-ring border-transparent" : "border-border"
      }`}
      style={{ backgroundColor: color }}
      onMouseDown={(e) => e.preventDefault()}
      onClick={onSelect}
    />
  );
}

function LetterSwatch({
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
      aria-label={`文字颜色 ${label}`}
      aria-pressed={active}
      className={`flex h-[30px] w-[30px] items-center justify-center rounded-md border bg-card text-[13px] font-semibold leading-none transition-transform hover:scale-105 ${
        active ? "ring-2 ring-ring border-transparent" : "border-border"
      }`}
      style={{ color }}
      onMouseDown={(e) => e.preventDefault()}
      onClick={onSelect}
    >
      A
    </Button>
  );
}

function PlusTile({
  active,
  onClick,
  title,
}: {
  active: boolean;
  onClick: () => void;
  title: string;
}) {
  return (
    <Button
      variant="ghost"
      type="button"
      title={title}
      aria-label={title}
      aria-expanded={active}
      className={`flex h-[30px] w-[30px] items-center justify-center rounded-md text-lg leading-none transition-colors ${
        active
          ? "bg-accent text-primary ring-2 ring-ring"
          : "bg-muted text-muted-foreground hover:bg-muted/80"
      }`}
      onMouseDown={(e) => e.preventDefault()}
      onClick={onClick}
    >
      <EditorIcon name="plus" size={14} />
    </Button>
  );
}

const clampByte = (value: number) => Math.max(0, Math.min(255, value));

/**
 * 自定义取色面板（独立卡片）：SV 渐变 + 色相 + 透明度 + HEX/RGB/A 输入。
 * 透明度 `alphaEnabled=false` 时控件禁用（合同无 alpha 存储位）。
 */
export function CustomColorPanel({
  value,
  onPick,
  alphaEnabled = false,
  alphaNote = DEFAULT_COLOR_NOTE,
  alpha: alphaProp,
  onAlphaChange,
}: {
  value: string;
  onPick: (hex: string, alphaPercent: number) => void;
  alphaEnabled?: boolean;
  alphaNote?: string;
  /** 受控透明度（1..100）；未提供时使用面板内部状态。 */
  alpha?: number;
  onAlphaChange?: (alphaPercent: number) => void;
}) {
  const initial = normalizeHex(value) ?? "#000000";
  const [hsv, setHsv] = useState<Hsv>(() => hexToHsv(initial));
  const [hexInput, setHexInput] = useState(initial);
  const [alphaState, setAlphaState] = useState(100);
  const alpha =
    alphaEnabled && isContractOpacity(alphaProp) ? alphaProp : alphaState;
  // 在拖动/输入时派发的颜色会回流到 value；用 ref 避免把自己的写入当成
  // 外部变更再重置面板（否则拖动会被打断）。
  const lastSent = useRef(initial);

  useEffect(() => {
    const next = normalizeHex(value);
    if (!next || next === lastSent.current) return;
    lastSent.current = next;
    setHsv(hexToHsv(next));
    setHexInput(next);
  }, [value]);

  const currentHex = hsvToHex(hsv);
  const effectiveAlpha = alphaEnabled ? alpha : 100;
  const commit = (next: Hsv) => {
    setHsv(next);
    const hex = hsvToHex(next);
    setHexInput(hex);
    lastSent.current = hex;
    onPick(hex, effectiveAlpha);
  };
  const commitAlpha = (next: number) => {
    const clamped = Math.max(1, Math.min(100, Math.round(next)));
    setAlphaState(clamped);
    // 受控时由父级持久化；未提供回调时退回颜色回调（仍带 alpha）。
    if (onAlphaChange) onAlphaChange(clamped);
    else onPick(currentHex, clamped);
  };
  const commitHex = (input: string) => {
    const hex = normalizeHex(input);
    if (hex) commit(hexToHsv(hex));
    else setHexInput(hsvToHex(hsv));
  };
  const commitRgb = (part: "r" | "g" | "b", raw: string) => {
    const parsed = Number.parseInt(raw, 10);
    if (!Number.isFinite(parsed)) return;
    const rgb = hexToRgb(hsvToHex(hsv)) ?? { r: 0, g: 0, b: 0 };
    commit(hexToHsv(rgbToHex({ ...rgb, [part]: clampByte(parsed) })));
  };

  const svRef = useRef<HTMLDivElement>(null);
  const updateSv = (clientX: number, clientY: number) => {
    const rect = svRef.current?.getBoundingClientRect();
    if (!rect) return;
    const s = Math.round(((clientX - rect.left) / rect.width) * 100);
    const v = Math.round((1 - (clientY - rect.top) / rect.height) * 100);
    commit({
      h: hsv.h,
      s: Math.max(0, Math.min(100, s)),
      v: Math.max(0, Math.min(100, v)),
    });
  };

  const rgb = hexToRgb(currentHex) ?? { r: 0, g: 0, b: 0 };

  return (
    <div
      data-testid="custom-color-panel"
      className="w-[278px] shrink-0 rounded-2xl border border-slate-200/90 bg-white p-4 shadow-2xl"
    >
      <div
        ref={svRef}
        data-testid="color-sv"
        className="relative h-[150px] w-full cursor-crosshair overflow-hidden rounded-lg"
        style={{
          background: `linear-gradient(to top, #000, transparent), linear-gradient(to right, #fff, hsl(${hsv.h} 100% 50%))`,
        }}
        onPointerDown={(e) => {
          e.currentTarget.setPointerCapture(e.pointerId);
          updateSv(e.clientX, e.clientY);
        }}
        onPointerMove={(e) => {
          if (e.currentTarget.hasPointerCapture(e.pointerId))
            updateSv(e.clientX, e.clientY);
        }}
      >
        <span
          className="pointer-events-none absolute h-4 w-4 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white shadow-[0_0_0_1px_rgba(15,23,42,0.35)]"
          style={{
            left: `${hsv.s}%`,
            top: `${100 - hsv.v}%`,
            backgroundColor: currentHex,
          }}
        />
      </div>

      <div className="mt-3 flex items-center gap-2">
        <span
          className="h-6 w-6 shrink-0 rounded-full border border-slate-200"
          style={{ backgroundColor: cssRgba(currentHex, effectiveAlpha) }}
        />
        <div className="flex-1">
          <input
            type="range"
            min={0}
            max={360}
            value={hsv.h}
            aria-label="色相"
            className="color-range h-3 w-full"
            style={{
              background:
                "linear-gradient(to right, #ff0000, #ffff00, #00ff00, #00ffff, #0000ff, #ff00ff, #ff0000)",
            }}
            onChange={(e) => commit({ ...hsv, h: Number(e.target.value) })}
          />
        </div>
      </div>

      <div className="mt-2.5 flex items-center gap-2">
        <span className="color-checker relative h-6 w-6 shrink-0 rounded-full border border-slate-200">
          <span
            className="absolute inset-0 rounded-full"
            style={{ backgroundColor: cssRgba(currentHex, alpha) }}
          />
        </span>
        <div className="flex-1">
          <input
            type="range"
            min={1}
            max={100}
            value={effectiveAlpha}
            disabled={!alphaEnabled}
            aria-label="不透明度"
            className={`color-range h-3 w-full ${alphaEnabled ? "" : "opacity-40"}`}
            style={{
              background: `linear-gradient(to right, transparent, ${currentHex})`,
            }}
            onChange={(e) => commitAlpha(Number(e.target.value))}
          />
        </div>
      </div>
      {!alphaEnabled && (
        <p className="mt-1.5 text-[10px] leading-4 text-slate-400">
          {alphaNote}
        </p>
      )}

      <div className="mt-3 flex items-end gap-1">
        <label className="flex flex-col gap-0.5">
          <Input
            value={hexInput}
            aria-label="HEX"
            spellCheck={false}
            className="w-[72px] uppercase"
            onChange={(e) => setHexInput(e.target.value)}
            onBlur={(e) => commitHex(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") commitHex(e.currentTarget.value);
            }}
          />
          <span className="text-center text-[10px] text-slate-400">HEX</span>
        </label>
        {(["r", "g", "b"] as const).map((part) => (
          <label key={part} className="flex flex-col gap-0.5">
            <Input
              type="number"
              min={0}
              max={255}
              value={rgb[part]}
              aria-label={part.toUpperCase()}
              className="w-[33px] px-1"
              onChange={(e) => commitRgb(part, e.target.value)}
            />
            <span className="text-center text-[10px] text-slate-400">
              {part.toUpperCase()}
            </span>
          </label>
        ))}
        <label className="flex flex-col gap-0.5">
          <Input
            type="number"
            min={1}
            max={100}
            value={effectiveAlpha}
            disabled={!alphaEnabled}
            aria-label="A%"
            className="w-[38px] px-1"
            onChange={(e) => commitAlpha(Number(e.target.value))}
          />
          <span className="text-center text-[10px] text-slate-400">A%</span>
        </label>
      </div>
    </div>
  );
}

export interface HighlightControl {
  active: boolean;
  /** 当前生效的高亮色（无 attrs 时是默认黄色）。 */
  color: string;
  /** 不透明度百分比（1..100）。 */
  opacity: number;
  onColor: (hex: string, opacity: number) => void;
  onOpacity: (opacity: number) => void;
  onToggle: () => void;
  onClear: () => void;
}

/** 主面板：文字颜色（字母色板）+ 背景颜色（多色 + 透明度，P2-T033）。 */
function TextColorPresetCard({
  color,
  onColor,
  highlight,
  customOpen,
  onToggleCustom,
}: {
  color: string;
  onColor: (hex: string) => void;
  highlight: HighlightControl;
  customOpen: "text" | "highlight" | null;
  onToggleCustom: (kind: "text" | "highlight") => void;
}) {
  const current = normalizeHex(color);
  const highlightCurrent = normalizeHex(highlight.color) ?? highlightColor;
  return (
    <div
      data-testid="color-preset-card"
      className="w-[350px] shrink-0 rounded-2xl border border-slate-200/90 bg-white p-4 shadow-2xl"
    >
      <SectionLabel>文字颜色</SectionLabel>
      <div className="flex flex-wrap gap-1">
        {textColorPresets.map((preset) => (
          <LetterSwatch
            key={preset.value}
            color={preset.value}
            label={preset.label}
            active={current === preset.value}
            onSelect={() => onColor(preset.value)}
          />
        ))}
      </div>
      <div className="mt-2 flex items-center gap-1">
        <span
          title={current ? `当前颜色 ${current}` : "当前颜色"}
          className="flex h-[30px] w-[30px] items-center justify-center rounded-md border border-slate-200 bg-white text-[13px] font-semibold leading-none"
          style={{ color: current ?? undefined }}
        >
          A
        </span>
        <PlusTile
          title="自定义文字颜色"
          active={customOpen === "text"}
          onClick={() => onToggleCustom("text")}
        />
      </div>

      <div className="mt-4">
        <SectionLabel>背景颜色</SectionLabel>
      </div>
      <div className="flex flex-wrap gap-1">
        <NoColorSwatch
          active={!highlight.active}
          onSelect={highlight.onClear}
        />
        {highlightPresets.map((preset) => (
          <FillSwatch
            key={preset.value}
            color={colorWithOpacity(preset.value, highlight.opacity)}
            label={preset.label}
            active={highlight.active && highlightCurrent === preset.value}
            onSelect={() => highlight.onColor(preset.value, highlight.opacity)}
          />
        ))}
        <PlusTile
          title="自定义背景颜色"
          active={customOpen === "highlight"}
          onClick={() => onToggleCustom("highlight")}
        />
      </div>

      <div className="mt-3 flex items-center gap-2">
        <span className="text-[11px] text-slate-500">不透明度</span>
        <input
          type="range"
          min={1}
          max={100}
          value={highlight.opacity}
          disabled={!highlight.active}
          aria-label="文字背景不透明度"
          className={`color-range h-3 flex-1 ${highlight.active ? "" : "opacity-40"}`}
          style={{
            background: `linear-gradient(to right, transparent, ${highlightCurrent})`,
          }}
          onChange={(e) => highlight.onOpacity(Number(e.target.value))}
        />
        <span className="w-9 text-right text-[11px] text-slate-500">
          {highlight.opacity}%
        </span>
      </div>
      <p className="mt-2 text-[10px] leading-4 text-slate-400">
        透明度作用于背景，不影响文字本身。
      </p>
    </div>
  );
}

/** 主面板：单元格底色（无 + 浅色行 + 深色行 + 自定义入口 + 不透明度）。 */
function FillColorPresetCard({
  color,
  onColor,
  opacity,
  onOpacity,
  label,
  customOpen,
  onToggleCustom,
}: {
  color: string;
  onColor: (hex: string | null, opacity: number) => void;
  opacity: number;
  onOpacity: (opacity: number) => void;
  label: string;
  customOpen: boolean;
  onToggleCustom: () => void;
}) {
  const current = normalizeHex(color);
  return (
    <div
      data-testid="color-preset-card"
      className="w-[350px] shrink-0 rounded-2xl border border-slate-200/90 bg-white p-4 shadow-2xl"
    >
      <SectionLabel>{label}</SectionLabel>
      <div className="flex flex-wrap gap-1">
        <NoColorSwatch
          active={!current}
          onSelect={() => onColor(null, opacity)}
        />
        {fillLightPresets.map((preset) => (
          <FillSwatch
            key={preset.value}
            color={colorWithOpacity(preset.value, opacity)}
            label={preset.label}
            active={current === preset.value}
            onSelect={() => onColor(preset.value, opacity)}
          />
        ))}
      </div>
      <div className="mt-2 flex flex-wrap gap-1">
        {fillDarkPresets.map((preset) => (
          <FillSwatch
            key={preset.value}
            color={colorWithOpacity(preset.value, opacity)}
            label={preset.label}
            active={current === preset.value}
            onSelect={() => onColor(preset.value, opacity)}
          />
        ))}
        <PlusTile
          title="自定义颜色"
          active={customOpen}
          onClick={onToggleCustom}
        />
      </div>

      <div className="mt-4 border-t border-slate-100 pt-3">
        <div className="flex items-center justify-between text-[11px] text-slate-500">
          <span>不透明度</span>
          <span>{opacity}%</span>
        </div>
        <input
          type="range"
          min={1}
          max={100}
          value={opacity}
          disabled={!current}
          aria-label="不透明度"
          className={`color-range mt-1 h-3 w-full ${current ? "" : "opacity-40"}`}
          style={{
            background: `linear-gradient(to right, transparent, ${current ?? "#000000"})`,
          }}
          onChange={(e) => onOpacity(Number(e.target.value))}
        />
        <p className="mt-1 text-[10px] leading-4 text-slate-400">
          透明度作用于底色，不影响文字。
        </p>
      </div>
    </div>
  );
}

/**
 * 浮层容器：主面板与自定义面板是**两张独立卡片**，渲染在 body portal 上，
 * position:fixed 按触发按钮的实时视口矩形定位（右/下越界时翻转/夹取）。
 * 这样不会被 `.editor-canvas` 的 overflow 裁切，也不会被属性栏盖住。
 */
export function FloatingCards({
  anchor,
  onClose,
  deps,
  children,
}: {
  anchor: HTMLElement;
  onClose: () => void;
  deps: unknown;
  children: React.ReactNode;
}) {
  const rowRef = useRef<HTMLDivElement>(null);
  const portalContainer = useKdocEditorPortalContainer(anchor);
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);

  useLayoutEffect(() => {
    const place = () => {
      const el = rowRef.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      const a = anchor.getBoundingClientRect();
      const margin = 8;
      const gap = 6;
      let left = a.left;
      if (left + rect.width > window.innerWidth - margin)
        left = window.innerWidth - margin - rect.width;
      left = Math.max(margin, left);
      let top = a.bottom + gap;
      if (top + rect.height > window.innerHeight - margin)
        top = Math.max(margin, a.top - rect.height - gap);
      setPos({ top, left });
    };
    place();
    window.addEventListener("resize", place);
    document.addEventListener("scroll", place, true);
    return () => {
      window.removeEventListener("resize", place);
      document.removeEventListener("scroll", place, true);
    };
    // deps 变化（如自定义面板开合改变浮层尺寸）时重新测量。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [anchor, deps]);

  useEffect(() => {
    // capture 阶段监听 document：编辑器/表格/气泡内部即使 stopPropagation，
    // 卡片外的点击也一定能关闭浮层（冒泡阶段监听会漏掉这类事件——这正是
    // "点表格能关、点别处关不掉"的根因）。触发按钮自身除外，交给它的
    // onClick 做开合切换。Esc 同样关闭。
    const handle = (event: Event) => {
      if (isEventInsideNode(event, rowRef.current)) return;
      if (isEventInsideNode(event, anchor)) return;
      onClose();
    };
    const downEvent = "PointerEvent" in window ? "pointerdown" : "mousedown";
    document.addEventListener(downEvent, handle, true);
    const handleKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    document.addEventListener("keydown", handleKey, true);
    return () => {
      document.removeEventListener(downEvent, handle, true);
      document.removeEventListener("keydown", handleKey, true);
    };
  }, [anchor, onClose]);

  if (!portalContainer) return null;

  return createPortal(
    <div
      ref={rowRef}
      className="kdoc-floating-cards"
      style={
        pos
          ? { top: pos.top, left: pos.left }
          : { top: -9999, left: -9999, visibility: "hidden" }
      }
    >
      {children}
    </div>,
    portalContainer,
  );
}

const usePickerState = (onOpenChange?: (open: boolean) => void) => {
  const [open, setOpen] = useState(false);
  const anchorRef = useRef<HTMLButtonElement>(null);
  const close = () => {
    setOpen(false);
    onOpenChange?.(false);
  };
  const toggle = () => {
    if (open) {
      close();
      return;
    }
    setOpen(true);
    onOpenChange?.(true);
  };
  return { open, anchorRef, close, toggle };
};

/**
 * 工具栏触发按钮 + 浮层（文字颜色 + 文字背景）。表格气泡与正文气泡共用
 * 同一套统一图标按钮与面板结构。
 */
export function TextColorControl({
  color,
  onColor,
  highlight,
  alphaNote,
  onOpenChange,
  disabled = false,
}: {
  color: string;
  onColor: (hex: string) => void;
  highlight: HighlightControl;
  alphaNote?: string;
  onOpenChange?: (open: boolean) => void;
  disabled?: boolean;
}) {
  const { open, anchorRef, close, toggle } = usePickerState(onOpenChange);
  const [customOpen, setCustomOpen] = useState<"text" | "highlight" | null>(
    null,
  );
  const closeAll = () => {
    setCustomOpen(null);
    close();
  };
  useEffect(() => {
    if (disabled && open) closeAll();
  }, [disabled, open]);
  const current = normalizeHex(color);
  const highlightCurrent = normalizeHex(highlight.color) ?? highlightColor;
  return (
    <>
      <Button
        variant="ghost"
        size="icon-sm"
        ref={anchorRef}
        type="button"
        disabled={disabled}
        aria-disabled={disabled ? "true" : undefined}
        title="文字颜色与背景高亮"
        aria-label="文字颜色与背景高亮"
        aria-expanded={disabled ? false : open}
        onMouseDown={(e) => e.preventDefault()}
        onClick={toggle}
        className={`editor-icon-button has-chevron${open ? " is-active" : ""}`}
      >
        <EditorIcon name="text-color" size={16} accent={current ?? undefined} />
        <EditorIcon
          name="chevron-down"
          size={8}
          className="editor-icon-chevron"
        />
      </Button>
      {open && anchorRef.current && (
        <FloatingCards
          anchor={anchorRef.current}
          onClose={closeAll}
          deps={customOpen}
        >
          <TextColorPresetCard
            color={color}
            onColor={onColor}
            highlight={highlight}
            customOpen={customOpen}
            onToggleCustom={(kind) =>
              setCustomOpen((prev) => (prev === kind ? null : kind))
            }
          />
          {customOpen === "text" && (
            <CustomColorPanel
              value={current ?? "#000000"}
              onPick={(hex) => onColor(hex)}
              alphaNote={alphaNote}
            />
          )}
          {customOpen === "highlight" && (
            <CustomColorPanel
              value={highlightCurrent}
              alphaEnabled
              alpha={highlight.opacity}
              onAlphaChange={highlight.onOpacity}
              onPick={(hex, opacity) => highlight.onColor(hex, opacity)}
            />
          )}
        </FloatingCards>
      )}
    </>
  );
}

/** 工具栏触发按钮 + 浮层（单元格底色 + 不透明度）。 */
export function FillColorControl({
  color,
  opacity = 100,
  onColor,
  onOpacity,
  label = "单元格底色",
  onOpenChange,
  disabled = false,
}: {
  color: string;
  opacity?: number;
  onColor: (hex: string | null, opacity: number) => void;
  onOpacity: (opacity: number) => void;
  label?: string;
  onOpenChange?: (open: boolean) => void;
  disabled?: boolean;
}) {
  const { open, anchorRef, close, toggle } = usePickerState(onOpenChange);
  const [customOpen, setCustomOpen] = useState(false);
  useEffect(() => {
    if (disabled && open) {
      setCustomOpen(false);
      close();
    }
  }, [disabled, open]);
  const current = normalizeHex(color);
  return (
    <>
      <Button
        variant="ghost"
        size="icon-sm"
        ref={anchorRef}
        type="button"
        disabled={disabled}
        aria-disabled={disabled ? "true" : undefined}
        title="单元格背景色"
        aria-label="单元格背景色"
        aria-expanded={disabled ? false : open}
        onMouseDown={(e) => e.preventDefault()}
        onClick={toggle}
        className={`editor-icon-button${open ? " is-active" : ""}`}
      >
        <EditorIcon name="fill" size={16} accent={current ?? undefined} />
      </Button>
      {open && anchorRef.current && (
        <FloatingCards
          anchor={anchorRef.current}
          onClose={() => {
            setCustomOpen(false);
            close();
          }}
          deps={customOpen}
        >
          <FillColorPresetCard
            color={color}
            onColor={onColor}
            opacity={opacity}
            onOpacity={onOpacity}
            label={label}
            customOpen={customOpen}
            onToggleCustom={() => setCustomOpen((prev) => !prev)}
          />
          {customOpen && (
            <CustomColorPanel
              value={current ?? "#000000"}
              alphaEnabled
              alpha={opacity}
              onAlphaChange={onOpacity}
              onPick={(hex, alpha) => onColor(hex, alpha)}
            />
          )}
        </FloatingCards>
      )}
    </>
  );
}
