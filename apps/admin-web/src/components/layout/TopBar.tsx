import type { Organization, Project, OperatorUser } from "../../types.ts";
import { Icon } from "../common/Icon.tsx";
import { UserMenu } from "./UserMenu.tsx";

interface TopBarProps {
  user: OperatorUser;
  currentOrg: Organization;
  currentProject?: Project | null;
  activeScope: "org" | "project";
  pageTitle?: string;
  onNavigateToHub: () => void;
  onOpenSearch?: () => void;
  /** <1024 时打开项目导航抽屉（P2-T013 响应式，≤768 单栏/导航抽屉）。 */
  onOpenNavDrawer?: () => void;
}

export const TopBar: React.FC<TopBarProps> = ({
  user,
  currentOrg,
  currentProject,
  activeScope,
  pageTitle = "当前页面",
  onNavigateToHub,
  onOpenSearch,
  onOpenNavDrawer,
}) => {
  return (
    <header className="h-12 w-full bg-white border-b border-slate-200 flex items-center justify-between px-4 shrink-0 z-40">
      {/* Left: Brand + Breadcrumbs */}
      <div className="flex items-center gap-3 min-w-0">
        {onOpenNavDrawer && (
          <button
            type="button"
            onClick={onOpenNavDrawer}
            aria-label="打开项目导航"
            aria-haspopup="dialog"
            className="lg:hidden p-1.5 rounded-md text-slate-500 hover:text-slate-800 hover:bg-slate-100 focus:outline-none focus:ring-2 focus:ring-brand-500"
          >
            <Icon name="dashboard" size={18} />
          </button>
        )}
        <button
          onClick={onNavigateToHub}
          className="flex items-center gap-2 group cursor-pointer focus:outline-none focus:ring-2 focus:ring-brand-500 rounded"
          title="返回项目中心"
        >
          <div className="w-7 h-7 rounded-md bg-brand-700 flex items-center justify-center text-white font-bold text-xs shadow-sm tracking-tight select-none">
            DF
          </div>
        </button>

        <div className="h-3.5 w-[1px] bg-slate-200"></div>

        <nav
          aria-label="面包屑"
          className="flex items-center gap-1.5 text-xs text-slate-500 font-medium truncate"
        >
          <button
            onClick={onNavigateToHub}
            className="hover:text-slate-800 cursor-pointer transition-colors focus:outline-none truncate"
          >
            {currentOrg.name}
          </button>

          <span className="text-slate-300">/</span>

          {activeScope === "project" && currentProject ? (
            <>
              <span className="text-slate-700 font-semibold truncate">
                {currentProject.name}
              </span>
              <span className="text-slate-300">/</span>
              <span className="text-slate-900 font-semibold truncate">
                {pageTitle}
              </span>
            </>
          ) : (
            <span className="text-brand-700 font-semibold">项目中心</span>
          )}
        </nav>
      </div>

      {onOpenSearch && (
        <button
          type="button"
          onClick={onOpenSearch}
          className="hidden sm:flex items-center gap-2 flex-1 min-w-0 max-w-md mx-6 px-2.5 py-1.5 bg-slate-50 hover:bg-slate-100 text-slate-600 text-xs rounded-md border border-slate-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 transition-colors"
        >
          <Icon name="search" size={18} className="shrink-0" />
          <span className="truncate">搜索知识、FAQ、API…</span>
        </button>
      )}

      {/* Right: Actions & User Avatar */}
      <div className="flex items-center gap-1.5 shrink-0">
        <button
          className="w-8 h-8 rounded hover:bg-slate-100 text-slate-500 hover:text-slate-700 flex items-center justify-center relative transition-colors"
          title="通知"
          aria-label="通知中心"
        >
          <Icon name="notifications" size={19} />
          <span className="absolute top-1.5 right-1.5 w-1.5 h-1.5 bg-brand-600 rounded-full ring-2 ring-white"></span>
        </button>

        <button
          className="w-8 h-8 rounded hover:bg-slate-100 text-slate-500 hover:text-slate-700 flex items-center justify-center transition-colors"
          title="帮助"
          aria-label="帮助文档"
        >
          <Icon name="help" size={19} />
        </button>

        <div className="h-4 w-[1px] bg-slate-200 mx-1"></div>

        <UserMenu user={user} />
      </div>
    </header>
  );
};
