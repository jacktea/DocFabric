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
import { localePattern } from "./SpaceMetadataFields.tsx";
import { LOCALE_PRESETS } from "../common/localeCatalog.ts";
import { localeDisplayName } from "../common/localeControls.tsx";
import type { SpaceService } from "../../services/spaceService.ts";
import type { SpaceTreeNodeItem } from "../../types.ts";
import {
  buildSpaceTree,
  getValidMoveParents,
  nodeLabel,
  type TreeBranchNode,
} from "./spaceTreeModel.ts";

const ROOT_VALUE = "__space_root__";
const MAX_FOLDER_LABELS = 50;
const MAX_FOLDER_LABEL_LEN = 200;
const localeRegex = new RegExp(`^${localePattern}$`);

interface FolderLabelEntry {
  locale: string;
  value: string;
}

function toLabelEntries(
  labels: Record<string, string> | undefined,
): FolderLabelEntry[] {
  if (!labels) return [];
  return Object.entries(labels)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([locale, value]) => ({ locale, value }));
}

function validateFolderLabelEntries(entries: FolderLabelEntry[]): {
  labels: Record<string, string>;
  error?: string;
} {
  if (entries.length > MAX_FOLDER_LABELS) {
    return {
      labels: {},
      error: `最多支持 ${MAX_FOLDER_LABELS} 种语言名称`,
    };
  }
  const out: Record<string, string> = {};
  const seenLower = new Map<string, string>();
  for (const entry of entries) {
    const loc = entry.locale.trim();
    const val = entry.value.trim();
    if (!loc && !val) continue;
    if (!loc || !localeRegex.test(loc)) {
      return {
        labels: {},
        error: `语言代码格式无效：${loc || "（空）"}（例如 en-US、ja）`,
      };
    }
    const lower = loc.toLowerCase();
    if (seenLower.has(lower)) {
      return {
        labels: {},
        error: `存在重复语言：${seenLower.get(lower)}`,
      };
    }
    seenLower.set(lower, loc);
    if (!val) {
      return {
        labels: {},
        error: `语言 ${loc} 的目录名称不能为空（若不需要请点击移除）`,
      };
    }
    if ([...val].length > MAX_FOLDER_LABEL_LEN) {
      return {
        labels: {},
        error: `语言 ${loc} 的目录名称不能超过 ${MAX_FOLDER_LABEL_LEN} 个字符`,
      };
    }
    out[loc] = val;
  }
  return { labels: out };
}

