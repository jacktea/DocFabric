import { randomId } from "../../utils/randomId.ts";
import React, { useMemo, useRef, useState } from "react";
import {
  Alert,
  AlertDescription,
  Button,
  ConsoleIcon,
  DialogFooter,
  Input,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@docfabric/ui";
import { FormField, HelpTip, ModalDialog } from "../patterns/index.ts";
import { useDialogFocus } from "../patterns/useDialogFocus.ts";
import {
  contentSlugHint,
  isContentSlug,
  maxContentSlugLength,
} from "../../services/contentSlug.ts";
import type { SpaceService } from "../../services/spaceService.ts";
import type { SpaceTreeNodeItem } from "../../types.ts";
import {
  buildSpaceTree,
  getValidMoveParents,
  nodeLabel,
  type TreeBranchNode,
} from "./spaceTreeModel.ts";

const ROOT_VALUE = "__space_root__";

function folderParentOptions(
  nodes: SpaceTreeNodeItem[],
): { nodeId: string; label: string; depth: number }[] {
  const out: { nodeId: string; label: string; depth: number }[] = [];
  const branches = buildSpaceTree(nodes);
  const walk = (list: TreeBranchNode[]) => {
    for (const b of list) {
      if (b.node.kind === "folder" && b.depth < 10) {
        out.push({
          nodeId: b.node.nodeId,
          label: nodeLabel(b.node),
          depth: b.depth,
        });
        walk(b.children);
      }
    }
  };
  walk(branches);
  return out;
}

export const CreateFolderModal: React.FC<{
  spaceId: string;
  nodes: SpaceTreeNodeItem[];
  defaultParentNodeId?: string | null;
  spaceService: SpaceService;
  onClose: () => void;
  onSuccess: (created: SpaceTreeNodeItem) => void;
}> = ({
  spaceId,
  nodes,
  defaultParentNodeId = null,
  spaceService,
  onClose,
  onSuccess,
}) => {
  const [name, setName] = useState("");
  const [slug, setSlug] = useState("");
  const [parentNodeId, setParentNodeId] = useState<string>(
    defaultParentNodeId ?? ROOT_VALUE,
  );
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");
  const nameInput = useRef<HTMLInputElement>(null);
  const lastRequest = useRef<{ body: string; key: string } | null>(null);
  useDialogFocus(nameInput);

  const parentChoices = useMemo(() => folderParentOptions(nodes), [nodes]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmedName = name.trim();
    const trimmedSlug = slug.trim();
    if (!trimmedName) {
      setError("文件夹名称不能为空");
      return;
    }
    if (trimmedSlug && !isContentSlug(trimmedSlug)) {
      setError(contentSlugHint);
      return;
    }

    const payload = {
      name: trimmedName,
      slug: trimmedSlug || undefined,
      parentNodeId: parentNodeId === ROOT_VALUE ? null : parentNodeId,
    };
    const bodyKey = JSON.stringify(payload);
    if (!lastRequest.current || lastRequest.current.body !== bodyKey) {
      lastRequest.current = { body: bodyKey, key: randomId() };
    }

    setSubmitting(true);
    setError("");
    try {
      const created = await spaceService.createSpaceFolder(
        spaceId,
        payload,
        lastRequest.current.key,
      );
      lastRequest.current = null;
      onSuccess(created);
    } catch (err) {
      setError(err instanceof Error ? err.message : "创建文件夹失败");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <ModalDialog
      label="新建文件夹"
      title="新建文件夹"
      titleAction={
        <HelpTip
          label="查看文件夹规则"
          side="bottom"
          content="文件夹仅用于结构归类与层级组织，不形成独立权限边界。文件夹只能置于空间根目录或其他文件夹之下。"
        />
      }
      layout="panel"
      size="md"
      flushBody
      onClose={onClose}
    >
      <form
        onSubmit={(e) => void handleSubmit(e)}
        className="flex min-h-0 flex-1 flex-col overflow-hidden"
      >
        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-6 py-5">
          {error && (
            <Alert variant="destructive" role="alert">
              <ConsoleIcon name="error" size={16} />
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          )}
          <FormField id="create-folder-name" label="文件夹名称" required>
            <Input
              ref={nameInput}
              id="create-folder-name"
              placeholder="例如：快速上手 / 安全合规"
              value={name}
              onChange={(e) => setName(e.target.value)}
              disabled={submitting}
            />
          </FormField>
          <FormField
            id="create-folder-parent"
            label="所属父文件夹"
            description="文件夹不能放入文档节点之下"
          >
            <Select
              value={parentNodeId}
              onValueChange={setParentNodeId}
              disabled={submitting}
            >
              <SelectTrigger id="create-folder-parent">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={ROOT_VALUE}>空间根目录</SelectItem>
                {parentChoices.map((option) => (
                  <SelectItem key={option.nodeId} value={option.nodeId}>
                    {"\u00A0".repeat((option.depth - 1) * 3)}
                    {option.depth > 1 ? "└ " : ""}
                    {option.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </FormField>
          <FormField
            id="create-folder-slug"
            label="可读 Slug（可选）"
            description={contentSlugHint}
          >
            <Input
              id="create-folder-slug"
              placeholder="留空则按名称自动分配"
              maxLength={maxContentSlugLength}
              value={slug}
              onChange={(e) => setSlug(e.target.value)}
              disabled={submitting}
            />
          </FormField>
        </div>
        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            onClick={onClose}
            disabled={submitting}
          >
            取消
          </Button>
          <Button type="submit" disabled={submitting}>
            {submitting ? "创建中…" : "创建文件夹"}
          </Button>
        </DialogFooter>
      </form>
    </ModalDialog>
  );
};

export const RenameFolderModal: React.FC<{
  spaceId: string;
  folder: SpaceTreeNodeItem;
  spaceService: SpaceService;
  onClose: () => void;
  onSuccess: (updated: SpaceTreeNodeItem) => void;
  onRefreshTree?: () => Promise<void>;
}> = ({ spaceId, folder, spaceService, onClose, onSuccess, onRefreshTree }) => {
  const [name, setName] = useState(folder.name ?? "");
  const [slug, setSlug] = useState(folder.slug ?? "");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");
  const [conflict, setConflict] = useState(false);
  const nameInput = useRef<HTMLInputElement>(null);
  useDialogFocus(nameInput);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmedName = name.trim();
    const trimmedSlug = slug.trim();
    if (!trimmedName) {
      setError("文件夹名称不能为空");
      return;
    }
    if (trimmedSlug && !isContentSlug(trimmedSlug)) {
      setError(contentSlugHint);
      return;
    }
    setSubmitting(true);
    setError("");
    setConflict(false);
    try {
      const updated = await spaceService.updateSpaceNode(
        spaceId,
        folder.nodeId,
        {
          name: trimmedName,
          ...(trimmedSlug && trimmedSlug !== (folder.slug ?? "")
            ? { slug: trimmedSlug }
            : {}),
        },
        folder.etag,
      );
      onSuccess(updated);
    } catch (err) {
      const status = (err as { status?: number }).status;
      if (status === 412) setConflict(true);
      setError(err instanceof Error ? err.message : "重命名失败");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <ModalDialog
      label="编辑文件夹"
      title="编辑文件夹"
      titleAction={
        <HelpTip
          label="查看编辑说明"
          side="bottom"
          content="修改文件夹名称与可读 Slug（携带强 ETag 并发校验）。"
        />
      }
      layout="panel"
      size="md"
      flushBody
      onClose={onClose}
    >
      <form
        onSubmit={(e) => void handleSubmit(e)}
        className="flex min-h-0 flex-1 flex-col overflow-hidden"
      >
        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-6 py-5">
          {error && (
            <Alert variant="destructive" role="alert">
              <ConsoleIcon name="error" size={16} />
              <AlertDescription className="space-y-2">
                <p>{error}</p>
                {conflict && onRefreshTree && (
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    onClick={() => void onRefreshTree().then(onClose)}
                  >
                    <ConsoleIcon name="refresh" size={14} />
                    刷新最新目录树
                  </Button>
                )}
              </AlertDescription>
            </Alert>
          )}
          <FormField id="rename-folder-name" label="文件夹名称" required>
            <Input
              ref={nameInput}
              id="rename-folder-name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              disabled={submitting}
            />
          </FormField>
          <FormField
            id="rename-folder-slug"
            label="可读 Slug"
            description={contentSlugHint}
          >
            <Input
              id="rename-folder-slug"
              maxLength={maxContentSlugLength}
              value={slug}
              onChange={(e) => setSlug(e.target.value)}
              disabled={submitting}
            />
          </FormField>
        </div>
        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            onClick={onClose}
            disabled={submitting}
          >
            取消
          </Button>
          <Button type="submit" disabled={submitting}>
            {submitting ? "保存中…" : "保存修改"}
          </Button>
        </DialogFooter>
      </form>
    </ModalDialog>
  );
};

export const MoveNodeModal: React.FC<{
  spaceId: string;
  node: SpaceTreeNodeItem;
  nodes: SpaceTreeNodeItem[];
  spaceService: SpaceService;
  onClose: () => void;
  onSuccess: () => void;
  onRefreshTree?: () => Promise<void>;
}> = ({
  spaceId,
  node,
  nodes,
  spaceService,
  onClose,
  onSuccess,
  onRefreshTree,
}) => {
  const options = useMemo(
    () => getValidMoveParents(nodes, node.nodeId),
    [nodes, node.nodeId],
  );
  const [targetParent, setTargetParent] = useState<string>(
    node.parentNodeId ?? ROOT_VALUE,
  );
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");
  const [conflict, setConflict] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const nextParentId = targetParent === ROOT_VALUE ? null : targetParent;
    if (nextParentId === (node.parentNodeId ?? null)) {
      onClose();
      return;
    }
    const targetSiblings = nodes.filter(
      (n) =>
        (n.parentNodeId ?? null) === nextParentId && n.nodeId !== node.nodeId,
    );
    setSubmitting(true);
    setError("");
    setConflict(false);
    try {
      await spaceService.updateSpaceNode(
        spaceId,
        node.nodeId,
        {
          parentNodeId: nextParentId,
          position: targetSiblings.length + 1,
        },
        node.etag,
      );
      onSuccess();
    } catch (err) {
      const status = (err as { status?: number }).status;
      if (status === 412) setConflict(true);
      setError(err instanceof Error ? err.message : "移动位置失败");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <ModalDialog
      label="移动位置"
      title={`移动「${nodeLabel(node)}」`}
      titleAction={
        <HelpTip
          label="查看移动规则"
          side="bottom"
          content={
            node.kind === "folder"
              ? "选择新的父级目录。文件夹仅允许位于空间根目录或其他文件夹下，已自动过滤文档节点。"
              : "选择新的父级位置（支持空间根目录、文件夹或父文档之下）。"
          }
        />
      }
      layout="panel"
      size="md"
      flushBody
      onClose={onClose}
    >
      <form
        onSubmit={(e) => void handleSubmit(e)}
        className="flex min-h-0 flex-1 flex-col overflow-hidden"
      >
        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-6 py-5">
          {error && (
            <Alert variant="destructive" role="alert">
              <ConsoleIcon name="error" size={16} />
              <AlertDescription className="space-y-2">
                <p>{error}</p>
                {conflict && onRefreshTree && (
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    onClick={() => void onRefreshTree()}
                  >
                    <ConsoleIcon name="refresh" size={14} />
                    刷新最新目录树（保留此窗口重试）
                  </Button>
                )}
              </AlertDescription>
            </Alert>
          )}
          <FormField id="move-node-parent" label="目标父级">
            <Select
              value={targetParent}
              onValueChange={setTargetParent}
              disabled={submitting}
            >
              <SelectTrigger id="move-node-parent">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {options.map((option) => (
                  <SelectItem
                    key={option.nodeId ?? ROOT_VALUE}
                    value={option.nodeId ?? ROOT_VALUE}
                  >
                    {option.depth > 0
                      ? `${"\u00A0".repeat((option.depth - 1) * 3)}${option.kind === "folder" ? "📁 " : "📄 "}${option.label}`
                      : `🏠 ${option.label}`}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </FormField>
        </div>
        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            onClick={onClose}
            disabled={submitting}
          >
            取消
          </Button>
          <Button type="submit" disabled={submitting}>
            {submitting ? "移动中…" : "确认移动"}
          </Button>
        </DialogFooter>
      </form>
    </ModalDialog>
  );
};

export const DeleteFolderModal: React.FC<{
  spaceId: string;
  folder: SpaceTreeNodeItem;
  hasVisibleChildren: boolean;
  spaceService: SpaceService;
  onClose: () => void;
  onSuccess: () => void;
  onRefreshTree?: () => Promise<void>;
}> = ({
  spaceId,
  folder,
  hasVisibleChildren,
  spaceService,
  onClose,
  onSuccess,
  onRefreshTree,
}) => {
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");
  const [conflict, setConflict] = useState(false);

  const handleDelete = async () => {
    setSubmitting(true);
    setError("");
    setConflict(false);
    try {
      await spaceService.deleteSpaceFolder(spaceId, folder.nodeId, folder.etag);
      onSuccess();
    } catch (err) {
      const status = (err as { status?: number }).status;
      if (status === 412) setConflict(true);
      setError(err instanceof Error ? err.message : "删除文件夹失败");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <ModalDialog
      label="删除空文件夹"
      title={`删除文件夹「${folder.name ?? folder.nodeId}」`}
      titleAction={
        <HelpTip
          label="查看删除限制"
          side="bottom"
          content="仅允许删除空且未被任何发布站点内容来源或导航引用的文件夹；系统绝不会静默级联删除子文档。"
        />
      }
      layout="panel"
      size="md"
      onClose={onClose}
      footer={
        <>
          <Button
            type="button"
            variant="outline"
            onClick={onClose}
            disabled={submitting}
          >
            取消
          </Button>
          <Button
            type="button"
            variant="destructive"
            onClick={() => void handleDelete()}
            disabled={submitting}
          >
            {submitting ? "删除中…" : "确认删除"}
          </Button>
        </>
      }
    >
      {hasVisibleChildren && (
        <Alert variant="warning">
          <ConsoleIcon name="warning" size={16} />
          <AlertDescription>
            该文件夹下当前仍有可见子项，需先移出全部子文档或子文件夹后才可删除。
          </AlertDescription>
        </Alert>
      )}
      {error && (
        <Alert variant="destructive" role="alert">
          <ConsoleIcon name="error" size={16} />
          <AlertDescription className="space-y-2">
            <p>{error}</p>
            {conflict && onRefreshTree && (
              <Button
                type="button"
                size="xs"
                variant="outline"
                onClick={() => void onRefreshTree()}
              >
                <ConsoleIcon name="refresh" size={14} />
                刷新最新目录树
              </Button>
            )}
          </AlertDescription>
        </Alert>
      )}
    </ModalDialog>
  );
};
