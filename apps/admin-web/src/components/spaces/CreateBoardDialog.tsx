import React, { useEffect, useState } from "react";
import {
  Alert,
  AlertDescription,
  Button,
  ConsoleIcon,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Input,
  Label,
  Textarea,
} from "@docfabric/ui";
import {
  defaultBoardDocumentService,
  type BoardDocumentService,
} from "../../services/boardDocumentService.ts";
import type { SpaceItem, SpaceTreeNodeItem } from "../../types.ts";
import { nodeLabel } from "./spaceTreeModel.ts";

export interface CreateBoardDialogProps {
  space: SpaceItem;
  parentNodeId: string | null;
  parentNode?: SpaceTreeNodeItem | null;
  service?: BoardDocumentService;
  onClose: () => void;
  onCreated: (documentId: string) => void;
}

export const CreateBoardDialog: React.FC<CreateBoardDialogProps> = ({
  space,
  parentNodeId,
  parentNode,
  service = defaultBoardDocumentService,
  onClose,
  onCreated,
}) => {
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    setError("");
  }, [title, description]);

  const parentLabel = parentNodeId
    ? parentNode
      ? nodeLabel(parentNode)
      : parentNodeId
    : `${space.name}（根目录）`;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = title.trim();
    if (!trimmed) {
      setError("请输入画板标题");
      return;
    }
    if (trimmed.length > 200) {
      setError("画板标题不能超过 200 个字符");
      return;
    }
    setSubmitting(true);
    setError("");
    try {
      const created = await service.createSpaceBoard(space.id, {
        title: trimmed,
        description: description.trim(),
        parentNodeId,
      });
      onCreated(created.value.documentId);
    } catch (err) {
      setError(err instanceof Error ? err.message : "新建画板失败，请稍后重试");
      setSubmitting(false);
    }
  };

  return (
    <Dialog open onOpenChange={(open) => !open && !submitting && onClose()}>
      <DialogContent className="sm:max-w-md" data-testid="create-board-dialog">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <ConsoleIcon name="drawing" size={18} className="text-primary" />
            新建独立画板
          </DialogTitle>
          <DialogDescription>
            创建语言无关的独立架构图、流程图或模型画板。日常绘图自动保存草稿，不产生多余版本号，也不打扰审校流程。
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="create-board-parent">存放位置</Label>
            <div
              id="create-board-parent"
              className="flex items-center gap-2 rounded-md border border-border bg-muted/40 px-3 py-2 text-xs text-muted-foreground"
            >
              <ConsoleIcon
                name={parentNodeId ? "folder" : "home"}
                size={14}
                className="shrink-0"
              />
              <span className="truncate">{parentLabel}</span>
            </div>
            <p className="text-[11px] text-muted-foreground">
              画板为叶子节点，不能再在其下创建子文档或文件夹。
            </p>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="create-board-title">画板标题</Label>
            <Input
              id="create-board-title"
              data-testid="create-board-title-input"
              value={title}
              maxLength={200}
              placeholder="例如：核心网关架构图"
              autoFocus
              disabled={submitting}
              onChange={(e) => setTitle(e.target.value)}
            />
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="create-board-desc">简介说明（可选）</Label>
            <Textarea
              id="create-board-desc"
              data-testid="create-board-desc-input"
              value={description}
              maxLength={2000}
              rows={3}
              placeholder="简要说明此画板的用途与适用范围"
              disabled={submitting}
              onChange={(e) => setDescription(e.target.value)}
            />
          </div>

          {error && (
            <Alert variant="destructive" role="alert">
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          )}

          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={submitting}
              onClick={onClose}
            >
              取消
            </Button>
            <Button
              type="submit"
              data-testid="create-board-submit-btn"
              disabled={submitting || !title.trim()}
            >
              {submitting ? "正在创建…" : "创建并打开"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
};
