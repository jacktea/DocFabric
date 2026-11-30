import { randomId } from "../../utils/randomId.ts";
import { newBlockId } from "@docfabric/kdoc-editor/core";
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
  Textarea,
} from "@docfabric/ui";
import type { CoreCreateFaq } from "../../services/faqService.ts";
import { ConfirmAction, FormActions, FormField } from "../patterns/index.ts";
import { useDialogFocus } from "../patterns/useDialogFocus.ts";
import { AUDIENCE_LABELS } from "../sites/siteAccess.ts";

const AUDIENCES = [
  "Customer",
  "Partner",
  "Internal",
  "Public",
  "Private",
] as const;

export function CreateFaqModal({
  onCreate,
  onClose,
}: {
  onCreate: (input: CoreCreateFaq, key: string) => Promise<void>;
  onClose: () => void;
}) {
  const [locale, setLocale] = useState("zh-CN");
  const [question, setQuestion] = useState("");
  const [audience, setAudience] =
    useState<(typeof AUDIENCES)[number]>("Customer");
  const [firstParagraph, setFirstParagraph] = useState("");
  const [busy, setBusy] = useState(false);
  const [discardOpen, setDiscardOpen] = useState(false);
  const [error, setError] = useState("");
  const questionInput = useRef<HTMLInputElement>(null);
  const dialogFocus = useDialogFocus(questionInput);
  const submitting = useRef(false);
  const previous = useRef<{ fingerprint: string; key: string; block: string }>(
    null,
  );

  const valid = question.trim().length > 0 && firstParagraph.trim().length > 0;
  const dirty = Boolean(
    question || firstParagraph || locale !== "zh-CN" || audience !== "Customer",
  );
  const requestClose = () => {
    if (submitting.current) return;
    if (dirty) setDiscardOpen(true);
    else onClose();
  };

  const submit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!valid || submitting.current) return;
    const fingerprint = JSON.stringify([
      locale,
      question.trim(),
      audience,
      firstParagraph.trim(),
    ]);
    if (previous.current?.fingerprint !== fingerprint) {
      previous.current = {
        fingerprint,
        key: randomId(),
        block: newBlockId(),
      };
    }
    submitting.current = true;
    setBusy(true);
    setError("");
    try {
      await onCreate(
        {
          locale,
          question: question.trim(),
          audience,
          answer: {
            schema: "kdoc",
            version: 1,
            type: "document",
            content: [
              {
                type: "paragraph",
                id: previous.current.block,
                content: [{ type: "text", text: firstParagraph.trim() }],
              },
            ],
          },
        },
        previous.current.key,
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : "创建失败");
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
        size="lg"
        showCloseButton={!busy}
        onInteractOutside={(event) => {
          if (dirty || busy) event.preventDefault();
        }}
      >
        <DialogHeader>
          <DialogTitle>新建 FAQ</DialogTitle>
          <DialogDescription>
            创建项目级常见问题的初始工作副本。
          </DialogDescription>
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
            <div className="grid gap-3 sm:grid-cols-2">
              <FormField id="create-faq-locale" label="新建语言" required>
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
              <FormField id="create-faq-audience" label="目标受众" required>
                {(control) => (
                  <Select
                    value={audience}
                    onValueChange={(value) =>
                      setAudience(value as typeof audience)
                    }
                    disabled={busy}
                  >
                    <SelectTrigger {...control} className="w-full">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {AUDIENCES.map((item) => (
                        <SelectItem key={item} value={item}>
                          {AUDIENCE_LABELS[item] ?? item}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                )}
              </FormField>
            </div>
            <FormField
              id="create-faq-question"
              label="FAQ 问题"
              required
              description="纯文本，最多 200 字。"
            >
              {(control) => (
                <Input
                  {...control}
                  ref={questionInput}
                  required
                  value={question}
                  disabled={busy}
                  maxLength={200}
                  onChange={(event) => setQuestion(event.target.value)}
                />
              )}
            </FormField>
            <FormField
              id="create-faq-answer"
              label="答案首段"
              required
              description="进入编辑器后可继续补充。"
            >
              {(control) => (
                <Textarea
                  {...control}
                  required
                  value={firstParagraph}
                  disabled={busy}
                  onChange={(event) => setFirstParagraph(event.target.value)}
                  rows={3}
                />
              )}
            </FormField>
          </DialogBody>
          <DialogFooter>
            <FormActions
              borderless
              className="w-full"
              saving={busy}
              submitLabel="创建 FAQ"
              submitDisabled={!valid}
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
          if (questionInput.current?.isConnected) {
            event.preventDefault();
            questionInput.current.focus();
          }
        }}
      />
    </Dialog>
  );
}
