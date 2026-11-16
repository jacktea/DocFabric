import type { ReactNode } from "react";
import type { Organization, Project, OperatorUser } from "../../types.ts";
import { Icon } from "../common/Icon.tsx";
import { ThemeSwitcherButton } from "./ThemeSwitcher.tsx";
import { UserMenu } from "./UserMenu.tsx";

interface TopBarProps {
  user: OperatorUser;
  currentOrg: Organization;
  currentProject?: Project | null;
  activeScope: "org" | "project";
  pageTitle?: string;
  onNavigateToHub: () => void;
  search?: ReactNode;
  /** <1024 时打开项目导航抽屉（P2-T013 响应式，≤768 单栏/导航抽屉）。 */
  onOpenNavDrawer?: () => void;
  onBeforeLogout?: () => boolean;
}

export const TopBar: React.FC<TopBarProps> = ({
  user,
  currentOrg,
  currentProject,
  activeScope,
  pageTitle = "当前页面",
  onNavigateToHub,
  search,
  onOpenNavDrawer,
  onBeforeLogout,
}) => {
  return (
    <header className="console-palette h-14 w-full bg-[var(--console-surface)] border-b border-[var(--console-line)] flex items-center justify-between gap-2 px-3 sm:px-4 shrink-0 z-40">
      {/* Left: Brand + Breadcrumbs */}
      <div className="flex flex-1 sm:flex-initial sm:min-w-0 items-center gap-2 sm:gap-3 min-w-0">
        {onOpenNavDrawer && (
          <button
            type="button"
            onClick={onOpenNavDrawer}
            aria-label={
              activeScope === "project" ? "打开项目导航" : "打开组织导航"
            }
            aria-haspopup="dialog"
            className="lg:hidden console-button h-9 w-9 p-0"
          >
            <Icon name="menu" size={18} />
          </button>
        )}
        <button
          onClick={onNavigateToHub}
          className="shrink-0 rounded-lg"
          title="返回项目中心"
        >
          <div className="w-8 h-8 rounded-lg bg-[var(--console-accent)] flex items-center justify-center text-[var(--console-on-accent)] font-semibold text-xs select-none">
            DF
          </div>
        </button>

        <div className="hidden sm:block h-4 w-px shrink-0 bg-[var(--console-line)]"></div>

        <nav
          aria-label="面包屑"
          className="flex min-w-0 items-center gap-2 text-[13px] text-[var(--console-secondary)] font-medium"
        >
          <button
            onClick={onNavigateToHub}
            className="hidden sm:block min-w-0 max-w-36 hover:text-[var(--console-ink)] transition-colors truncate"
          >
            {currentOrg.name}
          </button>

          <span
            aria-hidden="true"
            className="hidden sm:inline shrink-0 text-[var(--console-muted)]"
          >
            /
          </span>

          {activeScope === "project" && currentProject ? (
            <>
              <span className="hidden sm:block max-w-36 text-[var(--console-secondary)] truncate">
                {currentProject.name}
              </span>
              <span
                aria-hidden="true"
                className="hidden sm:inline shrink-0 text-[var(--console-muted)]"
              >
                /
              </span>
              <span
                aria-current="page"
                className="text-[var(--console-ink)] truncate"
              >
                {pageTitle}
              </span>
            </>
          ) : (
            <span
              aria-current="page"
              className="text-[var(--console-ink)] truncate"
            >
              {pageTitle}
            </span>
          )}
        </nav>
      </div>

      {search}

      {/* Right: Actions & User Avatar */}
      <div className="flex items-center gap-1 shrink-0">
        <ThemeSwitcherButton />
        <button
          className="w-8 h-8 rounded-lg hover:bg-[var(--console-hover)] text-[var(--console-muted)] hover:text-[var(--console-ink)] flex items-center justify-center relative transition-colors"
          title="通知"
          aria-label="通知中心"
        >
          <Icon name="notifications" size={16} />
          <span className="absolute top-1.5 right-1.5 w-1.5 h-1.5 bg-brand-600 rounded-full ring-2 ring-[var(--console-surface)]"></span>
        </button>

        <button
          className="w-8 h-8 rounded-lg hover:bg-[var(--console-hover)] text-[var(--console-muted)] hover:text-[var(--console-ink)] flex items-center justify-center transition-colors"
          title="帮助"
          aria-label="帮助文档"
        >
          <Icon name="help" size={16} />
        </button>

        <div className="hidden sm:block h-4 w-px bg-[var(--console-line)] mx-1"></div>

        <UserMenu user={user} onBeforeLogout={onBeforeLogout} />
      </div>
    </header>
  );
};
