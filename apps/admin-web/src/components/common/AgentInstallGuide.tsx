import { Button, ConsoleIcon } from "@docfabric/ui";
import { StatusBadge } from "../patterns/index.ts";
import { CliDownloadPanel } from "./CliDownloadPanel.tsx";
import {
  buildAgentInstallCommand,
  describeAgentInstallClients,
} from "../../services/agentInstallService.ts";

export interface AgentInstallGuideProps {
  /** Admin MCP endpoint; the install command is derived from its origin. */
  endpointUrl: string;
  /** Whether the install command was just copied (drives the button label). */
  copied: boolean;
  onCopyCommand: (text: string) => void;
  /** Demo mode: the embedded CLI download list uses the fixture service. */
  demo?: boolean;
}

/**
 * The recommended way to connect an agent (P3-E17 / ADR-077): one
 * `docfabric agent install` installs the Agent Skill, stores the token in a
 * local 0600 file and registers the stdio bridge. The page only shows the
 * command; the token is pasted into the CLI prompt and never appears here.
 */
export function AgentInstallGuide({
  endpointUrl,
  copied,
  onCopyCommand,
  demo = false,
}: AgentInstallGuideProps) {
  const command = buildAgentInstallCommand(endpointUrl);
  return (
    <div
      className="min-w-0 space-y-3 rounded-lg border border-primary/30 bg-surface p-4"
      data-testid="agent-install-guide"
    >
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-sm font-medium text-foreground">
          一条命令安装（推荐）
        </span>
        <StatusBadge tone="success">推荐</StatusBadge>
      </div>
      <p className="text-xs leading-relaxed text-muted-foreground">
        一条命令会安装 DocFabric Agent Skill、写入本机配置并注册 MCP（经
        docfabric CLI 以 stdio 桥接）。令牌只保存在本机权限为 0600
        的文件里，不会写进 Agent 客户端的配置。
      </p>
      <ol className="list-decimal space-y-3 pl-5 text-sm text-foreground">
        <li className="space-y-2">
          <span className="text-xs font-medium text-foreground">
            下载并安装 docfabric CLI
          </span>
          <CliDownloadPanel variant="inline" collapsible demo={demo} />
        </li>
        <li className="space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs font-medium text-foreground">
              运行安装命令，按提示粘贴刚签发的 API 令牌
            </span>
            <Button
              type="button"
              size="xs"
              variant="outline"
              data-testid="agent-install-copy-command"
              onClick={() => onCopyCommand(command)}
            >
              <ConsoleIcon name={copied ? "check" : "content_copy"} size={12} />
              {copied ? "已复制命令" : "复制命令"}
            </Button>
          </div>
          <pre
            tabIndex={0}
            className="max-w-full overflow-x-auto rounded-md border border-border bg-surface p-3 font-mono text-xs leading-relaxed text-foreground focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none"
            data-testid="agent-install-command"
          >
            {command}
          </pre>
        </li>
        <li className="space-y-1">
          <span className="text-xs font-medium text-foreground">
            重启或新开 Agent 会话
          </span>
          <p className="text-xs leading-relaxed text-muted-foreground">
            {describeAgentInstallClients()}
          </p>
        </li>
      </ol>
    </div>
  );
}
