import {
  Dialog,
  DialogContent,
  DialogTitle,
  DialogDescription,
  Checkbox,
  ConsoleIcon as Icon,
  Button,
  Label,
} from "@docfabric/ui";
import React, { useState } from "react";
import type { CollectionItem, DocumentItem } from "../../types.ts";
import { useDialogFocus } from "../patterns/useDialogFocus.ts";
import { SelectControl } from "../patterns/SelectControl.tsx";

interface AddDocumentMembershipModalProps {
  isOpen: boolean;
  onClose: () => void;
  targetCollection: CollectionItem;
  spaceDocuments: DocumentItem[];
  onAddMembership: (documentId: string, asPrimary: boolean) => Promise<void>;
}

export const AddDocumentMembershipModal: React.FC<
  AddDocumentMembershipModalProps
> = ({
  isOpen,
  onClose,
  targetCollection,
  spaceDocuments,
  onAddMembership,
}) => {
  const [selectedDocId, setSelectedDocId] = useState<string>("");
  const [asPrimary, setAsPrimary] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const dialogFocus = useDialogFocus();

  if (!isOpen) return null;

  // 筛选出尚未属于当前集合的文档
  const eligibleDocs = spaceDocuments.filter(
    (doc) => !doc.collections.some((c) => c.id === targetCollection.id),
  );

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    if (!selectedDocId) {
      setError("请选择要添加的文档");
      return;
    }

    try {
      setSubmitting(true);
      setError(null);
      await onAddMembership(selectedDocId, asPrimary);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "添加集合归属失败");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !submitting) onClose();
      }}
    >
      <DialogContent
        {...dialogFocus}
        showCloseButton={false}
        className="flex max-h-[90dvh] flex-col gap-0 overflow-hidden p-0"
      >
        {/* Header */}
        <div className="px-6 py-4 border-b border-border flex items-center justify-between bg-muted">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-lg bg-accent text-primary flex items-center justify-center border border-primary/30">
              <Icon name="add_link" size={18} />
            </div>
            <div>
              <DialogTitle>添加已有文档到集合</DialogTitle>
              <DialogDescription>
                目标集合：
                <span className="font-semibold text-foreground">
                  {targetCollection.name}
                </span>
              </DialogDescription>
            </div>
          </div>
          <Button
            variant="ghost"
            size="sm"
            type="button"
            onClick={onClose}
            disabled={submitting}
            className="text-muted-foreground hover:text-muted-foreground"
          >
            <Icon name="close" size={18} />
          </Button>
        </div>

        {/* Body */}
        <form
          onSubmit={handleSubmit}
          className="p-6 space-y-4 flex-1 overflow-y-auto"
        >
          {error && (
            <div
              role="alert"
              className="p-3 bg-destructive-surface border border-destructive-border rounded-lg text-xs text-destructive-surface-foreground flex items-start gap-2"
            >
              <Icon name="error" size={16} className="shrink-0 mt-0.5" />
              <span>{error}</span>
            </div>
          )}

          <div>
            <Label
              htmlFor="membership-document"
              className="block text-xs font-medium text-foreground mb-1.5"
            >
              选择本空间内的已有文档{" "}
              <span className="text-destructive-surface-foreground">*</span>
            </Label>
            {eligibleDocs.length === 0 ? (
              <div className="p-4 bg-muted rounded-lg border border-border text-xs text-muted-foreground text-center">
                当前空间内的所有文档均已属于该集合
              </div>
            ) : (
              <SelectControl
                id="membership-document"
                value={selectedDocId}
                onChange={setSelectedDocId}
                disabled={submitting}
                options={eligibleDocs.map((doc) => ({
                  value: doc.id,
                  label: `${doc.title}（${doc.editorialState === "approved" ? "已批准" : "草稿"} · ${
                    doc.collections.length === 0
                      ? "根级直接文档"
                      : `已属 ${doc.collections.length} 集合`
                  }）`,
                }))}
                placeholder="请选择文档"
                required
              />
            )}
          </div>

          <div className="flex items-start gap-2.5 p-3 rounded-lg bg-muted border border-border">
            <Checkbox
              id="set-primary"
              checked={asPrimary}
              onCheckedChange={(checked) => setAsPrimary(checked === true)}
              disabled={submitting}
              className="mt-0.5"
            />
            <Label
              htmlFor="set-primary"
              className="text-xs text-foreground cursor-pointer"
            >
              <span className="font-semibold block text-foreground">
                设为该文档的主集合 (Primary Collection)
              </span>
              <span className="text-muted-foreground text-[11px] leading-relaxed block mt-0.5">
                主集合用于管理端组织文档。每篇文档最多有 1
                个主集合；若取消勾选，则作为次级引用归属。
              </span>
            </Label>
          </div>

          <div className="p-3 bg-accent border border-primary/30 rounded-lg text-[11px] text-primary leading-relaxed space-y-1">
            <span className="font-semibold flex items-center gap-1">
              <Icon name="info" size={14} className="text-primary" />
              架构与业务不变量提示：
            </span>
            <p>
              同一文档在多个集合中出现仅增加 membership 引用，
              <strong>绝不复制文档内容或分叉版本</strong>
              。后续对该文档的任何编辑或提审都作用于同一个文档实体。
            </p>
          </div>

          {/* Footer */}
          <div className="pt-3 border-t border-border flex items-center justify-end gap-2">
            <Button
              variant="outline"
              size="sm"
              type="button"
              onClick={onClose}
              disabled={submitting}
              className="text-foreground hover:bg-muted"
            >
              取消
            </Button>
            <Button
              size="sm"
              type="submit"
              disabled={submitting || eligibleDocs.length === 0}
              className="hover:bg-primary flex items-center gap-1.5"
            >
              {submitting ? (
                <>
                  <Icon name="refresh" size={14} className="animate-spin" />
                  保存中...
                </>
              ) : (
                <>
                  <Icon name="link" size={14} />
                  确认添加归属
                </>
              )}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
};
