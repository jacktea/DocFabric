import React, { useState } from "react";
import type { KdocEditorVariant } from "@docfabric/kdoc-editor";
import {
  Button,
  ConsoleIcon,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@docfabric/ui";
import {
  EDITOR_VARIANT_OPTIONS,
  getEditorVariantOption,
  loadEditorVariantPreference,
  saveEditorVariantPreference,
  useLayoutPreferencesOptional,
} from "../layout/layoutPreferences.tsx";

export interface EditorVariantToggleProps {
  variant?: KdocEditorVariant;
  onVariantChange?: (variant: KdocEditorVariant) => void;
  disabled?: boolean;
}

/**
 * Shared editor interaction mode switcher (`block` vs `classic`).
 * Persists user preference in localStorage via `LayoutPreferenceProvider`
 * (or standalone fallback) without remounting the editor or mutating draft state.
 */
export const EditorVariantToggle: React.FC<EditorVariantToggleProps> = ({
  variant: controlledVariant,
  onVariantChange,
  disabled = false,
}) => {
  const layoutPrefs = useLayoutPreferencesOptional();
  const [fallbackVariant, setFallbackVariant] = useState<KdocEditorVariant>(
    () => loadEditorVariantPreference(),
  );

  const activeVariant =
    controlledVariant ?? layoutPrefs?.editorVariant ?? fallbackVariant;
  const currentOption = getEditorVariantOption(activeVariant);

  const handleSelect = (nextVariant: KdocEditorVariant) => {
    if (nextVariant === activeVariant) return;
    if (onVariantChange) {
      onVariantChange(nextVariant);
    } else if (layoutPrefs) {
      layoutPrefs.setEditorVariant(nextVariant);
    } else {
      setFallbackVariant(nextVariant);
      saveEditorVariantPreference(nextVariant);
    }
  };

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="xs"
          disabled={disabled}
          aria-label={`编辑模式：${currentOption.label}`}
          title={`编辑模式：${currentOption.label}`}
          data-testid="editor-variant-toggle"
          data-editor-variant={activeVariant}
          className="gap-1 font-medium text-muted-foreground hover:text-foreground"
        >
          <ConsoleIcon name={currentOption.icon} size={14} />
          <span>{currentOption.shortLabel}</span>
          <ConsoleIcon name="expand_more" size={13} />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-64">
        <DropdownMenuLabel className="text-[11px] text-muted-foreground">
          编辑模式
        </DropdownMenuLabel>
        {EDITOR_VARIANT_OPTIONS.map((option) => {
          const active = option.variant === activeVariant;
          return (
            <DropdownMenuItem
              key={option.variant}
              aria-current={active ? "true" : undefined}
              data-testid={`editor-variant-option-${option.variant}`}
              onSelect={() => handleSelect(option.variant)}
              className="flex items-start gap-2 py-1.5"
            >
              <ConsoleIcon
                name="check"
                size={13}
                className={
                  active
                    ? "mt-0.5 text-primary opacity-100"
                    : "mt-0.5 opacity-0"
                }
              />
              <div className="min-w-0 flex-1">
                <div className="text-xs font-medium text-foreground">
                  {option.label}
                </div>
                <div className="text-[11px] text-muted-foreground">
                  {option.description}
                </div>
              </div>
            </DropdownMenuItem>
          );
        })}
      </DropdownMenuContent>
    </DropdownMenu>
  );
};
