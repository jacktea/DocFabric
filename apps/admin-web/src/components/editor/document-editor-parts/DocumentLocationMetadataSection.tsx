import type { DocumentPropertiesPanelProps as PanelProps } from "./DocumentPropertiesPanel.tsx";
import { ConsoleIcon } from "@docfabric/ui";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@docfabric/ui/components/select";
import { Button } from "@docfabric/ui/components/button";
import type { SaveDraft } from "../../../services/editorService.ts";

export function DocumentLocationMetadataSection({
  props,
}: {
  props: PanelProps;
}) {
  const { onOpenMoveModal, previewMode, refresh, s } = props;
  return (
    <>
      {/* SECTION 2: 空间与位置 */}
      <div className="h-px bg-border mb-6" />
      <div className="space-y-3 mb-6" data-testid="editor-properties-location">
        <div className="flex items-center justify-between">
          <span className="editor-properties-label">空间与位置</span>
        </div>
        <div className="p-2.5 rounded-lg bg-muted/50 border border-border space-y-2 text-xs">
          <div className="space-y-0.5">
            <div className="text-xs text-muted-foreground">所属知识空间</div>
            <div className="font-semibold text-foreground flex items-center gap-1.5">
              <ConsoleIcon
                name="folder_shared"
                size={14}
                className="text-primary"
              />
              <span>{s.snapshot.spaceName}</span>
            </div>
          </div>
          <div className="space-y-0.5 pt-1 border-t border-border/60">
            <div className="text-xs text-muted-foreground">目录树路径</div>
            <div className="text-foreground leading-relaxed">
              {s.snapshot.document.ancestorPath?.length
                ? s.snapshot.document.ancestorPath
                    .map((a) => a.title)
                    .join(" / ")
                : "空间根目录"}
            </div>
          </div>
        </div>
        {onOpenMoveModal && s.writable && !previewMode && (
          <Button
            variant="outline"
            size="xs"
            type="button"
            disabled={s.busy}
            className="w-full"
            onClick={onOpenMoveModal}
          >
            <ConsoleIcon name="drive_file_move" size={14} />
            移动位置
          </Button>
        )}
        <p className="text-xs text-muted-foreground leading-tight">
          每篇文档唯一归属于一个知识空间及单一树节点位置；结构不形成独立 ACL。
        </p>
      </div>

      {/* SECTION 3: 元数据与分类 */}
      <div className="h-px bg-border mb-6" />
      <div className="space-y-4 mb-6 text-xs">
        <div className="editor-properties-label">元数据与分类</div>
        <div className="space-y-1">
          <label className="text-muted-foreground block font-medium">
            目标受众
          </label>
          <Select
            value={s.draft.audience}
            disabled={!s.writable || s.busy || previewMode}
            onValueChange={(value) => {
              s.setAudience(value as SaveDraft["audience"]);
              refresh();
            }}
          >
            <SelectTrigger
              aria-label="目标受众"
              className="w-full bg-surface text-xs"
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="Customer">Customer (产品客户)</SelectItem>
              <SelectItem value="Public">Public (对外公开)</SelectItem>
              <SelectItem value="Partner">Partner (合作伙伴)</SelectItem>
              <SelectItem value="Internal">Internal (内部全员)</SelectItem>
              <SelectItem value="Private">Private (仅限私密)</SelectItem>
            </SelectContent>
          </Select>
          <div className="text-xs text-muted-foreground">
            受众为内容分类，非 RBAC 访问权限
          </div>
        </div>
      </div>
    </>
  );
}
