import { randomId } from "../../utils/randomId.ts";
import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  Alert,
  AlertDescription,
  Button,
  Checkbox,
  ConsoleIcon,
  DialogFooter,
  Input,
  RadioGroup,
  RadioGroupItem,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@docfabric/ui";
import { FormField, HelpTip, ModalDialog } from "../patterns/index.ts";
import { useDialogFocus } from "../patterns/useDialogFocus.ts";
import type {
  DuplicateDocumentInput,
  EditorService,
  ReferenceDocument,
} from "../../services/editorService.ts";
import type { SpaceService } from "../../services/spaceService.ts";
import type { SpaceItem, SpaceTreeNodeItem } from "../../types.ts";
import {
  buildSpaceTree,
  nodeLabel,
  type TreeBranchNode,
} from "../spaces/spaceTreeModel.ts";
import { notifyNavCountsChanged } from "../../utils/navCounts.ts";

const ROOT_PARENT_VALUE = "__space_root__";

function flattenParentChoices(nodes: SpaceTreeNodeItem[]): {
  nodeId: string;
  label: string;
  kind: "folder" | "document";
  depth: number;
}[] {
  const out: {
    nodeId: string;
    label: string;
    kind: "folder" | "document";
    depth: number;
  }[] = [];
  const branches = buildSpaceTree(nodes);
  const walk = (list: TreeBranchNode[]) => {
    for (const branch of list) {
      if (branch.depth < 10) {
        out.push({
          nodeId: branch.node.nodeId,
          label: nodeLabel(branch.node),
          kind: branch.node.kind,
          depth: branch.depth,
        });
        walk(branch.children);
      }
    }
  };
  walk(branches);
  return out;
}

interface DuplicateDocumentModalProps {
  projectId: string;
  documentId: string;
  sourceTitle: string;
  sourceSpaceId: string;
  sourceParentNodeId: string | null;
  currentLocale: string;
  variantLocales: string[];
  editorService: EditorService;
  spaceService: SpaceService;
  writableSpaces?: SpaceItem[];
  onClose: () => void;
  onDuplicated: (created: ReferenceDocument) => void;
}

