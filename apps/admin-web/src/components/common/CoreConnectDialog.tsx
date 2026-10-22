import { OverlayDialog } from "./OverlayDialog.tsx";

export interface CoreConnection {
  baseUrl: string;
  token: string;
  /**
   * Explicit Organization ID for entry points whose contract operation needs
   * one. OpenAPI 0.11.0 has no organization-listing operation, so this value
   * is an operator input, never a fixture organization name.
   */
  organizationId?: string;
}

/**
 * Shared Core connection dialog (P2-EXIT remediation). Credentials live only
 * in the owning view's memory; they are never persisted or logged.
 */
export function CoreConnectDialog({
  onClose,
  onConnect,
  requireOrganization = false,
  initialOrganizationId = "",
  note,
}: {
  onClose: () => void;
  onConnect: (connection: CoreConnection) => void;
  requireOrganization?: boolean;
  initialOrganizationId?: string;
  note?: string;
}) {
  return (
    <OverlayDialog label="连接 Core API" onClose={onClose}>
      <form
        className="p-5 space-y-4"
        onSubmit={(event) => {
          event.preventDefault();
          const f = new FormData(event.currentTarget);
          onConnect({
            baseUrl: String(f.get("base")),
            token: String(f.get("token")),
            organizationId: requireOrganization
              ? String(f.get("organizationId") ?? "").trim()
              : undefined,
          });
        }}
      >
        <div>
          <h3 className="text-sm font-semibold text-slate-800">
            连接 Core API
          </h3>
          <p className="text-xs text-slate-500 mt-1 leading-relaxed">
            凭证仅用于当前页面内存，不会写入浏览器存储。
            {note ?? ""}
          </p>
        </div>
        {requireOrganization && (
          <label className="block text-xs text-slate-600">
            Organization ID
            <input
              autoFocus
              required
              name="organizationId"
              defaultValue={initialOrganizationId}
              placeholder="例如 org-acme"
              className="w-full mt-1 px-3 py-2 border border-slate-300 rounded-lg text-xs font-mono"
            />
            <span className="text-[11px] text-slate-400 mt-1 block">
              正式契约（OpenAPI 0.11.0）没有组织枚举操作，因此项目中心以显式
              Organization ID 作为输入，不使用演示组织名。
            </span>
          </label>
        )}
        <label className="block text-xs text-slate-600">
          API 地址
          <input
            autoFocus={!requireOrganization}
            required
            name="base"
            defaultValue="/api/v1"
            className="w-full mt-1 px-3 py-2 border border-slate-300 rounded-lg text-xs font-mono"
          />
        </label>
        <label className="block text-xs text-slate-600">
          Bearer 凭证
          <input
            required
            name="token"
            type="password"
            autoComplete="off"
            className="w-full mt-1 px-3 py-2 border border-slate-300 rounded-lg text-xs"
          />
        </label>
        <button className="px-4 py-2 bg-brand-600 hover:bg-brand-700 text-white rounded-lg text-xs font-semibold w-full">
          连接并加载
        </button>
      </form>
    </OverlayDialog>
  );
}
