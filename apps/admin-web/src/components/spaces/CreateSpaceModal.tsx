import { randomId } from "../../utils/randomId.ts";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  ConsoleIcon as Icon,
  Button,
  Label,
  Input,
} from "@docfabric/ui";
import { useEffect, useRef, useState } from "react";
import { useDialogFocus } from "../patterns/useDialogFocus.ts";
import type {
  CreateSpaceInput,
  SpaceService,
} from "../../services/spaceService.ts";
import {
  SpaceCoverField,
  SpaceDefaultFields,
  SpaceDescription,
  SpaceFieldError,
  SpaceMaintenanceFields,
  spaceFormFailure,
  spaceMetadata,
  type SpaceFormFailure,
} from "./SpaceMetadataFields.tsx";

interface CreateSpaceModalProps {
  onClose: () => void;
  onSubmit: (data: CreateSpaceInput, key: string) => Promise<void>;
  projectId: string;
  projectLocale?: string;
  service: SpaceService;
  metadataSupported?: boolean;
}

export function CreateSpaceModal({
  onClose,
  onSubmit,
  projectId,
  projectLocale,
  service,
  metadataSupported,
}: CreateSpaceModalProps) {
  const [value, setValue] = useState(() => spaceMetadata());
  const [slug, setSlug] = useState("");
  const [more, setMore] = useState(false);
  const [failure, setFailure] = useState<SpaceFormFailure | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [candidateRefresh, setCandidateRefresh] = useState(0);
  const [probedSupport, setProbedSupport] = useState<boolean>();
  const [probeError, setProbeError] = useState("");
  const [probeRetry, setProbeRetry] = useState(0);
  const supportsMetadata = metadataSupported ?? probedSupport;
  useEffect(() => {
    if (metadataSupported !== undefined) return;
    const controller = new AbortController();
    void service
      .supportsMetadata(projectId, controller.signal)
      .then((supported) => {
        if (!controller.signal.aborted) setProbedSupport(supported);
      })
      .catch((error: unknown) => {
        if (!controller.signal.aborted)
          setProbeError(spaceFormFailure(error).message);
      });
    return () => controller.abort();
  }, [projectId, metadataSupported, service, probeRetry]);

  const submittingRef = useRef(false);
  const lastRequest = useRef<{ body: string; key: string }>(null);
  const requestClose = () => {
    if (submittingRef.current) return;
    if (
      (slug || JSON.stringify(value) !== JSON.stringify(spaceMetadata())) &&
      !window.confirm("放弃尚未保存的空间设置？")
    )
      return;
    onClose();
  };
  const nameRef = useRef<HTMLInputElement>(null);
  const dialogFocus = useDialogFocus(nameRef);

  const handleSubmit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (
      submittingRef.current ||
      supportsMetadata === undefined ||
      failure?.status === 403 ||
      failure?.status === 404 ||
      failure?.status === 409
    )
      return;
    const name = value.name.trim();
    if (!name) {
      setFailure({
        status: 422,
        message: "请输入空间名称。",
        fields: { name: "名称不能为空。" },
      });
      event.currentTarget.querySelector("input")?.focus();
      return;
    }
    const input = supportsMetadata
      ? { ...value, name, slug: slug.trim() }
      : { name };
    const body = JSON.stringify(input);
    if (lastRequest.current?.body !== body) {
      lastRequest.current = { body, key: randomId() };
    }

    submittingRef.current = true;
    setSubmitting(true);
    setFailure(null);
    try {
      await onSubmit(input, lastRequest.current.key);
      onClose();
    } catch (error) {
      const result = spaceFormFailure(error);
      setFailure(result);
      if (
        Object.keys(result.fields).some(
          (key) => key !== "name" && key !== "description",
        )
      )
        setMore(true);
      if (result.fields.ownerTeamId || result.fields.ownerUserId)
        setCandidateRefresh((previous) => previous + 1);
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  };
  const formRef = useRef<HTMLFormElement>(null);
  useEffect(() => {
    if (failure?.status !== 422) return;
    formRef.current
      ?.querySelector<HTMLElement>('[aria-invalid="true"]')
      ?.focus();
  }, [failure]);

  const frozen =
    failure?.status === 403 ||
    failure?.status === 404 ||
    failure?.status === 409;
  const shared = {
    value,
    onChange: setValue,
    disabled: submitting || frozen,
    fields: failure?.fields,
    projectLocale,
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
        size={more ? "lg" : "md"}
        aria-describedby={undefined}
        showCloseButton={!submitting}
      >
        <DialogHeader>
          <DialogTitle>新建知识空间</DialogTitle>
        </DialogHeader>
        <form
          ref={formRef}
          onSubmit={handleSubmit}
          noValidate
          className="flex min-h-0 flex-1 flex-col overflow-hidden"
        >
          <DialogBody>
            {failure && (
              <p
                role="alert"
                className="text-[13px] text-destructive-surface-foreground"
              >
                {failure.message}
                {frozen && " 请刷新页面确认空间状态和权限。"}
              </p>
            )}
            <div className="space-y-1.5">
              <Label htmlFor="create-space-name">空间名称</Label>
              <Input
                id="create-space-name"
                ref={nameRef}
                required
                className="w-full"
                value={value.name}
                disabled={shared.disabled}
                aria-invalid={!!failure?.fields.name}
                onChange={(event) =>
                  setValue({ ...value, name: event.target.value })
                }
              />
              <SpaceFieldError message={failure?.fields.name} />
            </div>
            {supportsMetadata ? (
              <>
                <SpaceDescription {...shared} />
                <div>
                  <Button
                    variant="outline"
                    size="sm"
                    type="button"
                    aria-expanded={more}
                    aria-controls="create-space-more"
                    onClick={() => setMore(!more)}
                  >
                    更多设置{" "}
                    <Icon
                      name={more ? "expand_less" : "expand_more"}
                      size={16}
                    />
                  </Button>
                </div>
                <div
                  id="create-space-more"
                  hidden={!more}
                  className="space-y-4"
                >
                  <div className="space-y-1.5">
                    <Label htmlFor="create-space-slug">
                      空间标识（创建后不可修改）
                    </Label>
                    <Input
                      id="create-space-slug"
                      className="w-full font-mono"
                      value={slug}
                      disabled={shared.disabled}
                      aria-invalid={!!failure?.fields.slug}
                      aria-describedby="create-space-slug-help"
                      onChange={(event) => setSlug(event.target.value)}
                      onInvalid={() => setMore(true)}
                      placeholder="留空自动生成"
                    />
                    <div id="create-space-slug-help">
                      <SpaceFieldError message={failure?.fields.slug} />
                    </div>
                  </div>
                  <SpaceCoverField
                    {...shared}
                    projectId={projectId}
                    demo={service.demo}
                  />
                  <SpaceDefaultFields {...shared} />
                  {more && (
                    <SpaceMaintenanceFields
                      {...shared}
                      service={service}
                      projectId={projectId}
                      canList
                      refresh={candidateRefresh}
                    />
                  )}
                </div>
              </>
            ) : supportsMetadata === false ? (
              <p className="text-muted-foreground text-[13px]">
                此版本暂不支持编辑更多空间信息。
              </p>
            ) : probeError ? (
              <div className="space-y-2">
                <p
                  role="alert"
                  className="text-[13px] text-destructive-surface-foreground"
                >
                  {probeError}
                </p>
                <Button
                  variant="outline"
                  size="sm"
                  type="button"
                  onClick={() => {
                    setProbeError("");
                    setProbeRetry((previous) => previous + 1);
                  }}
                >
                  重试读取空间设置
                </Button>
              </div>
            ) : (
              <p role="status" className="text-muted-foreground text-[13px]">
                正在读取空间设置…
              </p>
            )}
          </DialogBody>
          <DialogFooter>
            <Button
              variant="outline"
              type="button"
              disabled={submitting}
              onClick={requestClose}
            >
              取消
            </Button>
            <Button
              type="submit"
              disabled={shared.disabled || supportsMetadata === undefined}
            >
              {submitting ? "创建中…" : "创建空间"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