export const DuplicateDocumentModal: React.FC<DuplicateDocumentModalProps> = ({
  projectId,
  documentId,
  sourceTitle,
  sourceSpaceId,
  sourceParentNodeId,
  currentLocale,
  variantLocales,
  editorService,
  spaceService,
  writableSpaces: initialSpaces,
  onClose,
  onDuplicated,
}) => {
  const [title, setTitle] = useState(`${sourceTitle}（副本）`);
  const [spaces, setSpaces] = useState<SpaceItem[]>(initialSpaces ?? []);
  const [targetSpaceId, setTargetSpaceId] = useState<string>(sourceSpaceId);
  const [parentNodeId, setParentNodeId] = useState<string>(
    sourceParentNodeId ?? ROOT_PARENT_VALUE,
  );
  const [treeNodes, setTreeNodes] = useState<SpaceTreeNodeItem[]>([]);
  const [loadingTree, setLoadingTree] = useState(false);
  const [localeMode, setLocaleMode] = useState<"all" | "single">("all");
  const [copyOwner, setCopyOwner] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");
  const titleInput = useRef<HTMLInputElement>(null);
  const lastRequest = useRef<{ body: string; key: string } | null>(null);
  useDialogFocus(titleInput);

  useEffect(() => {
    if (initialSpaces && initialSpaces.length > 0) {
      setSpaces(initialSpaces);
      return;
    }
    let alive = true;
    void spaceService
      .listSpaces(projectId, { status: "active" })
      .then((res) => {
        if (!alive) return;
        const writable = res.spaces.filter(
          (s) =>
            s.lifecycle === "active" &&
            (spaceService.demo || (s.role && s.role !== "viewer")),
        );
        setSpaces(writable);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [initialSpaces, projectId, spaceService]);

  useEffect(() => {
    if (!targetSpaceId) return;
    const controller = new AbortController();
    setLoadingTree(true);
    void spaceService
      .getSpaceTree(targetSpaceId, currentLocale, controller.signal)
      .then((tree) => {
        if (!controller.signal.aborted) {
          setTreeNodes(tree.nodes);
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) setTreeNodes([]);
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoadingTree(false);
      });
    return () => controller.abort();
  }, [targetSpaceId, currentLocale, spaceService]);

  const parentChoices = useMemo(
    () => flattenParentChoices(treeNodes),
    [treeNodes],
  );

  const handleSpaceChange = (nextSpaceId: string) => {
    setTargetSpaceId(nextSpaceId);
    setParentNodeId(
      nextSpaceId === sourceSpaceId
        ? (sourceParentNodeId ?? ROOT_PARENT_VALUE)
        : ROOT_PARENT_VALUE,
    );
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmedTitle = title.trim();
    if (!trimmedTitle) {
      setError("新文档标题不能为空");
      return;
    }

    const payload: DuplicateDocumentInput = {
      targetSpaceId: targetSpaceId || sourceSpaceId,
      parentNodeId: parentNodeId === ROOT_PARENT_VALUE ? null : parentNodeId,
      title: trimmedTitle,
      localeMode,
      ...(localeMode === "single" ? { sourceLocale: currentLocale } : {}),
      copyGovernanceOwner: copyOwner,
    };
    const bodyKey = JSON.stringify(payload);
    if (!lastRequest.current || lastRequest.current.body !== bodyKey) {
      lastRequest.current = { body: bodyKey, key: randomId() };
    }

    setSubmitting(true);
    setError("");
    try {
      const res = await editorService.duplicateDocument(
        documentId,
        payload,
        lastRequest.current.key,
      );
      lastRequest.current = null;
      notifyNavCountsChanged("documents");
      onDuplicated(res.value);
    } catch (err) {
      setError(err instanceof Error ? err.message : "复制文档失败");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <ModalDialog
      label="复制文档"
      title="复制文档"
      titleAction={
        <HelpTip
          label="查看复制说明"
          side="bottom"
          content="创建一份独立演进的文档副本（自动重映射所有 KDoc 块 ID 与文内锚点链接）。"
        />
      }
      layout="panel"
      size="lg"
      flushBody
      onClose={onClose}
    >
      <form
        onSubmit={(e) => void handleSubmit(e)}
        className="flex min-h-0 flex-1 flex-col overflow-hidden"
      >
        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-6 py-5">
          <Alert>
            <ConsoleIcon name="info" size={16} />
            <AlertDescription>
              仅复制当前草稿内容，不复制审批记录、历史修订或文档级独立权限；新文档将以草稿状态创建。
            </AlertDescription>
          </Alert>

          {error && (
            <Alert variant="destructive" role="alert">
              <ConsoleIcon name="error" size={16} />
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          )}

          <FormField id="duplicate-doc-title" label="新文档标题" required>
            <Input
              ref={titleInput}
              id="duplicate-doc-title"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              disabled={submitting}
            />
          </FormField>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <FormField id="duplicate-target-space" label="目标知识空间">
              <Select
                value={targetSpaceId}
                onValueChange={handleSpaceChange}
                disabled={submitting || spaces.length === 0}
              >
                <SelectTrigger id="duplicate-target-space">
                  <SelectValue placeholder="选择目标知识空间" />
                </SelectTrigger>
                <SelectContent>
                  {spaces.map((s) => (
                    <SelectItem key={s.id} value={s.id}>
                      {s.name}
                      {s.id === sourceSpaceId ? "（当前空间）" : ""}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </FormField>

            <FormField
              id="duplicate-target-parent"
              label="目标父节点位置"
              description={loadingTree ? "正在加载目录结构…" : undefined}
            >
              <Select
                value={parentNodeId}
                onValueChange={setParentNodeId}
                disabled={submitting || loadingTree}
              >
                <SelectTrigger id="duplicate-target-parent">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={ROOT_PARENT_VALUE}>
                    🏠 空间根目录
                  </SelectItem>
                  {parentChoices.map((option) => (
                    <SelectItem key={option.nodeId} value={option.nodeId}>
                      {"\u00A0".repeat((option.depth - 1) * 3)}
                      {option.kind === "folder" ? "📁 " : "📄 "}
                      {option.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </FormField>
          </div>

          <FormField id="duplicate-locale-scope" label="语言变体复制范围">
            <RadioGroup
              id="duplicate-locale-scope"
              value={localeMode}
              onValueChange={(value) =>
                setLocaleMode(value as "all" | "single")
              }
              className="grid grid-cols-1 gap-2 sm:grid-cols-2 pt-1"
            >
              <label className="flex cursor-pointer items-start gap-2.5 rounded-lg border border-border bg-card p-3">
                <RadioGroupItem
                  value="all"
                  id="dup-locale-all"
                  disabled={submitting}
                />
                <div className="space-y-0.5 text-xs">
                  <div className="font-medium text-foreground">
                    复制全部语言变体（默认）
                  </div>
                  <div className="text-muted-foreground">
                    包含 {variantLocales.join("、") || currentLocale}
                  </div>
                </div>
              </label>
              <label className="flex cursor-pointer items-start gap-2.5 rounded-lg border border-border bg-card p-3">
                <RadioGroupItem
                  value="single"
                  id="dup-locale-single"
                  disabled={submitting}
                />
                <div className="space-y-0.5 text-xs">
                  <div className="font-medium text-foreground">
                    仅复制当前语言（{currentLocale}）
                  </div>
                  <div className="text-muted-foreground">
                    只生成单语言草稿副本
                  </div>
                </div>
              </label>
            </RadioGroup>
          </FormField>

          <label className="flex items-center gap-2 text-xs text-foreground">
            <Checkbox
              checked={copyOwner}
              onCheckedChange={(checked) => setCopyOwner(checked === true)}
              disabled={submitting}
            />
            <span>
              复制原文档的治理负责人标记（不复制复审/过期日期及独立权限）
            </span>
          </label>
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
            {submitting ? "复制中…" : "确认复制"}
          </Button>
        </DialogFooter>
      </form>
    </ModalDialog>
  );
};
