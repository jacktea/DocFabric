import { randomId } from "../../utils/randomId.ts";
import { useRef, useState } from "react";
import {
  Alert,
  AlertDescription,
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Input,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@docfabric/ui";
import { ConfirmAction, FormActions, FormField } from "../patterns/index.ts";
import { useDialogFocus } from "../patterns/useDialogFocus.ts";
import type { CoreCreateSnippet } from "../../services/snippetService.ts";

const DEFAULT_BODY: CoreCreateSnippet["body"] = {
  schema: "kdoc",
  version: 1,
  type: "document",
  content: [
    {
      type: "paragraph",
      id: "snp-new-intro",
      content: [
        {
          type: "text",
          text: "在此编写可复用片段内容；保存为工作副本后可提交审核冻结为不可变修订。",
        },
      ],
    },
  ],
};

export function CreateSnippetModal({
  onClose,
  onCreate,
}: {
  onClose: () => void;
  onCreate: (input: CoreCreateSnippet, key: string) => Promise<void>;
}) {
  const [name, setName] = useState("");
  const [locale, setLocale] = useState("zh-CN");
  const [busy, setBusy] = useState(false);
  const [discardOpen, setDiscardOpen] = useState(false);
  const [error, setError] = useState("");
  const nameInput = useRef<HTMLInputElement>(null);
  const dialogFocus = useDialogFocus(nameInput);
  const submitting = useRef(false);
  const previous = useRef<{ body: string; key: string }>(null);

  const dirty = Boolean(name || locale !== "zh-CN");
  const requestClose = () => {
    if (submitting.current) return;
    if (dirty) setDiscardOpen(true);
    else onClose();
  };

  const submit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!name.trim() || submitting.current) return;
    const input = {
      name: name.trim(),
      locale,
      body: structuredClone(DEFAULT_BODY),
    };
    const body = JSON.stringify(input);
    if (previous.current?.body !== body)
      previous.current = { body, key: randomId() };
    submitting.current = true;
    setBusy(true);
    setError("");
    try {
      await onCreate(input, previous.current.key);
    } catch (err) {
      setError(err instanceof Error ? err.message : "创建失败");
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) requestClose();
      }}
    >
      <DialogContent
        {...dialogFocus}
        layout="panel"
        size="md"
        showCloseButton={!busy}
        onInteractOutside={(event) => {
          if (dirty || busy) event.preventDefault();
        }}
      >
        <DialogHeader>
          <DialogTitle>新建复用内容</DialogTitle>
          <DialogDescription>创建初始语言的 KDoc 工作副本。</DialogDescription>
        </DialogHeader>
        <form
          onSubmit={submit}
          className="flex min-h-0 flex-1 flex-col overflow-hidden"
        >
          <DialogBody>
            {error && (
              <Alert variant="destructive">
                <AlertDescription>{error}</AlertDescription>
              </Alert>
            )}
            <FormField id="create-snippet-name" label="复用内容名称" required>
              {(control) => (
                <Input
                  {...control}
                  ref={nameInput}
                  required
                  value={name}
                  disabled={busy}
                  placeholder="例如：企业安全与合规提示"
                  onChange={(event) => setName(event.target.value)}
                />
              )}
            </FormField>
            <FormField
              id="create-snippet-locale"
              label="初始语言"
              required
              description="每个语言拥有独立工作副本与批准指针。"
            >
              {(control) => (
                <Select
                  value={locale}
                  onValueChange={setLocale}
                  disabled={busy}
                >
                  <SelectTrigger {...control} className="w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="zh-CN">简体中文 (zh-CN)</SelectItem>
                    <SelectItem value="en-US">English (en-US)</SelectItem>
                  </SelectContent>
                </Select>
              )}
            </FormField>
          </DialogBody>
          <DialogFooter>
            <FormActions
              borderless
              className="w-full"
              saving={busy}
              submitDisabled={!name.trim()}
              submitLabel="创建并进入编辑器"
              cancelLabel="取消"
              onCancel={requestClose}
            />
          </DialogFooter>
        </form>
      </DialogContent>
      <ConfirmAction
        open={discardOpen}
        onOpenChange={setDiscardOpen}
        title="放弃此次输入？"
        description="关闭后将丢弃尚未提交的内容。"
        confirmLabel="放弃"
        onConfirm={onClose}
        onCloseAutoFocus={(event) => {
          if (nameInput.current?.isConnected) {
            event.preventDefault();
            nameInput.current.focus();
          }
        }}
      />
    </Dialog>
  );
}
