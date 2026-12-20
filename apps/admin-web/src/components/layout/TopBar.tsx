import type { ReactNode } from "react";
import { Button, ConsoleIcon, Separator } from "@docfabric/ui";
import type { Organization, Project, OperatorUser } from "../../types.ts";
import { UserMenu } from "./UserMenu.tsx";

interface TopBarProps {
  user: OperatorUser;
  currentOrg: Organization;
  currentProject?: Project | null;
  activeScope: "org" | "project";
  pageTitle?: string;
  onNavigateToHub: () => void;
  search?: ReactNode;
  /** Optional project-scoped command palette trigger injected by the shell. */
  commandPaletteTrigger?: ReactNode;
  actions?: ReactNode;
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
  commandPaletteTrigger,
  actions,
  onOpenNavDrawer,
  onBeforeLogout,
}) => {
  return (
    <header className="console-palette z-40 flex h-14 w-full shrink-0 items-center justify-between gap-2 border-b border-border bg-surface px-3 sm:px-4">
      {/* Left: Brand + Breadcrumbs */}
      <div className="flex min-w-0 flex-1 items-center gap-2 sm:flex-initial sm:gap-3">
        {onOpenNavDrawer && (
          <Button
            type="button"
            variant="outline"
            size="icon"
            onClick={onOpenNavDrawer}
            aria-label={
              activeScope === "project" ? "打开项目导航" : "打开组织导航"
            }
            aria-haspopup="dialog"
            className="size-10 lg:hidden"
          >
            <ConsoleIcon name="menu" size={18} />
          </Button>
        )}

        <Button
          type="button"
          variant="ghost"
          size="icon"
          onClick={onNavigateToHub}
          className="size-8 shrink-0 rounded-lg bg-primary p-0 text-primary-foreground hover:bg-primary-hover hover:text-primary-foreground"
          title="返回项目中心"
          aria-label="DF 返回项目中心"
        >
          <span
            aria-hidden="true"
            className="text-xs font-semibold select-none"
          >
            DF
          </span>
        </Button>

        <Separator
          orientation="vertical"
          className="hidden h-4 shrink-0 sm:block"
        />

        <nav
          aria-label="面包屑"
          className="flex min-w-0 items-center gap-2 text-[13px] font-medium text-secondary-foreground"
        >
          <Button
            type="button"
            variant="link"
            size="xs"
            onClick={onNavigateToHub}
            className="hidden h-auto min-w-0 max-w-36 justify-start truncate p-0 text-[13px] font-medium text-secondary-foreground hover:text-foreground hover:no-underline sm:inline-flex"
          >
            <span className="truncate">{currentOrg.name}</span>
          </Button>

          <span
            aria-hidden="true"
            className="hidden shrink-0 text-muted-foreground sm:inline"
          >
            /
          </span>

          {activeScope === "project" && currentProject ? (
            <>
              <span className="hidden max-w-36 truncate text-secondary-foreground sm:block">
                {currentProject.name}
              </span>
              <span
                aria-hidden="true"
                className="hidden shrink-0 text-muted-foreground sm:inline"
              >
                /
              </span>
              <span aria-current="page" className="truncate text-foreground">
                {pageTitle}
              </span>
            </>
          ) : (
            <span aria-current="page" className="truncate text-foreground">
              {pageTitle}
            </span>
          )}
        </nav>
      </div>

      {search}

      {/* Right: Actions + User Account & Theme Menu */}
      <div className="flex shrink-0 items-center gap-1.5">
        {commandPaletteTrigger}
        {actions}
        <UserMenu user={user} onBeforeLogout={onBeforeLogout} />
      </div>
    </header>
  );
};
