import { Button, Label, Input } from "@docfabric/ui";
import { useEffect, useRef, useState } from "react";
import type { SpaceItem } from "../../types.ts";
import type {
  SpaceService,
  UpdateSpaceInput,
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
import { copyTextToClipboard } from "../patterns/CopyableId.tsx";
import { ArchiveSpaceModal } from "./ArchiveSpaceModal.tsx";

interface SpaceSettingsTabProps {
  space: SpaceItem;
  service: SpaceService;
  projectLocale?: string;
  projectArchived: boolean;
  isProjectAdministrator: boolean;
  onApplySpace: (space: SpaceItem) => void;
  onArchiveSpace: () => Promise<void>;
  onLeaveCheck: (check: (() => boolean) | null) => void;
}

export function SpaceSettingsTab({
  space,
  service,
  projectLocale,
  projectArchived,
  isProjectAdministrator,
  onApplySpace,
  onArchiveSpace,
  onLeaveCheck,
}: SpaceSettingsTabProps) {
  const [basis, setBasis] = useState(space);
  const [value, setValue] = useState(() => spaceMetadata(space));
  const [failure, setFailure] = useState<SpaceFormFailure | null>(null);
  const [saved, setSaved] = useState(false);
  const [saving, setSaving] = useState(false);
  const [latest, setLatest] = useState<SpaceItem | null>(null);
  const [readingLatest, setReadingLatest] = useState(false);
  const [readError, setReadError] = useState("");
  const [archiveOpen, setArchiveOpen] = useState(false);
  const [candidateRefresh, setCandidateRefresh] = useState(0);
  const savingRef = useRef(false);
  const formRef = useRef<HTMLFormElement>(null);
  useEffect(() => {
    if (failure?.status === 422)
      formRef.current
        ?.querySelector<HTMLElement>('[aria-invalid="true"]')
        ?.focus();
  }, [failure]);

  const original = spaceMetadata(basis);
  const next = { ...value, name: value.name.trim() };
  const patch: UpdateSpaceInput = {
    ...(next.name !== original.name && { name: next.name }),
    ...(next.description !== original.description && {
      description: next.description,
    }),
    ...(next.defaultAudience !== original.defaultAudience && {
      defaultAudience: next.defaultAudience,
    }),
    ...(next.defaultLocale !== original.defaultLocale && {
      defaultLocale: next.defaultLocale,
    }),
    ...(next.ownerTeamId !== original.ownerTeamId && {
      ownerTeamId: next.ownerTeamId,
    }),
    ...(next.ownerUserId !== original.ownerUserId && {
      ownerUserId: next.ownerUserId,
    }),
    ...(next.coverImageAssetId !== original.coverImageAssetId && {
      coverImageAssetId: next.coverImageAssetId,
    }),
  };
  const dirty = JSON.stringify(value) !== JSON.stringify(original);
  const conflicted = failure?.status === 412;
  const revoked = failure?.status === 403;
  const missing = failure?.status === 404;
  const archived =
    projectArchived ||
    space.lifecycle === "archived" ||
    basis.lifecycle === "archived";
  const editable = isProjectAdministrator && !archived && !revoked;
  const metadataSupported = basis.slug !== undefined;

  useEffect(() => {
    const check = () =>
      !savingRef.current &&
      (!dirty || window.confirm("放弃尚未保存的空间设置？"));
    const beforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    onLeaveCheck(check);
    if (dirty) window.addEventListener("beforeunload", beforeUnload);
    return () => {
      onLeaveCheck(null);
      window.removeEventListener("beforeunload", beforeUnload);
    };
  }, [dirty, onLeaveCheck]);

  const apply = (updated: SpaceItem) => {
    setBasis(updated);
    setValue(spaceMetadata(updated));
    setFailure(null);
    setLatest(null);
    setReadError("");
    onApplySpace(updated);
  };

  const readLatest = async () => {
    setReadingLatest(true);
    setReadError("");
    setLatest(null);
    try {
      const current = await service.getSpace(basis.id);
      if (current) setLatest(current);
      else
        setFailure({
          status: 404,
          fields: {},
          message: "知识空间不存在或不可访问。",
        });
    } catch (error) {
      setReadError(spaceFormFailure(error).message);
    } finally {
      setReadingLatest(false);
    }
  };

  const submit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (
      savingRef.current ||
      !editable ||
      conflicted ||
      failure?.status === 409 ||
      !Object.keys(patch).length
    )
      return;
    if (!next.name) {
      setFailure({
        status: 422,
        message: "请输入空间名称。",
        fields: { name: "名称不能为空。" },
      });
      event.currentTarget.querySelector("input")?.focus();
      return;
    }

    savingRef.current = true;
    setSaving(true);
    setSaved(false);
    setFailure(null);
    try {
      apply(await service.updateSpace(basis.id, patch, basis.etag));
      setSaved(true);
    } catch (error) {
      const result = spaceFormFailure(error);
      setFailure(result);
      if (result.fields.ownerUserId || result.fields.ownerTeamId)
        setCandidateRefresh((previous) => previous + 1);
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };

  if (missing)
    return (
      <p className="console-panel p-5" role="alert">
        知识空间不存在或不可访问。
      </p>
    );

  const shared = {
    value,
    onChange: (next: typeof value) => {
      setSaved(false);
      setValue(next);
    },
    projectLocale,
    fields: failure?.fields,
    disabled: !editable || saving || failure?.status === 409,
  };
  return (
    <div className="space-y-5">
      {(archived || !isProjectAdministrator || revoked) && (
        <p className="console-panel p-4 text-sm" role="status">
          {archived ? "此空间已冻结，设置只读。" : "当前账号仅可查看空间设置。"}
        </p>
      )}
      <div className="grid items-start gap-5 xl:grid-cols-[minmax(0,1fr)_minmax(230px,300px)]">
        <form
          ref={formRef}
          onSubmit={submit}
          className="console-panel p-4 sm:p-6 space-y-6"
        >
          <section className="space-y-4" aria-labelledby="space-basics-heading">
            <h2 id="space-basics-heading" className="text-sm font-semibold">
              空间基础设置
            </h2>
            {failure && (
              <p
                role="alert"
                className="text-sm text-destructive-surface-foreground"
              >
                {conflicted
                  ? "设置已被其他人修改。本地输入已保留。"
                  : failure.message}
              </p>
            )}
            {saved && (
              <p role="status" className="text-sm text-primary">
                空间设置已保存。
              </p>
            )}
            {(conflicted || failure?.status === 409) && (
              <div className="rounded-lg border border-border p-3 space-y-3">
                <div className="flex flex-wrap gap-2">
                  <Button
                    variant="outline"
                    size="sm"
                    type="button"
                    disabled={readingLatest}
                    onClick={() => void readLatest()}
                  >
                    {readingLatest ? "正在读取…" : "查看最新值"}
                  </Button>
                  {conflicted && (
                    <Button
                      variant="outline"
                      size="sm"
                      type="button"
                      onClick={() => {
                        void copyTextToClipboard(
                          JSON.stringify(value, null, 2),
                        ).then((ok) =>
                          setReadError(
                            ok
                              ? "已复制本地设置。"
                              : "无法访问剪贴板。可以从表单复制本地值。",
                          ),
                        );
                      }}
                    >
                      复制本地值
                    </Button>
                  )}
                </div>
                {readError && (
                  <p role="status" className="text-sm">
                    {readError}
                  </p>
                )}
                {latest && (
                  <div className="space-y-2">
                    <dl className="grid gap-2 sm:grid-cols-2 text-xs">
                      <div>
                        <dt className="text-muted-foreground">最新名称</dt>
                        <dd>{latest.name}</dd>
                      </div>
                      <div>
                        <dt className="text-muted-foreground">最新空间状态</dt>
                        <dd>
                          {latest.lifecycle === "archived" ? "已归档" : "活跃"}
                        </dd>
                      </div>
                      <div>
                        <dt className="text-muted-foreground">最新默认受众</dt>
                        <dd>{latest.defaultAudience ?? "—"}</dd>
                      </div>
                      <div>
                        <dt className="text-muted-foreground">
                          最新默认主语言
                        </dt>
                        <dd>{latest.defaultLocale ?? "跟随项目"}</dd>
                      </div>
                      <div className="sm:col-span-2">
                        <dt className="text-muted-foreground">最新描述</dt>
                        <dd className="whitespace-pre-wrap break-words">
                          {latest.description || "—"}
                        </dd>
                      </div>
                      <div className="sm:col-span-2">
                        <dt className="text-muted-foreground">最新封面素材</dt>
                        <dd className="font-mono">
                          {latest.coverImageAssetId ?? "未设置"}
                        </dd>
                      </div>
                    </dl>
                    {latest.slug !== undefined && (
                      <section
                        className="space-y-2"
                        aria-labelledby="latest-space-maintenance"
                      >
                        <h4
                          id="latest-space-maintenance"
                          className="text-muted-foreground text-xs"
                        >
                          最新维护归属
                        </h4>
                        <SpaceMaintenanceFields
                          {...shared}
                          value={spaceMetadata(latest)}
                          service={service}
                          projectId={latest.projectId}
                          space={latest}
                          canList={isProjectAdministrator}
                          disabled
                        />
                      </section>
                    )}
                    <Button
                      variant="outline"
                      size="sm"
                      type="button"
                      onClick={() => {
                        if (
                          window.confirm(
                            "重新载入会丢弃本地修改。确认重新载入？",
                          )
                        )
                          apply(latest);
                      }}
                    >
                      重新载入最新设置
                    </Button>
                  </div>
                )}
              </div>
            )}
            <div className="grid gap-4 sm:grid-cols-2">
              <div>
                <Label
                  htmlFor="space-settings-name"
                  className="block text-xs font-medium mb-1"
                >
                  空间名称
                </Label>
                <Input
                  id="space-settings-name"
                  required
                  readOnly={shared.disabled}
                  className="w-full"
                  value={value.name}
                  aria-invalid={!!failure?.fields.name}
                  onChange={(event) => {
                    setSaved(false);
                    setValue({ ...value, name: event.target.value });
                  }}
                />
                <SpaceFieldError message={failure?.fields.name} />
              </div>
              {metadataSupported && (
                <div>
                  <Label
                    htmlFor="space-settings-slug"
                    className="block text-xs font-medium mb-1"
                  >
                    空间标识（创建后不可修改）
                  </Label>
                  <Input
                    id="space-settings-slug"
                    readOnly
                    className="w-full font-mono"
                    value={basis.slug}
                  />
                </div>
              )}
            </div>
            {metadataSupported ? (
              <>
                <SpaceDescription {...shared} />
                <SpaceCoverField
                  {...shared}
                  projectId={basis.projectId}
                  demo={service.demo}
                />
              </>
            ) : (
              <p className="text-muted-foreground text-sm">
                此版本暂不支持编辑更多空间信息。
              </p>
            )}
          </section>
          {metadataSupported && (
            <>
              <section
                className="space-y-4 border-t border-border pt-4"
                aria-labelledby="space-owners-heading"
              >
                <h3 id="space-owners-heading" className="text-sm font-semibold">
                  维护归属
                </h3>
                <SpaceMaintenanceFields
                  {...shared}
                  service={service}
                  projectId={basis.projectId}
                  space={basis}
                  canList={isProjectAdministrator && !revoked}
                  refresh={candidateRefresh}
                />
              </section>
              <section
                className="space-y-4 border-t border-border pt-4"
                aria-labelledby="space-defaults-heading"
              >
                <h3
                  id="space-defaults-heading"
                  className="text-sm font-semibold"
                >
                  新建文档默认值
                </h3>
                <SpaceDefaultFields {...shared} />
                <p className="text-muted-foreground text-xs">
                  受众用于内容分类。语言与受众默认值用于初始化新建文档表单。
                </p>
              </section>
            </>
          )}
          {editable && (
            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border pt-4">
              <span className="text-muted-foreground text-xs">
                {dirty ? "尚未保存更改" : "已同步"}
              </span>
              <div className="flex flex-wrap gap-2">
                <Button
                  variant="outline"
                  size="sm"
                  type="button"
                  disabled={
                    !dirty || saving || conflicted || failure?.status === 409
                  }
                  onClick={() => {
                    setValue(original);
                    setFailure(null);
                    setSaved(false);
                  }}
                >
                  取消修改
                </Button>
                <Button
                  size="sm"
                  type="submit"
                  disabled={
                    !Object.keys(patch).length || shared.disabled || conflicted
                  }
                >
                  {saving ? "保存中…" : "保存修改"}
                </Button>
              </div>
            </div>
          )}
        </form>

        <aside className="space-y-4">
          {space.sites && (
            <section
              className="console-panel p-4 space-y-2"
              aria-labelledby="space-sites-heading"
            >
              <h3 id="space-sites-heading" className="text-sm font-semibold">
                站点引用
              </h3>
              {space.sites.length ? (
                <ul className="space-y-1 text-xs">
                  {space.sites.map((site) => (
                    <li key={site.id}>{site.name}</li>
                  ))}
                </ul>
              ) : (
                <p className="text-muted-foreground text-xs">暂无站点引用。</p>
              )}
            </section>
          )}
          {editable && (
            <section
              className="console-panel border-destructive-border p-4 sm:p-6 space-y-3"
              aria-labelledby="space-archive-heading"
            >
              <h3
                id="space-archive-heading"
                className="text-sm font-semibold text-destructive-surface-foreground"
              >
                归档此空间
              </h3>
              <p className="text-muted-foreground text-xs">
                归档后冻结新建、编辑和新发布构建。已激活的站点继续可访问。
              </p>
              <Button
                variant="outline"
                size="sm"
                type="button"
                className="text-destructive-surface-foreground"
                disabled={saving || failure?.status === 409}
                onClick={() => {
                  if (!dirty || window.confirm("放弃尚未保存的空间设置？")) {
                    setValue(original);
                    setArchiveOpen(true);
                  }
                }}
              >
                归档此空间…
              </Button>
            </section>
          )}
        </aside>
      </div>
      <ArchiveSpaceModal
        isOpen={archiveOpen}
        onClose={() => setArchiveOpen(false)}
        space={space}
        onConfirmArchive={onArchiveSpace}
      />
    </div>
  );
}
