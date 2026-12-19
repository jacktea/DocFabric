import {
  Label,
  Textarea,
  Input,
  Button,
  ConsoleIcon as Icon,
} from "@docfabric/ui";
import { useEffect, useId, useState } from "react";
import type { SpaceItem } from "../../types.ts";
import type {
  SpaceService,
  SpaceOwnerCandidate,
  UpdateSpaceInput,
} from "../../services/spaceService.ts";
import type { AssetService } from "../../services/assetService.ts";
import { SelectControl } from "../patterns/SelectControl.tsx";
import { AssetPickerModal } from "../assets/AssetPickerModal.tsx";
import {
  BoundAssetPreview,
  type BoundAssetMeta,
} from "../assets/AssetPreview.tsx";

export const audienceOptions = [
  { value: "Customer", label: "Customer（客户）" },
  { value: "Public", label: "Public（公开）" },
  { value: "Partner", label: "Partner（合作伙伴）" },
  { value: "Internal", label: "Internal（内部）" },
  { value: "Private", label: "Private（私有）" },
];

export const localePattern = "[A-Za-z]{2,8}(-[A-Za-z0-9]{1,8})*";

export type SpaceMetadata = Required<UpdateSpaceInput>;

export function spaceMetadata(space?: SpaceItem): SpaceMetadata {
  const audience = audienceOptions.find(
    (option) => option.value.toLowerCase() === space?.defaultAudience,
  );
  return {
    name: space?.name ?? "",
    description: space?.description ?? "",
    defaultAudience: (audience?.value ??
      "Customer") as SpaceMetadata["defaultAudience"],
    defaultLocale: space?.defaultLocale ?? null,
    ownerUserId: space?.ownerUserId ?? null,
    ownerTeamId: space?.ownerTeamId ?? null,
    coverImageAssetId: space?.coverImageAssetId ?? null,
  };
}

const fieldMessages: Record<string, string> = {
  name: "请输入符合长度限制的空间名称。",
  slug: "请输入 3–64 位小写字母或数字，使用单个连字符分隔。",
  description: "空间描述最多为 2000 个字符。",
  defaultLocale: "请输入有效的语言标签，例如 zh-CN。",
  defaultAudience: "请选择一个受众分类。",
  ownerUserId: "该负责人已不可用，请重新选择。",
  ownerTeamId: "该团队已不可用，请重新选择。",
  coverImageAssetId: "请选择当前项目内有效的图片素材作为空间封面。",
};

export function spaceFormFailure(error: unknown) {
  const { status, body } = error as {
    status?: number;
    body?: { errors?: { pointer?: string; code?: string }[] };
  };
  const fields: Record<string, string> = {};
  for (const issue of body?.errors ?? []) {
    const field = issue.pointer?.slice(1);
    if (field && field in fieldMessages) {
      fields[field] =
        issue.code === "slug_taken"
          ? "此标识已被使用，请换一个。"
          : fieldMessages[field];
    }
  }
  return {
    status,
    fields,
    message:
      Object.keys(fields).length > 0
        ? "请检查标出的字段。"
        : error instanceof TypeError
          ? "无法连接服务器。请检查网络后重试。"
          : error instanceof Error
            ? error.message
            : "请求失败，请重试。",
  };
}

export type SpaceFormFailure = ReturnType<typeof spaceFormFailure>;

export function SpaceFieldError({
  message,
  id,
}: {
  message?: string;
  id?: string;
}) {
  return message ? (
    <p id={id} className="mt-1 text-xs text-destructive-surface-foreground">
      {message}
    </p>
  ) : null;
}

interface FieldsProps {
  value: SpaceMetadata;
  onChange: (value: SpaceMetadata) => void;
  projectLocale?: string;
  disabled?: boolean;
  fields?: Record<string, string>;
}

export function SpaceDescription({
  value,
  onChange,
  disabled,
  fields,
}: FieldsProps) {
  const id = useId();
  return (
    <div className="space-y-1.5">
      <Label htmlFor={id}>空间描述</Label>
      <Textarea
        id={id}
        rows={3}
        className="w-full resize-y"
        disabled={disabled}
        value={value.description}
        aria-invalid={!!fields?.description}
        aria-describedby={fields?.description ? id + "-error" : undefined}
        onChange={(event) =>
          onChange({ ...value, description: event.target.value })
        }
      />
      <div id={id + "-error"}>
        <SpaceFieldError message={fields?.description} />
      </div>
    </div>
  );
}

