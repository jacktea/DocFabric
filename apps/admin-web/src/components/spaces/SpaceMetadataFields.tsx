import { useEffect, useId, useState } from "react";
import type { SpaceItem } from "../../types.ts";
import type {
  SpaceService,
  SpaceOwnerCandidate,
  UpdateSpaceInput,
} from "../../services/spaceService.ts";
import { UiSelect } from "../common/Select.tsx";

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

export function SpaceFieldError({ message }: { message?: string }) {
  return message ? (
    <p className="mt-1 text-xs text-rose-700">{message}</p>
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
    <div>
      <label className="block text-xs font-medium mb-1" htmlFor={id}>
        空间描述
      </label>
      <textarea
        id={id}
        rows={3}
        className="console-input w-full text-sm resize-y"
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
      <div>
        <label
          className="block text-xs font-medium mb-1"
          htmlFor={id + "-audience"}
        >
          默认受众分类
        </label>
        <UiSelect
          id={id + "-audience"}
          sizeVariant="md"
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
        <SpaceFieldError message={fields?.defaultAudience} />
      </div>
      <div>
        <label
          className="block text-xs font-medium mb-1"
          htmlFor={id + "-locale"}
        >
          默认主语言
        </label>
        <input
          id={id + "-locale"}
          className="console-input w-full text-sm"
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
          <p className="console-muted text-xs mt-1">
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
      const assigned = await service.listOwnerCandidates(
        projectId,
        { spaceId, kind, candidateId },
        signal,
      );
      return [
        ...options.filter((option) => option.id !== candidateId),
        ...assigned,
      ];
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
          <p role="alert" className="text-rose-700">
            无法读取维护候选。{state.error}
          </p>
          <button
            type="button"
            className="console-button"
            onClick={() => setRetry((previous) => previous + 1)}
          >
            重试候选
          </button>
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
            <div key={kind}>
              <label
                className="block text-xs font-medium mb-1"
                htmlFor={id + kind}
              >
                {label}
              </label>
              {canList ? (
                <UiSelect
                  id={id + kind}
                  sizeVariant="md"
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
                <input
                  id={id + kind}
                  readOnly
                  className="console-input w-full text-sm"
                  value={fixtureLabel ?? (selected ? "已指定" : "未指定")}
                />
              )}
              <SpaceFieldError message={fields?.[key]} />
            </div>
          );
        })}
      </div>
      {canList && !state.team && !state.error && (
        <p role="status" className="console-muted text-xs">
          正在读取维护候选…
        </p>
      )}
    </div>
  );
}
