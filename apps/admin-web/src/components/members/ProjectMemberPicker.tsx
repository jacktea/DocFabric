import { Alert, AlertDescription, Combobox } from "@docfabric/ui";
import type { CoreProjectMember } from "../../services/teamService.ts";
import {
  projectMemberOptions,
  type ReviewerCandidateOption,
  reviewerCandidateOptions,
} from "./memberDirectoryModel.ts";

export interface ProjectMemberPickerProps {
  members: readonly CoreProjectMember[];
  value: string;
  onChange: (userId: string) => void;
  state?: "loading" | "ready" | "error";
  error?: string;
  id?: string;
  placeholder?: string;
  searchPlaceholder?: string;
  emptyText?: string;
  allowClear?: boolean;
  clearLabel?: string;
  disabled?: boolean;
  "aria-label"?: string;
  "aria-describedby"?: string;
  "data-testid"?: string;
}

/**
 * Searchable Project member selector backed by the effective roster
 * (direct members + team-derived members). Shared with P2-T162.
 */
export function ProjectMemberPicker({
  members,
  value,
  onChange,
  state = "ready",
  error,
  id,
  placeholder = "选择项目成员…",
  searchPlaceholder = "搜索成员姓名或团队…",
  emptyText = "未找到匹配的项目成员",
  allowClear = false,
  clearLabel = "清除已选成员",
  disabled = false,
  "aria-label": ariaLabel,
  "aria-describedby": ariaDescribedBy,
  "data-testid": dataTestId,
}: ProjectMemberPickerProps) {
  const options = projectMemberOptions(members);
  return (
    <div className="space-y-1.5" data-testid={dataTestId}>
      <Combobox
        id={id}
        options={options}
        value={value}
        onValueChange={onChange}
        placeholder={placeholder}
        searchPlaceholder={searchPlaceholder}
        emptyText={emptyText}
        allowClear={allowClear}
        clearLabel={clearLabel}
        disabled={disabled}
        loading={state === "loading"}
        invalid={state === "error"}
        aria-label={ariaLabel}
        aria-describedby={ariaDescribedBy}
      />
      {state === "error" && (
        <Alert variant="destructive" role="alert">
          <AlertDescription className="text-xs">
            {error || "无法读取项目成员名单，请重试。"}
          </AlertDescription>
        </Alert>
      )}
      {state === "ready" && members.length === 0 && (
        <p className="text-xs text-muted-foreground">
          当前项目尚未读取到成员；请确认项目成员名单后重试。
        </p>
      )}
    </div>
  );
}

export interface ReviewerPickerProps {
  candidates: readonly ReviewerCandidateOption[];
  value: string;
  onChange: (userId: string) => void;
  loading?: boolean;
  error?: string;
  id?: string;
  placeholder?: string;
  searchPlaceholder?: string;
  emptyText?: string;
  allowClear?: boolean;
  clearLabel?: string;
  disabled?: boolean;
  "aria-label"?: string;
  "aria-describedby"?: string;
  "data-testid"?: string;
}

/**
 * Shared reviewer selector. P2-T161 feeds Project-level Reviewer/Administrator
 * candidates; P2-T162 feeds document-scoped reviewer candidates.
 */
export function ReviewerPicker({
  candidates,
  value,
  onChange,
  loading = false,
  error,
  id,
  placeholder = "选择审阅人（可选）…",
  searchPlaceholder = "搜索审阅人…",
  emptyText = "未找到具备审阅资格的成员",
  allowClear = true,
  clearLabel = "清除已选审阅人",
  disabled = false,
  "aria-label": ariaLabel,
  "aria-describedby": ariaDescribedBy,
  "data-testid": dataTestId,
}: ReviewerPickerProps) {
  return (
    <div className="space-y-1.5" data-testid={dataTestId}>
      <Combobox
        id={id}
        options={reviewerCandidateOptions(candidates)}
        value={value}
        onValueChange={onChange}
        placeholder={placeholder}
        searchPlaceholder={searchPlaceholder}
        emptyText={emptyText}
        allowClear={allowClear}
        clearLabel={clearLabel}
        disabled={disabled}
        loading={loading}
        invalid={Boolean(error)}
        aria-label={ariaLabel}
        aria-describedby={ariaDescribedBy}
      />
      {error && (
        <Alert variant="destructive" role="alert">
          <AlertDescription className="text-xs">{error}</AlertDescription>
        </Alert>
      )}
      {!loading && !error && candidates.length === 0 && (
        <p className="text-xs text-muted-foreground">
          当前没有可选的审阅人（需为项目审阅员或管理员）。
        </p>
      )}
    </div>
  );
}