const FolderLabelsEditor: React.FC<{
  entries: FolderLabelEntry[];
  onChange: (next: FolderLabelEntry[]) => void;
  defaultLocale?: string;
  availableLocales?: string[];
  disabled?: boolean;
}> = ({
  entries,
  onChange,
  defaultLocale,
  availableLocales = [],
  disabled = false,
}) => {
  const usedLower = new Set(entries.map((e) => e.locale.trim().toLowerCase()));
  const presetCandidates = LOCALE_PRESETS.filter((preset) => {
    const lower = preset.value.toLowerCase();
    if (defaultLocale && lower === defaultLocale.toLowerCase()) return false;
    return !usedLower.has(lower);
  });
  const [selectedNewLocale, setSelectedNewLocale] = useState("");
  const effectiveNewLocale = presetCandidates.some(
    (p) => p.value === selectedNewLocale,
  )
    ? selectedNewLocale
    : (presetCandidates[0]?.value ?? "");

  const quickSuggestions = availableLocales.filter((loc) => {
    const lower = loc.toLowerCase();
    if (defaultLocale && lower === defaultLocale.toLowerCase()) return false;
    return !usedLower.has(lower);
  });

  const addLocaleRow = (rawLocale: string) => {
    const loc = rawLocale.trim();
    if (!loc) return;
    if (usedLower.has(loc.toLowerCase())) return;
    onChange([...entries, { locale: loc, value: "" }]);
    if (loc === selectedNewLocale) setSelectedNewLocale("");
  };

  return (
    <div className="space-y-2.5 rounded-lg border border-border bg-muted/25 p-3">
      <div className="flex items-center justify-between gap-2">
        <div>
          <p className="text-xs font-medium text-foreground">
            多语言名称（可选）
          </p>
          <p className="text-[11px] text-muted-foreground">
            切换知识库语言或构建多语言站点导航子树时将优先显示对应语言的目录名称
            {defaultLocale
              ? `（默认语言为 ${localeDisplayName(defaultLocale)}）`
              : ""}
            。
          </p>
        </div>
      </div>

      {quickSuggestions.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-[11px] text-muted-foreground">快捷添加：</span>
          {quickSuggestions.map((loc) => (
            <Button
              key={loc}
              type="button"
              size="xs"
              variant="outline"
              disabled={disabled || entries.length >= MAX_FOLDER_LABELS}
              onClick={() => addLocaleRow(loc)}
              data-testid={`folder-label-quick-add-${loc}`}
            >
              + {localeDisplayName(loc)}
            </Button>
          ))}
        </div>
      )}

      {entries.length > 0 && (
        <div className="space-y-2">
          {entries.map((entry, idx) => (
            <div
              key={`${entry.locale}-${idx}`}
              className="flex items-center gap-2"
            >
              <span
                className="inline-flex h-8 w-44 shrink-0 items-center truncate rounded-md border border-border bg-muted/60 px-2.5 text-xs text-muted-foreground"
                title={entry.locale}
                data-testid={`folder-label-locale-${entry.locale}`}
              >
                {localeDisplayName(entry.locale)}
              </span>
              <Input
                aria-label={`${entry.locale || "新语言"} 目录名称`}
                placeholder={`输入 ${localeDisplayName(entry.locale)} 目录名称`}
                value={entry.value}
                maxLength={MAX_FOLDER_LABEL_LEN}
                onChange={(e) => {
                  const next = [...entries];
                  next[idx] = { ...next[idx], value: e.target.value };
                  onChange(next);
                }}
                disabled={disabled}
                className="min-w-0 flex-1 text-xs"
                data-testid={`folder-label-value-${entry.locale}`}
              />
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                aria-label={`移除语言 ${entry.locale || idx + 1}`}
                disabled={disabled}
                onClick={() =>
                  onChange(entries.filter((_, itemIdx) => itemIdx !== idx))
                }
              >
                <ConsoleIcon name="close" size={14} />
              </Button>
            </div>
          ))}
        </div>
      )}

      {presetCandidates.length > 0 ? (
        <div className="flex items-center gap-2">
          <Select
            value={effectiveNewLocale}
            onValueChange={setSelectedNewLocale}
            disabled={disabled || entries.length >= MAX_FOLDER_LABELS}
          >
            <SelectTrigger
              aria-label="选择要添加的全局语言"
              className="h-8 min-w-0 flex-1 text-xs"
              data-testid="folder-label-locale-select"
            >
              <SelectValue placeholder="选择全局预设语言" />
            </SelectTrigger>
            <SelectContent>
              {presetCandidates.map((preset) => (
                <SelectItem
                  key={preset.value}
                  value={preset.value}
                  className="text-xs"
                >
                  {preset.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Button
            type="button"
            size="xs"
            variant="outline"
            disabled={
              disabled ||
              !effectiveNewLocale ||
              entries.length >= MAX_FOLDER_LABELS
            }
            onClick={() => addLocaleRow(effectiveNewLocale)}
            data-testid="folder-label-add-btn"
          >
            + 添加语言
          </Button>
        </div>
      ) : (
        <p className="text-[11px] text-muted-foreground">
          所有全局预设语言均已添加。
        </p>
      )}
    </div>
  );
};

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
  defaultLocale?: string;
  availableLocales?: string[];
  spaceService: SpaceService;
  onClose: () => void;
  onSuccess: (created: SpaceTreeNodeItem) => void;
}> = ({
  spaceId,
  nodes,
  defaultParentNodeId = null,
  defaultLocale,
  availableLocales = [],
  spaceService,
  onClose,
  onSuccess,
}) => {
  const [name, setName] = useState("");
  const [labelEntries, setLabelEntries] = useState<FolderLabelEntry[]>([]);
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
    const parsedLabels = validateFolderLabelEntries(labelEntries);
    if (parsedLabels.error) {
      setError(parsedLabels.error);
      return;
    }

    const payload = {
      name: trimmedName,
      ...(Object.keys(parsedLabels.labels).length > 0
        ? { labels: parsedLabels.labels }
        : {}),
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
          <FolderLabelsEditor
            entries={labelEntries}
            onChange={setLabelEntries}
            defaultLocale={defaultLocale}
            availableLocales={availableLocales}
            disabled={submitting}
          />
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
  defaultLocale?: string;
  availableLocales?: string[];
  spaceService: SpaceService;
  onClose: () => void;
  onSuccess: (updated: SpaceTreeNodeItem) => void;
  onRefreshTree?: () => Promise<void>;
}> = ({
  spaceId,
  folder,
  defaultLocale,
  availableLocales = [],
  spaceService,
  onClose,
  onSuccess,
  onRefreshTree,
}) => {
  const [name, setName] = useState(folder.name ?? "");
  const [labelEntries, setLabelEntries] = useState<FolderLabelEntry[]>(() =>
    toLabelEntries(folder.labels),
  );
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
    const parsedLabels = validateFolderLabelEntries(labelEntries);
    if (parsedLabels.error) {
      setError(parsedLabels.error);
      return;
    }
    const prevLabels = folder.labels ?? {};
    const labelsChanged =
      JSON.stringify(
        Object.keys(parsedLabels.labels)
          .sort()
          .reduce<Record<string, string>>((acc, k) => {
            acc[k] = parsedLabels.labels[k];
            return acc;
          }, {}),
      ) !==
      JSON.stringify(
        Object.keys(prevLabels)
          .sort()
          .reduce<Record<string, string>>((acc, k) => {
            acc[k] = prevLabels[k];
            return acc;
          }, {}),
      );
    setSubmitting(true);
    setError("");
    setConflict(false);
    try {
      const updated = await spaceService.updateSpaceNode(
        spaceId,
        folder.nodeId,
        {
          name: trimmedName,
          ...(labelsChanged ? { labels: parsedLabels.labels } : {}),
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
          <FolderLabelsEditor
            entries={labelEntries}
            onChange={setLabelEntries}
            defaultLocale={defaultLocale}
            availableLocales={availableLocales}
            disabled={submitting}
          />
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
