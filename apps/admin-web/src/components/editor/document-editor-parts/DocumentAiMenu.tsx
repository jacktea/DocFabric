import type { Dispatch, MutableRefObject, SetStateAction } from "react";
import {
  ConsoleIcon,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@docfabric/ui";
import { Button } from "@docfabric/ui/components/button";
import type { KdocAiAction } from "@docfabric/kdoc-editor";
import { DOCUMENT_AI_ACTIONS } from "../DocumentAiModal.tsx";
import type { EditorModalKind } from "./DocumentPropertiesPanel.tsx";

interface DocumentAiMenuProps {
  placement: "bar" | "properties";
  canDocumentAi: boolean;
  canTranslateVariant: boolean;
  locale: string;
  offline: boolean;
  aiMenuTriggerRef: MutableRefObject<HTMLButtonElement | null>;
  setDocumentAiAction: Dispatch<SetStateAction<KdocAiAction>>;
  setModal: Dispatch<SetStateAction<EditorModalKind | null>>;
  setFaqModalOrigin: Dispatch<SetStateAction<"ai_menu" | "more_menu">>;
}

export function DocumentAiMenu({
  placement,
  canDocumentAi,
  canTranslateVariant,
  locale,
  offline,
  aiMenuTriggerRef,
  setDocumentAiAction,
  setModal,
  setFaqModalOrigin,
}: DocumentAiMenuProps) {
  if (!canDocumentAi) return null;
  const inProperties = placement === "properties";
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          ref={inProperties ? undefined : aiMenuTriggerRef}
          type="button"
          size="xs"
          variant={inProperties ? "outline" : "ghost"}
          className={
            inProperties
              ? "w-full text-primary hover:bg-accent"
              : "border border-border text-primary hover:bg-accent"
          }
          title="对整篇文档执行 AI 重写、改写、润色、扩写或翻译"
          data-testid={
            inProperties ? "properties-ai-translate-btn" : "ai-doc-actions-btn"
          }
        >
          <ConsoleIcon name="snippet" size={13} />
          AI 文档助手
          <ConsoleIcon name="expand_more" size={13} />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-56">
        <DropdownMenuLabel className="text-xs text-muted-foreground">
          整篇文档 AI 操作
        </DropdownMenuLabel>
        {DOCUMENT_AI_ACTIONS.map((item) => (
          <DropdownMenuItem
            key={item.action}
            data-testid={
              inProperties ? undefined : `ai-doc-menu-${item.action}`
            }
            onSelect={() => {
              setDocumentAiAction(item.action);
              setModal("document_ai");
            }}
          >
            <ConsoleIcon name="snippet" size={13} />
            <span>全文{item.label}</span>
          </DropdownMenuItem>
        ))}
        {canTranslateVariant && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuLabel className="text-xs text-muted-foreground">
              多语言对照翻译
            </DropdownMenuLabel>
            <DropdownMenuItem
              data-testid={
                inProperties ? undefined : "ai-translate-variant-btn"
              }
              onSelect={() => setModal("translate_variant")}
            >
              <ConsoleIcon name="translate" size={13} />
              <span>从其他语言 AI 译入 {locale}</span>
            </DropdownMenuItem>
          </>
        )}
        <DropdownMenuSeparator />
        <DropdownMenuLabel className="text-xs text-muted-foreground">
          跨实体知识生成
        </DropdownMenuLabel>
        <DropdownMenuItem
          disabled={offline}
          data-testid={
            inProperties
              ? "properties-ai-generate-faq-btn"
              : "ai-generate-faq-btn"
          }
          onSelect={() => {
            setFaqModalOrigin("ai_menu");
            setModal("generate_faq");
          }}
        >
          <ConsoleIcon name="quiz" size={13} />
          <span>从本文档 AI 生成 FAQ 草稿</span>
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
