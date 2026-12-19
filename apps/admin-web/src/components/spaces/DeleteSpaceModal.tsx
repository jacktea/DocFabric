import { useEffect, useRef, useState } from "react";
import {
  Alert,
  AlertDescription,
  Button,
  Checkbox,
  ConsoleIcon,
  Input,
  Label,
  toast,
} from "@docfabric/ui";
import type { SpaceItem } from "../../types.ts";
import type {
  DeleteSpaceResult,
  SpaceDeletePreflight,
  SpaceService,
} from "../../services/spaceService.ts";
import { ModalDialog } from "../patterns/index.ts";
import { useDialogFocus } from "../patterns/useDialogFocus.ts";

export interface DeleteSpaceModalProps {
  isOpen: boolean;
  onClose: () => void;
  space: SpaceItem;
  service: SpaceService;
  onDeleted: (result: DeleteSpaceResult) => void;
}

function bindingKindLabel(kind: string): string {
  switch (kind) {
    case "site_source_space":
      return "整空间来源";
    case "site_source_subtree":
      return "子树来源";
    case "site_navigation_subtree":
      return "站点导航子树";
    case "site_navigation_page":
      return "站点导航页面";
    default:
      return "站点引用";
  }
}

export function DeleteSpaceModal({
  isOpen,
  onClose,
  space,
  service,
  onDeleted,
}: DeleteSpaceModalProps) {
  const [preflight, setPreflight] = useState<SpaceDeletePreflight | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [resolvedEtag, setResolvedEtag] = useState<string>(space.etag ?? "");
  const [confirmName, setConfirmName] = useState("");
  const [forceUnbind, setForceUnbind] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const focus = useDialogFocus();

  useEffect(() => {
    if (!isOpen) return;
    let cancelled = false;
    const controller = new AbortController();
    setPreflight(null);
    setLoadError(null);
    setSubmitError(null);
    setConfirmName("");
    setForceUnbind(false);
    setResolvedEtag(space.etag ?? "");
    setLoading(true);

    const load = async () => {
      try {
        const [pf, latest] = await Promise.all([
          service.getSpaceDeletePreflight(space.id, controller.signal),
          space.etag
            ? Promise.resolve(null)
            : service.getSpace(space.id, controller.signal),
        ]);
        if (cancelled) return;
        setPreflight(pf);
        if (latest?.etag) {
          setResolvedEtag(latest.etag);
        }
      } catch (cause) {
        if (cancelled || controller.signal.aborted) return;
        setLoadError(
          cause instanceof Error ? cause.message : "无法读取空间删除影响范围。",
        );
      } finally {
        if (!cancelled) setLoading(false);
      }
    };
    void load();
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [isOpen, space.id, space.etag, service]);

  const close = () => {
    if (submitting) return;
    onClose();
  };

  const bindings = preflight?.activeSiteBindings ?? [];
  const hasBindings = bindings.length > 0;
  const canForceUnbind = preflight?.canForceUnbindSites !== false;
  const nameMatches = confirmName.trim() === space.name;
  const canSubmit =
    !loading &&
    !loadError &&
    !submitting &&
    Boolean(preflight) &&
    Boolean(resolvedEtag) &&
    nameMatches &&
    (!hasBindings || (forceUnbind && canForceUnbind));

  const handleConfirm = async () => {
    if (!canSubmit) return;
    setSubmitting(true);
    setSubmitError(null);
    try {
      const result = await service.deleteSpace(
        space.id,
        {
          confirm: true,
          force: hasBindings ? forceUnbind : false,
        },
        resolvedEtag,
      );
      toast.success(`已永久删除知识空间「${space.name}」`);
      onDeleted(result);
      onClose();
    } catch (cause) {
      const status = (cause as { status?: number })?.status;
      if (status === 412) {
        setSubmitError("空间信息已被其他人修改，请点击「刷新」后重试。");
        try {
          const latest = await service.getSpace(space.id);
          if (latest?.etag) setResolvedEtag(latest.etag);
          const pf = await service.getSpaceDeletePreflight(space.id);
          setPreflight(pf);
        } catch {
          // 保留原提示
        }
      } else if (status === 409) {
        setSubmitError(
          cause instanceof Error
            ? cause.message
            : "存在活跃站点引用或项目已归档，无法删除。",
        );
      } else if (status === 403) {
        setSubmitError("当前账号无权删除此知识空间（需要项目管理员权限）。");
      } else if (status === 404) {
        setSubmitError("知识空间不存在或已被删除。");
      } else {
        setSubmitError(
          cause instanceof Error ? cause.message : "删除知识空间失败，请重试。",
        );
      }
    } finally {
      setSubmitting(false);
    }
  };

  if (!isOpen) return null;

  return (
    <ModalDialog
      label="永久删除知识空间"
      title={`永久删除“${space.name}”？`}
      initialFocusRef={inputRef}
      layout="panel"
      size="lg"
      showCloseButton={!submitting}
      onClose={close}
      footer={
        <div className="flex w-full items-center justify-end gap-2">
          <Button
            variant="outline"
            type="button"
            disabled={submitting}
            onClick={close}
          >
            取消
          </Button>
          <Button
            variant="destructive"
            type="button"
            disabled={!canSubmit}
            data-testid="confirm-delete-space-btn"
            onClick={() => void handleConfirm()}
          >
            {submitting ? "正在删除…" : "永久删除知识空间"}
          </Button>
        </div>
      }
      {...focus}
    >
      <div className="space-y-4 text-sm" data-testid="delete-space-modal">
        <Alert variant="destructive" role="alert">
          <ConsoleIcon name="warning" size={16} />
          <AlertDescription className="text-xs leading-relaxed">
            此操作不可恢复。将物理删除该空间下的全部文档（含回收站）、草稿、修订历史、审批记录、批注、目录、空间权限及导出任务。已激活的线上站点快照与历史发布制品不受影响。
          </AlertDescription>
        </Alert>

        {loading && (
          <p className="text-xs text-muted-foreground" role="status">
            正在检查空间内容与站点引用…
          </p>
        )}

        {loadError && (
          <Alert variant="destructive" role="alert">
            <ConsoleIcon name="error" size={16} />
            <AlertDescription className="text-xs">{loadError}</AlertDescription>
          </Alert>
        )}

        {preflight && (
          <div className="space-y-3">
            <dl
              className="grid grid-cols-2 gap-3 rounded-lg border border-border bg-muted/35 p-3.5 text-xs tabular-nums sm:grid-cols-3"
              data-testid="delete-space-preflight-summary"
            >
              <div>
                <dt className="text-muted-foreground">活跃文档</dt>
                <dd className="mt-0.5 text-sm font-semibold text-foreground">
                  {preflight.documentCount} 篇
                </dd>
              </div>
              <div>
                <dt className="text-muted-foreground">回收站文档</dt>
                <dd className="mt-0.5 text-sm font-semibold text-foreground">
                  {preflight.trashedDocumentCount} 篇
                </dd>
              </div>
              <div>
                <dt className="text-muted-foreground">目录文件夹</dt>
                <dd className="mt-0.5 text-sm font-semibold text-foreground">
                  {preflight.folderCount} 个
                </dd>
              </div>
            </dl>

            {preflight.referencingDocumentCount > 0 && (
              <p className="text-xs text-muted-foreground">
                注意：当前项目其他空间中有{" "}
                <strong className="font-semibold text-foreground tabular-nums">
                  {preflight.referencingDocumentCount}
                </strong>{" "}
                篇文档引用了此空间的文档，删除后相关引用将失效。
              </p>
            )}

            {hasBindings && (
              <div
                className="space-y-2.5 rounded-lg border border-destructive-border bg-destructive-surface/40 p-3"
                data-testid="delete-space-site-bindings"
              >
                <p className="text-xs font-medium text-destructive-surface-foreground">
                  此空间仍被以下活跃站点引用：
                </p>
                <ul className="space-y-1 text-xs text-foreground">
                  {bindings.map((b, idx) => (
                    <li
                      key={`${b.siteId}-${b.bindingKind}-${b.nodeId ?? b.documentId ?? idx}`}
                      className="flex items-center justify-between gap-2"
                    >
                      <span className="truncate font-medium">{b.siteName}</span>
                      <span className="shrink-0 text-muted-foreground">
                        {bindingKindLabel(b.bindingKind)}
                        {b.route ? ` (${b.route})` : ""}
                      </span>
                    </li>
                  ))}
                </ul>
                {canForceUnbind ? (
                  <div className="flex items-start gap-2 pt-1">
                    <Checkbox
                      id="delete-space-force-unbind"
                      checked={forceUnbind}
                      disabled={submitting}
                      data-testid="delete-space-force-unbind"
                      onCheckedChange={(checked) =>
                        setForceUnbind(checked === true)
                      }
                    />
                    <Label
                      htmlFor="delete-space-force-unbind"
                      className="cursor-pointer text-xs font-normal leading-relaxed text-foreground"
                    >
                      同时从以上活跃站点的草稿配置中解绑此空间（不影响已激活的线上站点）
                    </Label>
                  </div>
                ) : (
                  <p className="text-xs text-destructive-surface-foreground">
                    当前账号无权解绑以上部分站点，无法执行强制删除。
                  </p>
                )}
              </div>
            )}

            <div className="space-y-2">
              <Label
                htmlFor="delete-space-confirm-name"
                className="block text-xs font-medium leading-relaxed text-muted-foreground"
              >
                请输入空间名称
                <code className="mx-1 inline-block rounded bg-muted px-1.5 py-0.5 font-mono font-semibold text-foreground break-all">
                  {space.name}
                </code>
                以确认永久删除
              </Label>
              <Input
                ref={inputRef}
                id="delete-space-confirm-name"
                value={confirmName}
                disabled={submitting}
                autoComplete="off"
                placeholder={space.name}
                data-testid="delete-space-confirm-input"
                onChange={(e) => setConfirmName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && canSubmit) {
                    e.preventDefault();
                    void handleConfirm();
                  }
                }}
              />
            </div>
          </div>
        )}

        {submitError && (
          <Alert variant="destructive" role="alert">
            <ConsoleIcon name="error" size={16} />
            <AlertDescription className="text-xs">
              {submitError}
            </AlertDescription>
          </Alert>
        )}
      </div>
    </ModalDialog>
  );
}