export function SpaceDefaultFields({
  value,
  onChange,
  projectLocale,
  disabled,
  fields,
}: FieldsProps) {
  const id = useId();
  return (
    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
      <div className="space-y-1.5">
        <Label htmlFor={id + "-audience"}>默认受众分类</Label>
        <SelectControl
          id={id + "-audience"}
          aria-invalid={!!fields?.defaultAudience}
          aria-describedby={
            fields?.defaultAudience ? id + "-audience-error" : undefined
          }
          disabled={disabled}
          value={value.defaultAudience}
          options={audienceOptions}
          onChange={(valueFromSelect) =>
            onChange({
              ...value,
              defaultAudience:
                valueFromSelect as SpaceMetadata["defaultAudience"],
            })
          }
        />
        <SpaceFieldError
          id={id + "-audience-error"}
          message={fields?.defaultAudience}
        />
      </div>
      <div className="space-y-1.5">
        <Label htmlFor={id + "-locale"}>默认主语言</Label>
        <Input
          id={id + "-locale"}
          className="w-full"
          disabled={disabled}
          pattern={localePattern}
          value={value.defaultLocale ?? ""}
          placeholder={
            projectLocale ? `跟随项目（${projectLocale}）` : "跟随项目"
          }
          aria-describedby={id + "-locale-hint"}
          aria-invalid={!!fields?.defaultLocale}
          onChange={(event) =>
            onChange({ ...value, defaultLocale: event.target.value || null })
          }
        />
        <div id={id + "-locale-hint"}>
          <p className="text-muted-foreground text-xs mt-1">
            留空跟随项目{projectLocale && `（${projectLocale}）`}。例如
            zh-CN、en-US。
          </p>
          <SpaceFieldError message={fields?.defaultLocale} />
        </div>
      </div>
    </div>
  );
}

interface MaintenanceProps extends FieldsProps {
  service: SpaceService;
  projectId: string;
  space?: SpaceItem;
  canList: boolean;
  refresh?: number;
}

export function SpaceMaintenanceFields({
  service,
  projectId,
  space,
  value,
  onChange,
  disabled,
  fields,
  canList,
  refresh,
}: MaintenanceProps) {
  const id = useId();
  const spaceId = space?.id;
  const ownerTeamId = space?.ownerTeamId;
  const ownerUserId = space?.ownerUserId;
  const [retry, setRetry] = useState(0);
  const [state, setState] = useState<{
    team?: SpaceOwnerCandidate[];
    user?: SpaceOwnerCandidate[];
    error?: string;
  }>({});

  useEffect(() => {
    if (!canList) return;
    const controller = new AbortController();
    const { signal } = controller;
    setState({});
    const load = async (kind: "team" | "user", candidateId?: string | null) => {
      const options = await service.listOwnerCandidates(
        projectId,
        { spaceId, kind },
        signal,
      );
      if (!candidateId) return options;
      if (options.some((option) => option.id === candidateId)) return options;
      // Only read the exact assigned candidate when the complete option page
      // did not already include it (P8-T017: no unconditional duplicate query).
      const assigned = await service.listOwnerCandidates(
        projectId,
        { spaceId, kind, candidateId },
        signal,
      );
      return [...options, ...assigned];
    };
    void Promise.all([load("team", ownerTeamId), load("user", ownerUserId)])
      .then(([team, user]) => {
        if (!signal.aborted) setState({ team, user });
      })
      .catch((error: unknown) => {
        if (!signal.aborted)
          setState({ error: spaceFormFailure(error).message });
      });
    return () => controller.abort();
  }, [
    service,
    projectId,
    spaceId,
    ownerTeamId,
    ownerUserId,
    canList,
    retry,
    refresh,
  ]);

  return (
    <div className="space-y-3">
      {canList && state.error && (
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <p role="alert" className="text-destructive-surface-foreground">
            无法读取维护候选。{state.error}
          </p>
          <Button
            variant="outline"
            size="sm"
            type="button"
            onClick={() => setRetry((previous) => previous + 1)}
          >
            重试候选
          </Button>
        </div>
      )}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        {(
          [
            [
              "team",
              "ownerTeamId",
              "负责团队",
              "负责团队已不可用",
              space?.ownerTeam,
            ],
            [
              "user",
              "ownerUserId",
              "空间负责人",
              "负责人已不可用",
              space?.ownerName,
            ],
          ] as const
        ).map(([kind, key, label, unavailable, fixtureLabel]) => {
          const candidates = canList ? state[kind] : undefined;
          const selected = value[key];
          const missing =
            selected &&
            candidates &&
            !candidates.some((candidate) => candidate.id === selected);
          return (
            <div key={kind} className="space-y-1.5">
              <Label htmlFor={id + kind}>{label}</Label>
              {canList ? (
                <SelectControl
                  id={id + kind}
                  aria-invalid={!!fields?.[key]}
                  aria-describedby={
                    fields?.[key] ? id + kind + "-error" : undefined
                  }
                  value={selected ?? ""}
                  disabled={disabled || !candidates}
                  onChange={(next) =>
                    onChange({ ...value, [key]: next || null })
                  }
                  options={[
                    { value: "", label: fixtureLabel ?? "未指定" },
                    ...(selected && (!candidates || missing)
                      ? [
                          {
                            value: selected,
                            label: missing
                              ? unavailable
                              : state.error
                                ? "暂时无法确认"
                                : "正在确认…",
                            disabled: true,
                          },
                        ]
                      : []),
                    ...(candidates ?? []).map(({ id, name }) => ({
                      value: id,
                      label: name,
                    })),
                  ]}
                />
              ) : (
                <Input
                  id={id + kind}
                  readOnly
                  className="w-full"
                  value={fixtureLabel ?? (selected ? "已指定" : "未指定")}
                />
              )}
              <SpaceFieldError
                id={id + kind + "-error"}
                message={fields?.[key]}
              />
            </div>
          );
        })}
      </div>
      {canList && !state.team && !state.error && (
        <p role="status" className="text-muted-foreground text-xs">
          正在读取维护候选…
        </p>
      )}
    </div>
  );
}

