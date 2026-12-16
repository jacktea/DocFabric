import React, { useEffect, useRef, useState } from "react";
import {
  Alert,
  AlertDescription,
  Button,
  ConsoleIcon,
  Dialog,
  DialogBody,
  DialogContent,
  DialogFooter,
  DialogHeader,
  Input,
  Label,
  RadioGroup,
  RadioGroupItem,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@docfabric/ui";
import type { Organization, Project } from "../../types.ts";
import type { ProjectService } from "../../services/projectService.ts";
import { useConsoleServices } from "../../services/consoleServices.ts";
import { DialogTitleWithHelp } from "../patterns/DialogTitleWithHelp.tsx";
import { FormField } from "../patterns/FormField.tsx";

interface CreateProjectModalProps {
  currentOrg: Organization;
  isOpen: boolean;
  onClose: () => void;
  onSuccess: (project: Project) => void;
  projectService?: ProjectService;
}

export const CreateProjectModal: React.FC<CreateProjectModalProps> = ({
  currentOrg,
  isOpen,
  onClose,
  onSuccess,
  projectService: injectedProjectService,
}) => {
  const services = useConsoleServices();
  const projectService = injectedProjectService ?? services.project;
  const [name, setName] = useState("");
  const [defaultLocale, setDefaultLocale] = useState("zh-CN");
  const [template, setTemplate] = useState<"blank">("blank");
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const inputRef = useRef<HTMLInputElement>(null);
  const openerRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (isOpen) {
      setName("");
      setDefaultLocale("zh-CN");
      setTemplate("blank");
      setErrorMsg(null);
    }
  }, [isOpen]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) {
      setErrorMsg("请输入项目名称");
      inputRef.current?.focus();
      return;
    }

    setSubmitting(true);
    setErrorMsg(null);

    try {
      const created = await projectService.createProject({
        organizationId: currentOrg.id,
        name: name.trim(),
        defaultLocale,
        template,
      });

      onSuccess(created);
      onClose();
    } catch (err: unknown) {
      if (err instanceof Error) {
        setErrorMsg(err.message);
      } else {
        setErrorMsg("创建项目失败，请重试");
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Dialog
      open={isOpen}
      onOpenChange={(nextOpen) => {
        if (!nextOpen && !submitting) onClose();
      }}
    >
      <DialogContent
        layout="panel"
        size="lg"
        showCloseButton={!submitting}
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          const active = document.activeElement;
          openerRef.current =
            active instanceof HTMLElement && active !== document.body
              ? active
              : null;
          inputRef.current?.focus();
        }}
        onCloseAutoFocus={(event) => {
          const opener = openerRef.current;
          openerRef.current = null;
          if (opener?.isConnected) {
            event.preventDefault();
            opener.focus();
          }
        }}
      >
        <DialogHeader>
          <DialogTitleWithHelp
            help={`在「${currentOrg.name}」组织下创建知识库与发布渠道项目`}
          >
            新建项目
          </DialogTitleWithHelp>
        </DialogHeader>

        <form
          onSubmit={handleSubmit}
          className="flex min-h-0 flex-1 flex-col overflow-hidden"
        >
          <DialogBody>
            {errorMsg && (
              <Alert variant="destructive">
                <ConsoleIcon name="error" size={16} />
                <AlertDescription>{errorMsg}</AlertDescription>
              </Alert>
            )}

            {/* Project Name */}
            <FormField
              id="project-name-input"
              label="项目名称"
              required
              description="最多 64 个字符，同一组织内项目名称不可重复。"
              disabled={submitting}
            >
              {(controlProps) => (
                <Input
                  {...controlProps}
                  ref={inputRef}
                  type="text"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="例如：AirPLM、GateFlow、技术研发手册…"
                  maxLength={64}
                  disabled={submitting}
                />
              )}
            </FormField>

            {/* Default Locale */}
            <FormField
              id="project-locale-select"
              label="默认语言 (Default Locale)"
              required
              description="用于新建文档及发布站点的基础语言环境。"
              disabled={submitting}
            >
              {(controlProps) => (
                <Select
                  value={defaultLocale}
                  onValueChange={setDefaultLocale}
                  disabled={submitting}
                >
                  <SelectTrigger
                    id={controlProps.id}
                    aria-required={controlProps["aria-required"]}
                    aria-describedby={controlProps["aria-describedby"]}
                    className="w-full"
                  >
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="zh-CN">中文（简体）(zh-CN)</SelectItem>
                    <SelectItem value="en-US">English (en-US)</SelectItem>
                    <SelectItem value="ja-JP">日本語 (ja-JP)</SelectItem>
                  </SelectContent>
                </Select>
              )}
            </FormField>

            {/* Project Template (Initialization Only) */}
            <div className="space-y-1.5">
              <Label className="text-[13px] font-medium">
                初始化模板 (Project Template)
              </Label>
              <RadioGroup
                value={template}
                onValueChange={(val) => {
                  if (val === "blank") setTemplate("blank");
                }}
                className="rounded-lg border border-border bg-muted/40 p-3"
              >
                <div className="flex items-start gap-2.5">
                  <RadioGroupItem
                    value="blank"
                    id="template-blank"
                    className="mt-0.5"
                  />
                  <Label
                    htmlFor="template-blank"
                    className="block cursor-pointer text-[13px] leading-snug font-medium text-foreground"
                  >
                    <span>空白项目 (Blank Project)</span>
                    <span className="mt-1 block text-xs font-normal leading-relaxed text-muted-foreground">
                      从零创建空项目结构。遵循 ADR-009 与设计冻结决定：Project
                      Template
                      仅用于创建时一次性初始化，不形成永久项目类型实体。
                    </span>
                  </Label>
                </div>
              </RadioGroup>
            </div>
          </DialogBody>

          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={onClose}
              disabled={submitting}
            >
              取消
            </Button>
            <Button
              type="submit"
              loading={submitting}
              loadingText="创建中…"
              disabled={!name.trim()}
            >
              <ConsoleIcon name="add" size={16} />
              <span>创建项目</span>
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
};
