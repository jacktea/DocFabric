import type { DocumentPropertiesPanelProps as PanelProps } from "./DocumentPropertiesPanel.tsx";
import {
  contentSlugHint,
  maxContentSlugLength,
} from "../../../services/contentSlug.ts";
import { Button } from "@docfabric/ui/components/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@docfabric/ui/components/select";
import { Input } from "@docfabric/ui/components/input";
import { DatePicker } from "@docfabric/ui/components/date-picker";
import { buildDisambiguatedLabels } from "../../patterns/patternHelpers.ts";

export function DocumentGovernanceSection({ props }: { props: PanelProps }) {
  const { previewMode, s } = props;
  const { members, membersState, setMembersAttempt } = props.members;
  const {
    govBusy,
    govError,
    govExpirationDate,
    govOwner,
    govReviewDate,
    govSaved,
    govSlug,
    governance,
    governanceDirty,
    governanceFieldsId,
    saveGovernance,
    setGovError,
    setGovExpirationDate,
    setGovOwner,
    setGovReviewDate,
    setGovSaved,
    setGovSlug,
  } = props.governance;
  return (
    <>
      {/* SECTION 4: 治理与复审（P8-T001） */}
      <div className="h-px bg-border mb-6" />
      <div className="space-y-3 mb-6 text-xs" aria-label="治理与复审">
        <div className="flex items-start justify-between gap-2">
          <span className="editor-properties-label">治理与复审</span>
          <div className="flex flex-wrap justify-end gap-1">
            {governance.needsReview && (
              <span className="inline-flex items-center rounded-full border border-warning-border bg-warning-surface px-2 py-0.5 text-[11px] font-medium text-warning-surface-foreground">
                需复核
              </span>
            )}
            {governance.expired && (
              <span className="inline-flex items-center rounded-full border border-destructive-border bg-destructive-surface px-2 py-0.5 text-[11px] font-medium text-destructive-surface-foreground">
                已过期
              </span>
            )}
            {governance.ownerUserId === null && (
              <span className="inline-flex items-center rounded-full border border-border bg-muted px-2 py-0.5 text-[11px] font-medium text-muted-foreground">
                未指派负责人
              </span>
            )}
            {!governance.needsReview &&
              !governance.expired &&
              governance.ownerUserId !== null && (
                <span className="inline-flex items-center rounded-full border border-success-border bg-success-surface px-2 py-0.5 text-[11px] font-medium text-success-surface-foreground">
                  无需复审
                </span>
              )}
          </div>
        </div>
        <p className="text-xs leading-relaxed text-muted-foreground">
          健康标记只描述潜在风险，不改变编校状态、Revision 或当前线上
          Publication，也不会自动下线。判定使用服务端 UTC 日历日
          {governance.evaluatedOn}。
        </p>
        <div className="space-y-1">
          <label
            className="block font-medium text-muted-foreground"
            htmlFor={`${governanceFieldsId}-owner`}
          >
            文档负责人
          </label>
          <Select
            value={govOwner ?? "__none"}
            disabled={!s.writable || govBusy || previewMode}
            onValueChange={(value) => {
              setGovOwner(value === "__none" ? null : value);
              setGovSaved("");
            }}
          >
            <SelectTrigger
              id={`${governanceFieldsId}-owner`}
              aria-label="文档负责人"
              className="w-full bg-surface text-xs"
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="__none">未指派负责人</SelectItem>
              {(() => {
                const labels = buildDisambiguatedLabels(
                  members.map((m) => ({
                    id: m.userId,
                    label: m.displayName,
                  })),
                );
                return members.map((member) => (
                  <SelectItem key={member.userId} value={member.userId}>
                    {labels.get(member.userId) ?? member.displayName}
                  </SelectItem>
                ));
              })()}
              {govOwner !== null &&
                !members.some((member) => member.userId === govOwner) && (
                  <SelectItem value={govOwner}>
                    已移除成员（不在当前成员名册）
                  </SelectItem>
                )}
            </SelectContent>
          </Select>
          {membersState === "loading" && (
            <div role="status" className="text-xs text-muted-foreground">
              正在加载成员名册…
            </div>
          )}
          {membersState === "error" && (
            <div
              role="alert"
              className="flex items-center gap-2 text-xs text-destructive-surface-foreground"
            >
              成员名册加载失败，负责人选择不可用。
              <Button
                variant="ghost"
                size="xs"
                type="button"
                className="text-primary underline"
                onClick={() => setMembersAttempt((value) => value + 1)}
              >
                重试
              </Button>
            </div>
          )}
          {membersState === "ready" && members.length === 0 && (
            <div className="text-xs text-muted-foreground">
              当前项目暂无成员名册，仅可设为未指派。
            </div>
          )}
          <div className="text-xs text-muted-foreground">
            负责人元数据不授予任何权限
          </div>
        </div>
        <div className="grid grid-cols-2 gap-2">
          <div className="space-y-1">
            <label
              htmlFor={`${governanceFieldsId}-review-date`}
              className="block font-medium text-muted-foreground"
            >
              复审日期
            </label>
            <DatePicker
              id={`${governanceFieldsId}-review-date`}
              aria-label="复审日期"
              size="sm"
              allowClear
              useUtcToday
              disabled={!s.writable || govBusy || previewMode}
              value={govReviewDate}
              placeholder="选择日期"
              onChange={(value) => {
                setGovReviewDate(value);
                setGovSaved("");
              }}
            />
          </div>
          <div className="space-y-1">
            <label
              htmlFor={`${governanceFieldsId}-expiration-date`}
              className="block font-medium text-muted-foreground"
            >
              过期日期
            </label>
            <DatePicker
              id={`${governanceFieldsId}-expiration-date`}
              aria-label="过期日期"
              size="sm"
              allowClear
              useUtcToday
              disabled={!s.writable || govBusy || previewMode}
              value={govExpirationDate}
              placeholder="选择日期"
              onChange={(value) => {
                setGovExpirationDate(value);
                setGovSaved("");
              }}
            />
          </div>
        </div>
        <div className="text-xs text-muted-foreground">
          复审日当天起标记为需复核；过期日当天仍有效，次日起标记为已过期。
        </div>
        <div className="space-y-1">
          <label
            htmlFor={`${governanceFieldsId}-slug`}
            className="block font-medium text-muted-foreground"
          >
            文档 Slug
          </label>
          <Input
            id={`${governanceFieldsId}-slug`}
            aria-describedby={`${governanceFieldsId}-slug-hint`}
            value={govSlug}
            onChange={(event) => {
              setGovSlug(event.target.value);
              setGovSaved("");
            }}
            maxLength={maxContentSlugLength}
            disabled={!s.writable || govBusy || previewMode}
            placeholder="尚未设置"
            className="h-8"
          />
          <p
            id={`${governanceFieldsId}-slug-hint`}
            className="text-xs text-muted-foreground"
          >
            {contentSlugHint} 修改后用于新生成的站点路由。
          </p>
        </div>
        {govError && (
          <div
            role="alert"
            className="text-xs text-destructive-surface-foreground"
          >
            {govError}
          </div>
        )}
        {govSaved && (
          <div
            role="status"
            className="text-xs text-success-surface-foreground"
          >
            {govSaved}
          </div>
        )}
        {!s.writable && (
          <div className="text-xs text-muted-foreground">
            {s.snapshot.frozen
              ? "归档上下文下治理设置只读"
              : "当前账号没有编辑权限，治理设置只读"}
          </div>
        )}
        <div className="flex items-center gap-2">
          <Button
            variant="default"
            size="xs"
            type="button"
            disabled={!s.writable || !governanceDirty || govBusy || previewMode}
            onClick={() => void saveGovernance()}
          >
            {govBusy ? "保存中…" : "保存治理设置"}
          </Button>
          <Button
            variant="outline"
            size="xs"
            type="button"
            disabled={!s.writable || !governanceDirty || govBusy || previewMode}
            onClick={() => {
              setGovOwner(governance.ownerUserId);
              setGovReviewDate(governance.reviewDate ?? "");
              setGovExpirationDate(governance.expirationDate ?? "");
              setGovSlug(governance.slug ?? "");
              setGovError("");
              setGovSaved("");
            }}
          >
            撤销更改
          </Button>
        </div>
      </div>
    </>
  );
}