interface SpaceCoverFieldProps extends FieldsProps {
  projectId: string;
  assetService?: AssetService;
  demo?: boolean;
}

export function SpaceCoverField({
  projectId,
  assetService,
  demo = false,
  value,
  onChange,
  disabled,
  fields,
}: SpaceCoverFieldProps) {
  const id = useId();
  const [pickerOpen, setPickerOpen] = useState(false);
  const [pickedName, setPickedName] = useState<string | null>(null);
  const [resolved, setResolved] = useState<{
    meta: BoundAssetMeta | null;
    missing: boolean;
  }>({ meta: null, missing: false });

  const assetId = value.coverImageAssetId ?? null;
  const displayName =
    resolved.meta && resolved.meta.assetId === assetId
      ? resolved.meta.name
      : pickedName || (assetId ? `素材 ${assetId}` : null);

  return (
    <div className="space-y-1.5">
      <Label htmlFor={id}>空间封面（可选）</Label>
      <div
        className="flex flex-wrap items-center gap-3 rounded-lg border border-border bg-muted/25 p-3"
        data-testid="space-cover-field"
      >
        <div className="flex h-20 w-24 shrink-0 items-center justify-center overflow-hidden rounded-md border border-border bg-surface p-1">
          {assetId ? (
            <BoundAssetPreview
              assetId={assetId}
              assetService={assetService}
              demo={demo}
              variant="thumbnail"
              alt="空间封面预览"
              imageClassName="h-full w-full object-contain"
              iconSize={20}
              onResolved={(meta, missing) => setResolved({ meta, missing })}
              fallback={
                <Icon
                  name={resolved.missing ? "warning" : "image"}
                  size={20}
                  className={
                    resolved.missing
                      ? "text-warning-surface-foreground"
                      : "text-muted-foreground"
                  }
                />
              }
            />
          ) : (
            <Icon name="image" size={20} className="text-muted-foreground" />
          )}
        </div>
        <div className="min-w-0 flex-1 space-y-0.5">
          <p className="truncate text-xs font-medium text-foreground">
            {assetId
              ? resolved.missing
                ? "原封面素材不可用，请更换或清除"
                : displayName
              : "未设置空间封面"}
          </p>
          <p className="text-[11px] text-muted-foreground">
            用于在网格视图展示知识空间封面，并可被 EPUB / PDF 导出封面默认继承。
          </p>
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-1.5">
          <Button
            id={id}
            type="button"
            variant="outline"
            size="sm"
            disabled={disabled}
            data-testid="space-cover-pick-btn"
            onClick={() => setPickerOpen(true)}
          >
            {assetId ? "更换封面" : "选择封面"}
          </Button>
          {assetId && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={disabled}
              data-testid="space-cover-clear-btn"
              onClick={() => {
                setPickedName(null);
                onChange({ ...value, coverImageAssetId: null });
              }}
            >
              清除
            </Button>
          )}
        </div>
      </div>
      <SpaceFieldError message={fields?.coverImageAssetId} />
      {pickerOpen && (
        <AssetPickerModal
          projectId={projectId}
          assetService={assetService}
          mode="image"
          hideAltText
          title="选择知识空间封面"
          confirmLabel="设为空间封面"
          initialAssetId={assetId ?? undefined}
          demo={demo}
          onSelect={(result) => {
            setPickedName(result.assetName);
            onChange({ ...value, coverImageAssetId: result.assetId });
            setPickerOpen(false);
          }}
          onClose={() => setPickerOpen(false)}
        />
      )}
    </div>
  );
}
