import { randomId } from "../../utils/randomId.ts";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Tagged } from "../../services/editorService.ts";
import {
  type Site,
  type SiteSource,
  type SiteSourceResolution,
} from "../../services/siteService.ts";
import { type CoreFaqCategory } from "../../services/faqService.ts";
import { viewErrorFrom } from "../common/listStates.ts";
import { type CoreApiDefinition } from "../../services/apiDefinitionService.ts";
import { useConsoleServices } from "../../services/consoleServices.ts";
import {
  SOURCE_KINDS,
  flattenSpaceTreeOptions,
  sourceRowSummary,
  funnelRows,
  sourcesEqual,
  type SpaceSubtreeOption,
} from "./siteSources.ts";
import {
  Button,
  Input,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@docfabric/ui";
import {
  AsyncState,
  DataTable,
  Section,
  StatusBadge,
  TableRowActions,
  formatTruncatedId,
  type DataTableColumn,
} from "../patterns/index.ts";
import { SelectControl } from "../patterns/SelectControl.tsx";
import { AuxiliaryNotice } from "../common/AuxiliaryNotice.tsx";
import { optionalLoadFailure } from "../../utils/optionalLoad.ts";

type Row = {
  rowId: string;
  kind: SiteSource["kind"];
  label: string;
  spaceId: string;
  rootNodeId: string | null;
  categoryId: string | null;
  apiDefinitionId: string | null;
};

const faqCategoryKinds = new Set<SiteSource["kind"]>(["faq_category"]);

const sourceRows = (list: SiteSource[]): Row[] =>
  list.map((s, index) => ({
    rowId: `source-${index}-${s.kind}`,
    kind: s.kind,
    label: s.label,
    spaceId: s.spaceId ?? "",
    rootNodeId: s.rootNodeId ?? null,
    categoryId: s.categoryId ?? null,
    apiDefinitionId: s.apiDefinitionId ?? null,
  }));

const getSourceRowKey = (row: Row) => row.rowId;

/** Draft content sources (ADR-021): configuration plus a read-only resolution
 * preview. Saving never touches the current Publication or source content. */
export function SiteSourcesTab({
  projectId,
  site,
}: {
  projectId: string;
  site: Tagged<Site>;
}) {
  const {
    site: client,
    faq: faqClient,
    apiDefinition: apiClient,
  } = useConsoleServices();
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<Error | null>(null);
  const [message, setMessage] = useState("");
  const [auxError, setAuxError] = useState<string | null>(null);
  const [rows, setRows] = useState<Row[]>([]);
  const [saved, setSaved] = useState<SiteSource[]>([]);
  const [etag, setEtag] = useState("");
  const [resolution, setResolution] = useState<SiteSourceResolution | null>(
    null,
  );
  const [spaces, setSpaces] = useState<
    { id: string; name: string; lifecycle: string }[]
  >([]);
  const [treeOptions, setTreeOptions] = useState<
    Record<string, SpaceSubtreeOption[]>
  >({});
  const [faqCategories, setFaqCategories] = useState<CoreFaqCategory[]>([]);
  const [apiDefinitions, setApiDefinitions] = useState<CoreApiDefinition[]>([]);
  const seq = useRef(0);
  const load = useCallback(async () => {
    const n = ++seq.current;
    setLoading(true);
    setError(null);
    setAuxError(null);
    const auxiliaryFailures: string[] = [];
    try {
      const [savedSources, preview, spaceList, categoryList, definitionList] =
        await Promise.all([
          client.sources(site.value.siteId),
          client.resolution(site.value.siteId),
          client.spaces(projectId),
          faqClient
            .listFaqCategories(projectId, { includeArchived: true })
            .catch((failure: unknown) => {
              const message = optionalLoadFailure(failure, "FAQ 分类");
              if (message) auxiliaryFailures.push(message);
              return [];
            }),
          // Cursor-complete: every API definition remains selectable as a
          // source, regardless of the first-page window (P8-T017).
          (async () => {
            const items = [];
            let cursor: string | undefined;
            try {
              do {
                const page = await apiClient.listApiDefinitions(projectId, {
                  lifecycle: "all",
                  limit: 100,
                  cursor,
                });
                items.push(...page.items);
                if (!page.nextCursor || page.nextCursor === cursor) break;
                cursor = page.nextCursor;
              } while (cursor);
            } catch (failure) {
              const message = optionalLoadFailure(failure, "API 定义目录");
              if (message) auxiliaryFailures.push(message);
              return [];
            }
            return items;
          })(),
        ]);
      const needed = new Set(
        savedSources.value.sources.flatMap((s) =>
          s.kind !== "faq_category" && s.spaceId ? [s.spaceId] : [],
        ),
      );
      const perSpace = await Promise.all(
        [...needed].map(async (id) => {
          try {
            return [id, await client.spaceTree(id)] as const;
          } catch (failure) {
            const message = optionalLoadFailure(failure, "空间目录树");
            if (message) auxiliaryFailures.push(message);
            return [id, null] as const;
          }
        }),
      );
      if (n !== seq.current) return;
      setAuxError(
        auxiliaryFailures.length > 0 ? auxiliaryFailures.join("；") : null,
      );
      setSaved(savedSources.value.sources);
      setRows(sourceRows(savedSources.value.sources));
      setEtag(savedSources.etag);
      setResolution(preview.value);
      setSpaces(
        spaceList.map((s) => ({
          id: s.spaceId,
          name: s.name,
          lifecycle: s.lifecycle,
        })),
      );
      setFaqCategories(categoryList);
      setApiDefinitions(definitionList);
      setTreeOptions(
        Object.fromEntries(
          perSpace.map(([id, tree]) => [
            id,
            tree ? flattenSpaceTreeOptions(tree.nodes) : [],
          ]),
        ),
      );
    } catch (e) {
      if (n === seq.current)
        setError(e instanceof Error ? e : new Error("加载失败"));
    } finally {
      if (n === seq.current) setLoading(false);
    }
  }, [client, faqClient, apiClient, projectId, site.value.siteId]);
  useEffect(() => {
    void load();
    return () => {
      seq.current++;
    };
  }, [load]);
  const spaceName = useCallback(
    (id: string) => spaces.find((s) => s.id === id)?.name,
    [spaces],
  );
  const patch = (index: number, next: Partial<Row>) =>
    setRows((list) =>
      list.map((r, i) => (i === index ? { ...r, ...next } : r)),
    );
  const onSpaceChange = (index: number, spaceId: string) => {
    patch(index, { spaceId, rootNodeId: null });
    ensureSpaceTree(spaceId);
  };
  const ensureSpaceTree = (spaceId: string) => {
    if (spaceId && !treeOptions[spaceId])
      void client
        .spaceTree(spaceId)
        .then((tree) =>
          setTreeOptions((map) => ({
            ...map,
            [spaceId]: flattenSpaceTreeOptions(tree.nodes),
          })),
        )
        .catch((failure: unknown) => {
          setAuxError(
            optionalLoadFailure(failure, "所选空间目录树") ??
              "所选空间目录树暂不可用。",
          );
        });
  };
  const payload = (list: Row[]): SiteSource[] =>
    list.map((r) => {
      if (r.kind === "api_definition") {
        return {
          kind: "api_definition",
          label: r.label,
          spaceId: null,
          rootNodeId: null,
          categoryId: null,
          apiDefinitionId: r.apiDefinitionId,
        };
      }
      return faqCategoryKinds.has(r.kind)
        ? {
            kind: "faq_category",
            label: r.label,
            spaceId: null,
            rootNodeId: null,
            categoryId: r.categoryId,
          }
        : {
            kind: r.kind,
            label: r.label,
            spaceId: r.spaceId,
            rootNodeId: r.rootNodeId,
          };
    });

  const dirty = useMemo(
    () => !sourcesEqual(payload(rows), saved),
    [rows, saved],
  );
  const patchRef = useRef(patch);
  patchRef.current = patch;
  const onSpaceChangeRef = useRef(onSpaceChange);
  onSpaceChangeRef.current = onSpaceChange;
  const ensureSpaceTreeRef = useRef(ensureSpaceTree);
  ensureSpaceTreeRef.current = ensureSpaceTree;
  const rowsRef = useRef(rows);
  rowsRef.current = rows;
  const resolutionRef = useRef(resolution);
  resolutionRef.current = resolution;
  const columns: readonly DataTableColumn<Row>[] = useMemo<
    readonly DataTableColumn<Row>[]
  >(
    () => [
      {
        id: "label",
        header: "来源名称",
        cell: (row) => {
          const index = rowsRef.current.indexOf(row);
          return (
            <>
              <label className="sr-only" htmlFor={`source-label-${index}`}>
                来源名称
              </label>
              <Input
                id={`source-label-${index}`}
                aria-label="来源名称"
                className="w-40"
                size="sm"
                value={row.label}
                disabled={busy}
                onChange={(e) =>
                  patchRef.current(rowsRef.current.indexOf(row), {
                    label: e.target.value,
                  })
                }
              />
            </>
          );
        },
      },
      {
        id: "kind",
        header: "类型",
        cell: (row) => {
          const index = rowsRef.current.indexOf(row);
          const kind = row.kind;
          return (
            <>
              <label className="sr-only" htmlFor={`source-kind-${index}`}>
                类型
              </label>
              <SelectControl
                id={`source-kind-${index}`}
                aria-label="类型"
                className="w-36"
                size="sm"
                value={kind}
                disabled={busy}
                onChange={(nextKind) => {
                  const next = nextKind as SiteSource["kind"];
                  if (next === "subtree")
                    ensureSpaceTreeRef.current(row.spaceId);
                  if (next === "api_definition") {
                    const chosen =
                      apiDefinitions.find(
                        (d) => d.apiDefinitionId === row.apiDefinitionId,
                      ) ?? apiDefinitions[0];
                    patchRef.current(index, {
                      kind: next,
                      label: chosen?.name ?? row.label,
                      spaceId: "",
                      rootNodeId: null,
                      categoryId: null,
                      apiDefinitionId: chosen?.apiDefinitionId ?? null,
                    });
                    return;
                  }
                  if (next === "faq_category") {
                    patchRef.current(index, {
                      kind: next,
                      label:
                        faqCategories.find(
                          (c) => c.categoryId === row.categoryId,
                        )?.name ?? row.label,
                      spaceId: "",
                      rootNodeId: null,
                      categoryId:
                        row.categoryId ?? faqCategories[0]?.categoryId ?? null,
                    });
                    return;
                  }
                  const targetSpaceId = row.spaceId || spaces[0]?.id || "";
                  if (next === "subtree")
                    ensureSpaceTreeRef.current(targetSpaceId);
                  patchRef.current(index, {
                    kind: next,
                    spaceId: targetSpaceId,
                    rootNodeId: next === "space" ? null : row.rootNodeId,
                    categoryId: null,
                    apiDefinitionId: null,
                  });
                }}
                options={SOURCE_KINDS.map((k) => ({
                  value: k.kind,
                  label: k.label,
                }))}
              />
            </>
          );
        },
      },
      {
        id: "scope",
        header: "范围",
        cell: (row) => {
          const index = rowsRef.current.indexOf(row);
          if (row.kind === "api_definition")
            return (
              <div className="min-w-44 space-y-1">
                <label className="sr-only" htmlFor={`source-api-${index}`}>
                  API 定义
                </label>
                <SelectControl
                  id={`source-api-${index}`}
                  aria-label="API 定义"
                  size="sm"
                  value={row.apiDefinitionId ?? ""}
                  disabled={busy}
                  onChange={(val) => {
                    const selected = apiDefinitions.find(
                      (d) => d.apiDefinitionId === val,
                    );
                    patchRef.current(index, {
                      apiDefinitionId: val || null,
                      label: selected?.name ?? row.label,
                    });
                  }}
                  options={[
                    { value: "", label: "选择 API 定义…" },
                    ...apiDefinitions.map((d) => ({
                      value: d.apiDefinitionId,
                      label: `${d.name}${d.lifecycle === "archived" ? "（已归档）" : ""}`,
                    })),
                  ]}
                />
                <p className="text-xs text-muted-foreground">
                  项目级独立来源；固定最新可发布修订。
                </p>
              </div>
            );
          if (row.kind === "faq_category")
            return (
              <div className="min-w-44 space-y-1">
                <label className="sr-only" htmlFor={`source-category-${index}`}>
                  FAQ 分类
                </label>
                <SelectControl
                  id={`source-category-${index}`}
                  aria-label="FAQ 分类"
                  size="sm"
                  value={row.categoryId ?? ""}
                  disabled={busy}
                  onChange={(val) => {
                    const selected = faqCategories.find(
                      (c) => c.categoryId === val,
                    );
                    patchRef.current(index, {
                      categoryId: val || null,
                      label: selected?.name ?? row.label,
                    });
                  }}
                  options={[
                    { value: "", label: "选择 FAQ 分类…" },
                    ...faqCategories.map((c) => ({
                      value: c.categoryId,
                      label: `${c.name}${c.lifecycle === "archived" ? "（已归档）" : ""}`,
                    })),
                  ]}
                />
                <p className="text-xs text-muted-foreground">
                  独立 FAQ 分类来源；不写入 Space 来源。
                </p>
              </div>
            );
          return (
            <div className="min-w-44 space-y-1">
              <label className="sr-only" htmlFor={`source-space-${index}`}>
                空间
              </label>
              <SelectControl
                id={`source-space-${index}`}
                aria-label="空间"
                size="sm"
                value={row.spaceId}
                disabled={busy}
                placeholder="暂无空间"
                onChange={(val) => onSpaceChangeRef.current(index, val)}
                options={spaces.map((s) => ({
                  value: s.id,
                  label: `${s.name}${s.lifecycle === "archived" ? "（已归档）" : ""}`,
                }))}
              />
              {row.kind === "subtree" && (
                <>
                  <label
                    className="sr-only"
                    htmlFor={`source-subtree-${index}`}
                  >
                    子树根节点
                  </label>
                  <SelectControl
                    id={`source-subtree-${index}`}
                    aria-label="子树根节点"
                    size="sm"
                    value={row.rootNodeId ?? ""}
                    disabled={busy}
                    onChange={(val) =>
                      patchRef.current(index, {
                        rootNodeId: val || null,
                      })
                    }
                    options={[
                      { value: "", label: "选择子树根节点…" },
                      ...(treeOptions[row.spaceId] ?? []).map((opt) => ({
                        value: opt.id,
                        label: opt.displayLabel,
                      })),
                    ]}
                  />
                </>
              )}
            </div>
          );
        },
      },
      {
        id: "resolution",
        header: "本次草稿解析结果",
        cell: (row) => {
          const resolved =
            resolutionRef.current?.sources[rowsRef.current.indexOf(row)];
          return (
            <span className="text-secondary-foreground">
              {resolved ? sourceRowSummary(resolved) : "保存后更新"}
            </span>
          );
        },
      },
      {
        id: "actions",
        header: "操作",
        align: "right",
        cell: (row) => {
          return (
            <TableRowActions
              inlineActions={[
                {
                  id: "remove",
                  label: "移除",
                  tone: "destructive",
                  disabled: busy,
                  onClick: () => {
                    const index = rowsRef.current.indexOf(row);
                    setRows((list) => list.filter((_, j) => j !== index));
                  },
                },
              ]}
            />
          );
        },
      },
    ],
    [apiDefinitions, busy, faqCategories, spaces, treeOptions],
  );
  const conflict =
    (error as (Error & { status?: number }) | null)?.status === 412;
  const status = (error as (Error & { status?: number }) | null)?.status;
  if (loading)
    return (
      <AsyncState
        state="loading"
        variant="compact"
        loadingLabel="正在加载内容来源…"
      />
    );
  if (status === 403)
    return (
      <AsyncState
        state="error"
        variant="compact"
        error={viewErrorFrom(error ?? new Error("无权"))}
        title="无权查看内容来源"
        primaryAction={{ label: "重试加载", onClick: () => void load() }}
      />
    );
  if (!resolution)
    return (
      <AsyncState
        state="error"
        variant="compact"
        error={viewErrorFrom(error ?? new Error("加载失败"))}
        title="无法加载内容来源"
        primaryAction={{ label: "重试加载", onClick: () => void load() }}
      />
    );
  const save = () =>
    (async () => {
      setBusy(true);
      setError(null);
      setMessage("");
      try {
        const result = await client.replaceSources(
          site.value.siteId,
          payload(rows),
          etag,
        );
        const preview = await client.resolution(site.value.siteId);
        setEtag(result.etag);
        setSaved(result.value.sources);
        setRows(sourceRows(result.value.sources));
        setResolution(preview.value);
        setMessage("内容来源已保存到站点草稿；当前发布版本保持不变。");
      } catch (e) {
        setError(e instanceof Error ? e : new Error("保存失败"));
      } finally {
        setBusy(false);
      }
    })();
  const addSource = () =>
    setRows((list) => [
      ...list,
      spaces.length > 0
        ? {
            rowId: `source-${randomId()}`,
            kind: "space",
            label: spaces[0]?.name ?? "来源",
            spaceId: spaces[0]?.id ?? "",
            rootNodeId: null,
            categoryId: null,
            apiDefinitionId: null,
          }
        : {
            rowId: `source-${randomId()}`,
            kind: "api_definition",
            label: apiDefinitions[0]?.name ?? "API 定义",
            spaceId: "",
            rootNodeId: null,
            categoryId: null,
            apiDefinitionId: apiDefinitions[0]?.apiDefinitionId ?? null,
          },
    ]);
  const resolutionRows = funnelRows(resolution);
  return (
    <div className="space-y-3.5">
      {message && (
        <div
          role="status"
          className="rounded-xl border border-success-border bg-success-surface px-4 py-2.5 text-[13px] text-success-surface-foreground"
        >
          {message}
        </div>
      )}
      {auxError && (
        <AuxiliaryNotice message={auxError} onRetry={() => void load()} />
      )}
      {error && !conflict && (
        <div
          role="alert"
          className="rounded-xl border border-destructive-border bg-destructive-surface px-4 py-2.5 text-[13px] text-destructive-surface-foreground"
        >
          {(error as Error & { status?: number }).status === 409
            ? "项目或站点已归档，来源配置已冻结；读取仍可用。"
            : (error as Error).message}
        </div>
      )}
      {conflict && (
        <div
          role="alert"
          className="flex flex-wrap items-center gap-3 rounded-xl border border-warning-border bg-warning-surface px-4 py-2.5 text-[13px] text-warning-surface-foreground"
        >
          <span className="min-w-0 flex-1">
            服务器上的来源配置已变化，本地输入已保留。请先重新加载核对，再保存。
          </span>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={busy}
            onClick={() => void load()}
          >
            重新加载
          </Button>
        </div>
      )}
      <Section
        id="site-sources-heading"
        title="内容来源"
        description="来源配置属于站点草稿。解析预览按当前状态重算：同实体跨来源去重，归档 Space / FAQ 分类 / API 定义默认排除并提示；FAQ 分类与 API 定义是独立来源，不进入 Space 文档池、不复制内容。解析只消费精确已批准修订或精确 API 修订，不修改源内容、不发布。"
        actions={
          <>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={
                busy ||
                (spaces.length === 0 && apiDefinitions.length === 0) ||
                rows.length >= 20
              }
              onClick={addSource}
            >
              ＋ 添加内容来源
            </Button>
            <Button
              type="button"
              size="sm"
              disabled={busy || (!dirty && etag !== "")}
              onClick={() => void save()}
            >
              保存来源草稿
            </Button>
          </>
        }
      >
        <DataTable
          ariaLabel="站点内容来源"
          columns={columns}
          rows={rows}
          getRowKey={getSourceRowKey}
          minWidthClassName="min-w-[720px]"
          emptyTitle="尚未配置内容来源"
          emptyDescription="添加知识空间、目录子树、FAQ 分类或 API 定义后可查看解析预览。"
        />
        <p className="mt-3 text-xs text-muted-foreground">
          API 定义是项目级独立来源：不进入 Space
          文档池、不复制内容；解析固定其最新可发布修订，归档或最新修订无效时不会回退到旧修订。
        </p>
      </Section>
      <Section
        title="本次草稿解析预览"
        description="统计随当前内容状态重算，属于草稿；发布需后续构建并显式激活。"
      >
        <div className="flex flex-wrap items-center gap-3 text-sm">
          <StatusBadge tone="neutral">
            原始引用 {resolution.rawReferences}
          </StatusBadge>
          <span aria-hidden="true">→</span>
          <StatusBadge tone="neutral">
            去重后的候选 {resolution.dedupedCandidates}
          </StatusBadge>
          <span aria-hidden="true">→</span>
          <StatusBadge tone="accent">按语言统计可用与排除（下表）</StatusBadge>
        </div>
        {resolution.archivedSpaces.length > 0 && (
          <div
            role="status"
            className="mt-3 rounded-xl border border-warning-border bg-warning-surface px-3 py-2 text-sm text-warning-surface-foreground"
          >
            已归档知识空间默认从解析排除：
            {resolution.archivedSpaces
              .map((id) => spaceName(id) ?? formatTruncatedId(id))
              .join("、")}
          </div>
        )}
        {resolution.faq && (
          <div className="mt-4 rounded-xl border border-border p-4">
            <div className="flex flex-wrap items-center gap-2 text-sm">
              <span className="font-medium text-foreground">FAQ 草稿解析</span>
              <StatusBadge tone="neutral">
                原始引用 {resolution.faq.rawReferences}
              </StatusBadge>
              <StatusBadge tone="neutral">
                去重后 {resolution.faq.dedupedCandidates}
              </StatusBadge>
              <StatusBadge tone="success">
                可用 {resolution.faq.visible}
              </StatusBadge>
              <StatusBadge tone="warning">
                显式回退 {resolution.faq.fallback}
              </StatusBadge>
              <StatusBadge tone="danger">
                隐藏 {resolution.faq.hidden}
              </StatusBadge>
            </div>
            <p className="mt-2 text-xs text-muted-foreground">
              尚无已批准修订 {resolution.faq.hiddenNoApprovedRevision}
              、缺失目标语言
              {resolution.faq.hiddenMissingLocale}、归档变体
              {resolution.faq.excludedArchivedVariant}。FAQ 与 Space
              文档池分别计数，不合并为 Document 候选。
            </p>
            {resolution.faq.archivedCategories.length > 0 && (
              <div
                role="status"
                className="mt-2 rounded-xl border border-warning-border bg-warning-surface px-3 py-2 text-sm text-warning-surface-foreground"
              >
                已归档 FAQ 分类默认从解析排除：
                {resolution.faq.archivedCategories
                  .map(
                    (id) =>
                      faqCategories.find((c) => c.categoryId === id)?.name ??
                      formatTruncatedId(id),
                  )
                  .join("、")}
              </div>
            )}
          </div>
        )}
        {resolution.apis && (
          <div className="mt-4 rounded-xl border border-border p-4">
            <div className="flex flex-wrap items-center gap-2 text-sm">
              <span className="font-medium text-foreground">API 草稿解析</span>
              <StatusBadge tone="neutral">
                选中的定义 {resolution.apis.definitions}
              </StatusBadge>
              <StatusBadge tone="success">
                可发布 {resolution.apis.candidates}
              </StatusBadge>
              <StatusBadge tone="warning">
                固定条目 {resolution.apis.publishedRevisions}
              </StatusBadge>
            </div>
            <p className="mt-2 text-xs text-muted-foreground">
              无可用修订 {resolution.apis.noUsableRevision}（缺少修订
              {resolution.apis.excludedMissingRevision}、最新修订无效
              {resolution.apis.excludedInvalidRevision}
              ）。最新修订无效时不回退旧修订。
            </p>
            {resolution.apis.archivedDefinitions.length > 0 && (
              <div
                role="status"
                className="mt-2 rounded-xl border border-warning-border bg-warning-surface px-3 py-2 text-sm text-warning-surface-foreground"
              >
                已归档 API 定义默认从解析排除：
                {resolution.apis.archivedDefinitions
                  .map(
                    (id) =>
                      apiDefinitions.find((d) => d.apiDefinitionId === id)
                        ?.name ?? formatTruncatedId(id),
                  )
                  .join("、")}
              </div>
            )}
          </div>
        )}
        {resolutionRows.length > 0 && (
          <div
            role="region"
            aria-label="按语言解析统计"
            tabIndex={0}
            className="mt-4 overflow-x-auto focus-visible:outline-2 focus-visible:outline-ring focus-visible:outline-offset-[-2px]"
          >
            <Table className="min-w-[760px]">
              <TableHeader>
                <TableRow className="hover:bg-transparent">
                  {[
                    "目标语言",
                    "可用",
                    "其中显式回退",
                    "缺失目标语言（隐藏）",
                    "尚无已批准修订",
                    "已归档变体",
                  ].map((head) => (
                    <TableHead key={head}>{head}</TableHead>
                  ))}
                </TableRow>
              </TableHeader>
              <TableBody>
                {resolutionRows.map((row) => (
                  <TableRow key={row.target}>
                    <TableCell className="font-medium text-foreground">
                      {row.target}
                    </TableCell>
                    <TableCell>{row.usable}</TableCell>
                    <TableCell>
                      {row.fallback > 0 ? (
                        <StatusBadge tone="warning">
                          {row.fallback}（标注未翻译）
                        </StatusBadge>
                      ) : (
                        row.fallback
                      )}
                    </TableCell>
                    <TableCell>{row.hiddenMissingLocale}</TableCell>
                    <TableCell>{row.hiddenNoApprovedRevision}</TableCell>
                    <TableCell>{row.excludedArchivedVariant}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        )}
        <div className="mt-3 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
          <span>
            {resolution.missingLocalePolicy === "hide"
              ? "缺失策略：默认告警并隐藏缺失目标语言的已批准变体。"
              : "缺失策略：显式回退展示默认语言，并始终标注未翻译提示。"}
          </span>
        </div>
        <div
          data-testid="site-non-kdoc-hint"
          role="note"
          className="mt-3 rounded-xl border border-border bg-muted/40 px-3.5 py-2.5 text-xs leading-relaxed text-muted-foreground"
        >
          {site.value.draft.includeNonKdocFiles !== false ? (
            <span>
              <strong className="font-medium text-foreground">
                已开启「包含非 KDoc 文件」：
              </strong>
              生成快照并构建时，来源中已批准的上传文件与画板将一并冻结到发布包中（不含未批准草稿；无语言版本的跨语言文件与画板会在各目标语言中可见）。单个文件上限
              100 MiB，总大小受发布包上限约束；如需关闭，请前往「设置 →
              站点草稿设置」。
            </span>
          ) : (
            <span>
              <strong className="font-medium text-foreground">
                已关闭「包含非 KDoc 文件」：
              </strong>
              本次构建仅包含 KDoc
              文档，已批准的上传文件与画板不会出现在站点导航与页面中，指向这些文件的文档链接将降级为纯文本。如需开启，请前往「设置
              → 站点草稿设置」。
            </span>
          )}
        </div>
      </Section>
    </div>
  );
}
