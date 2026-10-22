// 共享视图状态纯逻辑（P2-T013）。
// 依据选定原型 6e31a1ecf5be41b091a4796604065458 的 C 四态列表与 E 拒绝态规范：
// 401 需要登录、403 不泄露资源路径/名称/计数、其余通用错误；互斥状态不同时显示。

/** 整页错误按 HTTP 语义分流的拒绝态类别。 */
export type ViewErrorKind = "auth_required" | "forbidden" | "generic";

/** 服务层错误按约定挂载可选 status 字段（EditorError / permissionHttpError 等）。 */
export function errorStatus(err: unknown): number | undefined {
  if (err && typeof err === "object" && "status" in err) {
    const status = (err as { status?: unknown }).status;
    if (typeof status === "number") return status;
  }
  return undefined;
}

export function errorMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  return String(err);
}

export function viewErrorKind(err: unknown): ViewErrorKind {
  const status = errorStatus(err);
  if (status === 401) return "auth_required";
  if (status === 403) return "forbidden";
  return "generic";
}

export interface ViewErrorCopy {
  kind: ViewErrorKind;
  /** 拒绝态标题覆盖通用标题；不包含任何资源名/路径/计数。 */
  title: string;
  /** 拒绝态的安全语义说明（原文如实呈现于错误消息之后）。 */
  note?: string;
}

const VIEW_ERROR_COPY: Record<ViewErrorKind, ViewErrorCopy> = {
  auth_required: {
    kind: "auth_required",
    title: "需要登录以继续访问",
    note: "登录凭证缺失或已过期；重新登录后可进入管理台继续操作。",
  },
  forbidden: {
    kind: "forbidden",
    title: "当前账号无访问权限",
    note: "如需访问请联系项目管理员。为保护隐私，此处不显示无权限资源的名称或数量。",
  },
  generic: { kind: "generic", title: "服务响应异常" },
};

export function viewErrorCopy(err: unknown): ViewErrorCopy {
  return VIEW_ERROR_COPY[viewErrorKind(err)];
}

/**
 * 视图错误状态值：message 原样用于行内 banner，整页错误把整体传给
 * ViewErrorState 由共享组件分流拒绝态文案。
 */
export interface ViewError {
  message: string;
  err: unknown;
}

export function viewErrorFrom(err: unknown): ViewError {
  return { message: errorMessage(err), err };
}

/** 视图当前应呈现的互斥状态（加载 > 错误 > 筛选无结果 > 首次空 > 数据）。 */
export type ViewStateKind =
  | "loading"
  | "error"
  | "no_results"
  | "initial_empty"
  | "data";

export function viewStateKind(input: {
  loading: boolean;
  error: unknown;
  hasData: boolean;
  filtered: boolean;
}): ViewStateKind {
  if (input.loading) return "loading";
  if (input.error) return "error";
  if (!input.hasData) return input.filtered ? "no_results" : "initial_empty";
  return "data";
}

/** 对话框焦点锁定的可聚焦判定（真实 DOM 遍历在 dialogA11y.ts，逻辑在此可单测）。 */
export interface FocusableProbe {
  tag: string;
  disabled?: boolean;
  /** aria-hidden 或不可见。 */
  hidden?: boolean;
  /** input 的 type；type="hidden" 不可聚焦。 */
  type?: string | null;
  tabIndex?: number | null;
}

export function isFocusableElement(el: FocusableProbe): boolean {
  if (el.disabled || el.hidden || el.type === "hidden") return false;
  const tag = el.tag.toLowerCase();
  if (["a", "button", "input", "select", "textarea"].includes(tag)) {
    return true;
  }
  return el.tabIndex !== undefined && el.tabIndex !== null && el.tabIndex >= 0;
}
