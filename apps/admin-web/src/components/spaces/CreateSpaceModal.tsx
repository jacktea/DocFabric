import { useEffect, useRef, useState } from "react";
import { Icon } from "../common/Icon.tsx";
import { useDialogAccessibility } from "../common/dialogA11y.ts";
import type {
  CreateSpaceInput,
  SpaceService,
} from "../../services/spaceService.ts";
import {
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
  const overlayRef = useDialogAccessibility({ onClose: requestClose });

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
      lastRequest.current = { body, key: crypto.randomUUID() };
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
    <div
      ref={overlayRef}
      role="dialog"
      aria-modal="true"
      aria-labelledby="create-space-title"
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/40 backdrop-blur-sm"
      onClick={(event) => {
        if (event.target === event.currentTarget) requestClose();
      }}
    >
      <form
        onSubmit={handleSubmit}
        noValidate
        className="console-panel flex w-full max-w-lg max-h-[90dvh] flex-col overflow-hidden shadow-2xl"
      >
        <header className="flex items-center justify-between gap-3 px-5 py-4 border-b border-[var(--console-line)]">
          <h2 id="create-space-title" className="font-semibold">
            新建知识空间
          </h2>
          <button
            type="button"
            aria-label="关闭"
            disabled={submitting}
            onClick={requestClose}
            className="console-button"
          >
            <Icon name="close" size={16} />
          </button>
        </header>
        <div className="overflow-y-auto p-5 space-y-4">
          {failure && (
            <p role="alert" className="text-sm text-rose-700">
              {failure.message}
              {frozen && " 请刷新页面确认空间状态和权限。"}
            </p>
          )}
          <div>
            <label
              htmlFor="create-space-name"
              className="block text-xs font-medium mb-1"
            >
              空间名称
            </label>
            <input
              id="create-space-name"
              autoFocus
              required
              className="console-input w-full text-sm"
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
              <button
                type="button"
                className="console-button"
                aria-expanded={more}
                aria-controls="create-space-more"
                onClick={() => setMore(!more)}
              >
                更多设置{" "}
                <Icon name={more ? "expand_less" : "expand_more"} size={16} />
              </button>
              <div id="create-space-more" hidden={!more} className="space-y-4">
                <div>
                  <label
                    htmlFor="create-space-slug"
                    className="block text-xs font-medium mb-1"
                  >
                    空间标识（创建后不可修改）
                  </label>
                  <input
                    id="create-space-slug"
                    className="console-input w-full text-sm font-mono"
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
            <p className="console-muted text-sm">
              此版本暂不支持编辑更多空间信息。
            </p>
          ) : probeError ? (
            <div className="space-y-2">
              <p role="alert" className="text-sm text-rose-700">
                {probeError}
              </p>
              <button
                type="button"
                className="console-button"
                onClick={() => {
                  setProbeError("");
                  setProbeRetry((previous) => previous + 1);
                }}
              >
                重试读取空间设置
              </button>
            </div>
          ) : (
            <p role="status" className="console-muted text-sm">
              正在读取空间设置…
            </p>
          )}
        </div>
        <footer className="flex justify-end gap-2 px-5 py-3 border-t border-[var(--console-line)]">
          <button
            type="button"
            className="console-button"
            disabled={submitting}
            onClick={requestClose}
          >
            取消
          </button>
          <button
            type="submit"
            className="console-button console-button-primary"
            disabled={shared.disabled || supportsMetadata === undefined}
          >
            {submitting ? "创建中…" : "创建空间"}
          </button>
        </footer>
      </form>
    </div>
  );
}
