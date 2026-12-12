import type { SiteAppearance, ThemeTokenSet } from "../siteTheme.ts";
import { bestOnSolidColor } from "../siteTheme.ts";

export function ThemePreview({
  device,
  mode,
  page,
  presetKey,
  presetSubtitle,
  siteName,
  tokens,
  appearance,
  navLabels,
  logoUrl,
  faviconUrl,
  expanded = false,
}: {
  device: "desktop" | "mobile";
  mode: "light" | "dark";
  page: "home" | "doc";
  presetKey: string;
  presetSubtitle: string;
  siteName: string;
  tokens: ThemeTokenSet;
  appearance: SiteAppearance;
  navLabels: string[];
  logoUrl?: string;
  faviconUrl?: string;
  expanded?: boolean;
}) {
  const effectivePage =
    page === "home" && appearance.homeMode === "first-doc" ? "doc" : page;
  const onBrand = bestOnSolidColor(tokens.brandPrimary);
  const subtitle = appearance.brandSubtitle?.trim() || presetSubtitle;
  const heroTitle = appearance.hero?.title?.trim() || siteName;
  const heroSubtitle =
    appearance.hero?.subtitle?.trim() ||
    "结构化文档、可验证发布快照与受控访问策略统一在此呈现。";
  const cliCommand =
    appearance.hero?.cliCommand?.trim() || "npx @docfabric/cli init";
  const headerLinks = (appearance.headerLinks ?? []).slice(0, 5);
  const quickTopics = (appearance.hero?.quickTopics ?? []).length
    ? (appearance.hero?.quickTopics ?? []).slice(0, 6)
    : [
        { label: "快速开始", url: "/" },
        { label: "权限矩阵", url: "/" },
        { label: "发布流程", url: "/" },
      ];
  const sidebarItems = navLabels.length
    ? navLabels.slice(0, 5)
    : ["快速入门", "权限与空间", "发布快照与回滚"];
  const tocItems = ["核心概览", "配置参数", "常见问题"];
  const codeBg = mode === "dark" ? "#05070B" : "#0F172A";
  const codeText = "#E2E8F0";

  const announcementBar =
    appearance.announcement?.enabled && appearance.announcement.text.trim() ? (
      <div
        className="flex items-center justify-center gap-2 border-b px-3 py-1 text-[11px]"
        style={{
          background: tokens.containerBackground,
          borderColor: tokens.borderDivider,
          color: tokens.bodyText,
        }}
      >
        <span
          className="inline-block size-2 rounded-full"
          style={{ background: tokens.brandPrimary }}
        />
        <span className="truncate">{appearance.announcement.text}</span>
        {appearance.announcement.linkLabel ? (
          <span
            className="font-medium underline"
            style={{ color: tokens.bodyLink }}
          >
            {appearance.announcement.linkLabel}
          </span>
        ) : null}
      </div>
    ) : null;

  const headerChrome = (
    <div
      className="flex items-center justify-between gap-2 border-b px-3 py-2"
      style={{
        borderColor: tokens.borderDivider,
        background: tokens.pageBackground,
      }}
    >
      <div className="flex min-w-0 items-center gap-2">
        {faviconUrl && device === "desktop" ? (
          <img
            src={faviconUrl}
            alt="Favicon"
            className="size-4 shrink-0 rounded object-contain"
          />
        ) : null}
        {logoUrl ? (
          <img
            src={logoUrl}
            alt={siteName}
            className="h-5 max-w-[96px] shrink-0 object-contain"
          />
        ) : (
          <span
            className="flex h-6 w-6 shrink-0 items-center justify-center rounded text-xs font-semibold"
            style={{ background: tokens.brandPrimary, color: onBrand }}
            aria-hidden="true"
          >
            {siteName.slice(0, 1).toUpperCase() || "D"}
          </span>
        )}
        <div className="min-w-0">
          <div className="truncate text-xs font-semibold">{siteName}</div>
          <div
            className="truncate text-[10px]"
            style={{ color: tokens.mutedText }}
          >
            {subtitle}
          </div>
        </div>
        {device === "desktop" && (
          <div className="ml-3 flex items-center gap-2.5 text-[11px]">
            <span style={{ color: tokens.brandPrimary, fontWeight: 600 }}>
              概览
            </span>
            <span style={{ color: tokens.mutedText }}>产品文档</span>
            <span style={{ color: tokens.mutedText }}>API 参考</span>
            <span style={{ color: tokens.mutedText }}>FAQ</span>
          </div>
        )}
      </div>
      <div className="flex shrink-0 items-center gap-2">
        {device === "desktop" &&
          headerLinks.slice(0, 2).map((link, idx) => (
            <span
              key={idx}
              className="text-[10px] underline"
              style={{ color: tokens.bodyLink }}
            >
              {link.label || "外链"}
            </span>
          ))}
        <span
          className="rounded-md border px-2 py-0.5 text-[10px]"
          style={{
            borderColor: tokens.borderDivider,
            color: tokens.mutedText,
            background: tokens.containerBackground,
          }}
        >
          搜索 ⌘K
        </span>
        <span
          className="rounded border px-1.5 py-0.5 text-[10px]"
          style={{
            borderColor: tokens.borderDivider,
            color: tokens.mutedText,
          }}
        >
          {mode === "dark" ? "☾" : "☀"}
        </span>
      </div>
    </div>
  );

  const footerChrome = (
    <div
      className="mt-auto flex flex-wrap items-center justify-between gap-2 border-t px-4 py-2.5 text-[10px]"
      style={{
        borderColor: tokens.borderDivider,
        background: tokens.sidebarBackground,
        color: tokens.mutedText,
      }}
    >
      <span>
        {appearance.footer?.copyright?.trim() || `© 2026 ${siteName}`}
      </span>
      <div className="flex flex-wrap gap-3">
        {(appearance.footer?.columns ?? []).slice(0, 2).map((col, idx) => (
          <span key={idx}>
            <strong style={{ color: tokens.bodyText }}>
              {col.title || `栏目 ${idx + 1}`}
            </strong>
            {col.links.length > 0 ? ` (${col.links.length})` : ""}
          </span>
        ))}
      </div>
    </div>
  );

  const homeBody = (() => {
    if (presetKey === "developer-portal") {
      return (
        <div className="space-y-4 p-4">
          <div
            className="grid gap-3 rounded-lg border p-3.5"
            style={{
              gridTemplateColumns:
                device === "desktop" ? "1.15fr 1fr" : "minmax(0,1fr)",
              borderColor: tokens.borderDivider,
              background: tokens.containerBackground,
            }}
          >
            <div className="space-y-2">
              <div className="text-sm font-semibold">{heroTitle}</div>
              <p className="text-[11px]" style={{ color: tokens.mutedText }}>
                {heroSubtitle}
              </p>
              <div
                className="rounded border px-2.5 py-1.5 font-mono text-[10px]"
                style={{
                  background: codeBg,
                  color: codeText,
                  borderColor: tokens.borderDivider,
                }}
              >
                $ {cliCommand}
              </div>
            </div>
            <div
              className="space-y-1 rounded border p-2.5 font-mono text-[10px]"
              style={{
                background: codeBg,
                color: codeText,
                borderColor: tokens.borderDivider,
              }}
            >
              <div style={{ color: "#2DD4BF" }}>POST /api/v1/publications</div>
              <div>Authorization: Bearer &lt;token&gt;</div>
              <div style={{ color: "#93C5FD" }}>201 Created · ETag</div>
            </div>
          </div>
          <div className="grid grid-cols-2 gap-2.5 text-[11px]">
            <div
              className="rounded border p-2.5"
              style={{ borderColor: tokens.borderDivider }}
            >
              <div className="font-semibold">SDK 与认证接入</div>
              <div style={{ color: tokens.mutedText }}>
                Bearer Token 与签名校验规范
              </div>
            </div>
            <div
              className="rounded border p-2.5"
              style={{ borderColor: tokens.borderDivider }}
            >
              <div className="font-semibold">API 契约清单</div>
              <div style={{ color: tokens.mutedText }}>
                OpenAPI 3.1 端点速查表
              </div>
            </div>
          </div>
        </div>
      );
    }
    if (presetKey === "internal-knowledge") {
      return (
        <div className="space-y-3 p-4">
          <div
            className="flex items-center justify-between rounded-lg border px-3 py-2 text-xs"
            style={{
              borderColor: tokens.borderDivider,
              background: tokens.containerBackground,
            }}
          >
            <span className="font-semibold">{heroTitle} · 内部工作台</span>
            <span style={{ color: tokens.mutedText }}>检索全部已批准文档</span>
          </div>
          <div
            className="grid gap-2 text-[11px]"
            style={{
              gridTemplateColumns:
                device === "desktop" ? "repeat(4,1fr)" : "repeat(2,1fr)",
            }}
          >
            {["入职引导", "研发规范", "值班手册", "发布审计"].map((item) => (
              <div
                key={item}
                className="rounded border p-2"
                style={{
                  borderColor: tokens.borderDivider,
                  background: tokens.containerBackground,
                }}
              >
                <div className="font-medium">{item}</div>
              </div>
            ))}
          </div>
          <div
            className="grid gap-3 text-[11px]"
            style={{
              gridTemplateColumns:
                device === "desktop" ? "1fr 1fr" : "minmax(0,1fr)",
            }}
          >
            <div
              className="rounded border p-2.5"
              style={{ borderColor: tokens.borderDivider }}
            >
              <div className="mb-1 font-semibold">空间目录总览</div>
              {sidebarItems.slice(0, 3).map((item) => (
                <div key={item} style={{ color: tokens.bodyLink }}>
                  • {item}
                </div>
              ))}
            </div>
            <div
              className="rounded border p-2.5"
              style={{ borderColor: tokens.borderDivider }}
            >
              <div className="mb-1 font-semibold">近期批准修订</div>
              <div style={{ color: tokens.mutedText }}>
                Rev #14 · 发布策略更新
              </div>
              <div style={{ color: tokens.mutedText }}>
                Rev #12 · 成员权限基线
              </div>
            </div>
          </div>
        </div>
      );
    }
    if (presetKey === "partner-portal") {
      return (
        <div className="space-y-3.5 p-4">
          <div
            className="grid gap-3 rounded-lg border p-3.5"
            style={{
              gridTemplateColumns:
                device === "desktop" ? "1.2fr 0.8fr" : "minmax(0,1fr)",
              borderColor: tokens.borderDivider,
              background: tokens.containerBackground,
            }}
          >
            <div className="space-y-1.5">
              <div className="text-sm font-semibold">{heroTitle}</div>
              <p className="text-[11px]" style={{ color: tokens.mutedText }}>
                {heroSubtitle}
              </p>
              <span
                className="inline-block rounded px-2.5 py-1 text-[10px] font-medium"
                style={{ background: tokens.brandPrimary, color: onBrand }}
              >
                查看交付指南
              </span>
            </div>
            <div
              className="grid grid-cols-2 gap-1.5 rounded border p-2 text-[10px]"
              style={{
                borderColor: tokens.borderDivider,
                background: tokens.pageBackground,
              }}
            >
              <div>
                <div className="font-semibold">12</div>
                <div style={{ color: tokens.mutedText }}>发布文档</div>
              </div>
              <div>
                <div className="font-semibold">4</div>
                <div style={{ color: tokens.mutedText }}>API 端点</div>
              </div>
            </div>
          </div>
          <div className="grid grid-cols-2 gap-2.5 text-[11px]">
            <div
              className="rounded border p-2.5"
              style={{ borderColor: tokens.borderDivider }}
            >
              <div className="font-semibold">渠道集成方案</div>
              <div style={{ color: tokens.mutedText }}>
                标准认证与回调契约说明
              </div>
            </div>
            <div
              className="rounded border p-2.5"
              style={{ borderColor: tokens.borderDivider }}
            >
              <div className="font-semibold">联合交付清单</div>
              <div style={{ color: tokens.mutedText }}>
                环境验收与安全检查项
              </div>
            </div>
          </div>
        </div>
      );
    }
    if (presetKey === "blank") {
      return (
        <div className="space-y-3 p-4 text-xs">
          <div
            className="border-b pb-2"
            style={{ borderColor: tokens.borderDivider }}
          >
            <div className="text-sm font-semibold">{heroTitle}</div>
            <div className="text-[11px]" style={{ color: tokens.mutedText }}>
              极简发丝线目录索引 · 推荐启用「直达首篇文档」
            </div>
          </div>
          {sidebarItems.map((item, idx) => (
            <div
              key={item}
              className="flex items-center justify-between border-b py-1.5"
              style={{ borderColor: tokens.borderDivider }}
            >
              <span>
                0{idx + 1}. {item}
              </span>
              <span style={{ color: tokens.bodyLink }}>阅读 →</span>
            </div>
          ))}
        </div>
      );
    }
    // Default: help-center
    return (
      <div className="space-y-3.5 p-4">
        <div
          className="rounded-lg border p-3.5 text-center"
          style={{
            borderColor: tokens.borderDivider,
            background: tokens.containerBackground,
          }}
        >
          <div className="text-sm font-semibold">{heroTitle}</div>
          <p
            className="mx-auto mt-1 max-w-md text-[11px]"
            style={{ color: tokens.mutedText }}
          >
            {heroSubtitle}
          </p>
          <div className="mt-2 flex flex-wrap justify-center gap-1.5">
            {quickTopics.slice(0, 4).map((topic, idx) => (
              <span
                key={idx}
                className="rounded-full border px-2 py-0.5 text-[10px]"
                style={{
                  borderColor: tokens.borderDivider,
                  background: tokens.pageBackground,
                  color: tokens.bodyLink,
                }}
              >
                {topic.label || "话题"}
              </span>
            ))}
          </div>
        </div>
        <div
          className="grid gap-2 text-[11px]"
          style={{
            gridTemplateColumns:
              device === "desktop" ? "repeat(3,1fr)" : "minmax(0,1fr)",
          }}
        >
          {sidebarItems.slice(0, 3).map((item) => (
            <div
              key={item}
              className="rounded border p-2.5"
              style={{ borderColor: tokens.borderDivider }}
            >
              <div className="font-semibold">{item}</div>
              <div className="mt-0.5" style={{ color: tokens.mutedText }}>
                自动派生自发布导航分组
              </div>
            </div>
          ))}
        </div>
      </div>
    );
  })();

  const docBody = (
    <div className="flex min-h-0 flex-1">
      {device === "desktop" && (
        <div
          className="w-40 shrink-0 space-y-1 border-r px-3 py-2 text-xs"
          style={{
            background: tokens.sidebarBackground,
            borderColor: tokens.borderDivider,
          }}
        >
          {sidebarItems.map((item, i) => (
            <div
              key={item}
              className="truncate rounded px-2 py-1"
              style={
                i === 0
                  ? {
                      background: tokens.containerBackground,
                      color: tokens.brandPrimary,
                      fontWeight: 600,
                    }
                  : { color: tokens.mutedText }
              }
            >
              {item}
            </div>
          ))}
        </div>
      )}
      <div className="min-w-0 flex-1 px-4 py-3 text-xs">
        <div
          className="mx-auto space-y-2.5"
          style={{
            maxWidth: appearance.contentWidth === "wide" ? 640 : 500,
          }}
        >
          <div className="flex items-center justify-between gap-2">
            <div className="text-sm font-semibold">
              {sidebarItems[0] ?? "用户与角色权限配置指南"}
            </div>
            <span
              className="rounded px-1.5 py-0.5 text-[10px]"
              style={{
                background: tokens.containerBackground,
                color: tokens.mutedText,
              }}
            >
              {appearance.contentWidth === "wide" ? "920px 宽幅" : "760px 标准"}
            </span>
          </div>
          <p style={{ color: tokens.bodyText }}>
            本指南说明组织角色、空间权限与多渠道发布站点的访问控制矩阵。
          </p>
          <div
            className="rounded-r border-l-4 px-3 py-2"
            style={{
              background: tokens.containerBackground,
              borderColor: tokens.brandPrimary,
            }}
          >
            提示：站点访问策略与文档权限相互独立。
          </div>
          <p>
            <span style={{ color: tokens.bodyLink }}>查看权限管理细节</span>
            <span style={{ color: tokens.mutedText }}>（链接色示例）</span>
          </p>
          <div
            className="space-y-1 rounded px-3 py-2 font-mono text-[10px]"
            style={{
              background: codeBg,
              color: codeText,
            }}
          >
            <div>GET /api/v1/projects/{"{projectId}"}</div>
            <div>Authorization: Bearer &lt;token&gt;</div>
          </div>
        </div>
      </div>
      {device === "desktop" && (
        <div
          className="hidden w-32 shrink-0 space-y-1 border-l px-3 py-2 text-[10px] lg:block"
          style={{
            borderColor: tokens.borderDivider,
            color: tokens.mutedText,
          }}
        >
          本页目录
          {tocItems.map((item) => (
            <div key={item}>{item}</div>
          ))}
        </div>
      )}
    </div>
  );

  const chrome = (
    <div
      className="flex h-full flex-col overflow-hidden rounded-lg border"
      style={{
        background: tokens.pageBackground,
        borderColor: tokens.borderDivider,
        color: tokens.bodyText,
      }}
      data-preview-template={presetKey}
      data-preview-mode={mode}
    >
      {announcementBar}
      {headerChrome}
      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
        {effectivePage === "home" ? homeBody : docBody}
        {footerChrome}
      </div>
    </div>
  );

  if (device === "desktop") {
    if (expanded) {
      return (
        <div
          className="h-[640px] w-full overflow-hidden rounded-xl border border-border"
          data-testid="theme-preview-expanded-desktop"
        >
          {chrome}
        </div>
      );
    }
    return (
      <div className="overflow-hidden rounded-xl border border-border">
        <div className="h-[462px] w-full overflow-hidden">
          <div
            style={{
              width: "166.67%",
              height: 770,
              transform: "scale(0.6)",
              transformOrigin: "top left",
            }}
            data-testid="theme-preview-desktop"
          >
            {chrome}
          </div>
        </div>
      </div>
    );
  }
  if (expanded) {
    return (
      <div className="flex justify-center overflow-hidden rounded-xl border border-border py-4">
        <div
          className="h-[640px] overflow-hidden"
          style={{ width: 390 }}
          data-testid="theme-preview-expanded-mobile"
        >
          {chrome}
        </div>
      </div>
    );
  }
  return (
    <div className="flex justify-center overflow-hidden rounded-xl border border-border py-4">
      <div
        className="h-[540px] overflow-hidden"
        style={{
          width: 390,
          transform: "scale(0.85)",
          transformOrigin: "top center",
        }}
        data-testid="theme-preview-mobile"
      >
        {chrome}
      </div>
    </div>
  );
}
