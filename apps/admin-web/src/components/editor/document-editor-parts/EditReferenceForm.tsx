import { useState } from "react";
import { Button, DialogBody, DialogFooter, Input } from "@docfabric/ui";
import {
  RadioGroup,
  RadioGroupItem,
} from "@docfabric/ui/components/radio-group";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@docfabric/ui/components/select";

export function EditReferenceForm({
  selectedRef,
  snippetApproved,
  onReplaceAsset,
  onCancel,
  onSubmitImage,
  onSubmitSnippet,
}: {
  selectedRef: {
    type: string;
    id?: string;
    assetId?: string;
    altText?: string;
    snippetId?: string;
    revision?: number;
    documentId?: string;
    apiDefinitionId?: string;
    operationId?: string;
    provider?: string;
    resourceId?: string;
  };
  snippetApproved: Record<string, number[] | null>;
  onReplaceAsset: () => void;
  onCancel: () => void;
  onSubmitImage: (altText: string | undefined) => void;
  onSubmitSnippet: (revision: number) => void;
}) {
  const [altChoice, setAltChoice] = useState<"omit" | "empty" | "custom">(() =>
    selectedRef.altText === undefined
      ? "omit"
      : selectedRef.altText === ""
        ? "empty"
        : "custom",
  );
  const [altCustom, setAltCustom] = useState(selectedRef.altText ?? "");
  const approved = selectedRef.snippetId
    ? snippetApproved[selectedRef.snippetId]
    : undefined;
  const pinned = selectedRef.revision ?? 1;
  const [revisionValue, setRevisionValue] = useState<string>(() =>
    approved && approved.length > 0
      ? approved.includes(pinned)
        ? String(pinned)
        : "__unapproved"
      : String(pinned),
  );

  return (
    <form
      className="flex min-h-0 flex-1 flex-col overflow-hidden"
      onSubmit={(e) => {
        e.preventDefault();
        if (selectedRef.type === "image") {
          const altText =
            altChoice === "omit"
              ? undefined
              : altChoice === "empty"
                ? ""
                : altCustom;
          onSubmitImage(altText);
        } else if (selectedRef.type === "snippetRef") {
          const parsed = parseInt(revisionValue, 10);
          const rev = Number.isSafeInteger(parsed) && parsed >= 1 ? parsed : 1;
          onSubmitSnippet(rev);
        }
      }}
    >
      <DialogBody className="text-[13px]">
        <div className="font-mono text-xs p-2.5 bg-muted rounded-lg border border-border text-foreground">
          ID:{" "}
          {selectedRef.assetId ??
            selectedRef.snippetId ??
            selectedRef.documentId ??
            (selectedRef.apiDefinitionId
              ? `${selectedRef.apiDefinitionId}/${selectedRef.operationId}`
              : selectedRef.provider
                ? `${selectedRef.provider}:${selectedRef.resourceId}`
                : selectedRef.id)}
        </div>
        {selectedRef.type === "image" && (
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <label className="font-medium block text-foreground">
                AltText 语义
              </label>
              <Button
                variant="ghost"
                size="xs"
                type="button"
                onClick={onReplaceAsset}
                className="text-xs text-primary hover:underline"
              >
                从素材库更换图片…
              </Button>
            </div>
            <RadioGroup
              value={altChoice}
              onValueChange={(value) =>
                setAltChoice(value as "omit" | "empty" | "custom")
              }
              className="gap-1.5"
            >
              <label className="flex items-center space-x-2 text-foreground">
                <RadioGroupItem value="omit" id="edit-ref-alt-omit" />
                <span>继承素材默认值 (省略 altText)</span>
              </label>
              <label className="flex items-center space-x-2 text-foreground">
                <RadioGroupItem value="empty" id="edit-ref-alt-empty" />
                <span>显式空字符串 (装饰性图片，屏幕阅读器忽略)</span>
              </label>
              <label className="flex items-center space-x-2 text-foreground">
                <RadioGroupItem value="custom" id="edit-ref-alt-custom" />
                <span>当前上下文覆写</span>
              </label>
            </RadioGroup>
            <Input
              value={altCustom}
              onChange={(e) => setAltCustom(e.target.value)}
              placeholder="输入覆写的 AltText"
              className="mt-1"
            />
          </div>
        )}
        {selectedRef.type === "snippetRef" && (
          <div className="space-y-2">
            <label className="font-medium block text-foreground">
              固定已批准修订（仅允许精确已批准修订）
            </label>
            {approved && approved.length > 0 ? (
              <Select value={revisionValue} onValueChange={setRevisionValue}>
                <SelectTrigger
                  aria-label="固定已批准修订号"
                  className="w-full bg-surface text-[13px]"
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {!approved.includes(pinned) && (
                    <SelectItem value="__unapproved" disabled>
                      #{pinned} (未批准或不存在，须重新选择)
                    </SelectItem>
                  )}
                  {approved.map((rev) => (
                    <SelectItem key={rev} value={String(rev)}>
                      修订 #{rev}
                      {rev === Math.max(...approved) ? " (最新已批准)" : ""}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            ) : (
              <Input
                type="number"
                min="1"
                step="1"
                required
                value={revisionValue}
                onChange={(e) => setRevisionValue(e.target.value)}
                aria-label="固定已批准修订号"
              />
            )}
            <p className="text-xs text-muted-foreground">
              显式升级只改消费者草稿并重新提审，不改写源 Snippet；无 latest
              浮动引用。
            </p>
          </div>
        )}
      </DialogBody>
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onCancel}>
          取消
        </Button>
        <Button type="submit" variant="default">
          保存引用
        </Button>
      </DialogFooter>
    </form>
  );
}
