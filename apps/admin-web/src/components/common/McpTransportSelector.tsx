import { Label, RadioGroup, RadioGroupItem } from "@docfabric/ui";
import { cn } from "@docfabric/ui/lib/utils";
import {
  MCP_TRANSPORTS,
  type McpClientTransport,
} from "../../services/mcpClientConfig.ts";

const TRANSPORT_LABELS: Record<McpClientTransport, string> = {
  http: "HTTP 直连（推荐）",
  stdio: "stdio 命令",
};

const TRANSPORT_DESCRIPTIONS: Record<McpClientTransport, string> = {
  http: "客户端直接连接 MCP 端点，少一层进程；支持 Streamable HTTP 的客户端首选。",
  stdio:
    "由本机 docfabric CLI（docfabric mcp）把 stdio 桥接到同一端点，供仅支持 stdio 的客户端使用。",
};

export interface McpTransportSelectorProps {
  /** Prefix for the radio ids; two instances on one page must not share it. */
  idPrefix: string;
  value: McpClientTransport;
  onChange: (transport: McpClientTransport) => void;
  ariaLabel?: string;
}

/**
 * Picks how an MCP client reaches a DocFabric endpoint. Both options talk to
 * the same server endpoint; see `MCP_STDIO_PARITY_NOTE`.
 */
export function McpTransportSelector({
  idPrefix,
  value,
  onChange,
  ariaLabel = "选择 MCP 接入方式",
}: McpTransportSelectorProps) {
  return (
    <RadioGroup
      value={value}
      onValueChange={(next) => onChange(next as McpClientTransport)}
      aria-label={ariaLabel}
      className="grid gap-2.5 sm:grid-cols-2"
    >
      {MCP_TRANSPORTS.map((transport) => {
        const selected = transport === value;
        return (
          <Label
            key={transport}
            htmlFor={`${idPrefix}-${transport}`}
            className={cn(
              "flex cursor-pointer flex-col items-start gap-1.5 rounded-lg border p-3 font-normal hover:border-primary/40",
              selected
                ? "border-primary/50 bg-accent/40 ring-1 ring-primary/30"
                : "border-border bg-surface",
            )}
            data-testid={`mcp-transport-${transport}`}
            data-state={selected ? "checked" : "unchecked"}
          >
            <div className="flex items-center gap-2">
              <RadioGroupItem
                id={`${idPrefix}-${transport}`}
                value={transport}
              />
              <span className="text-sm font-medium text-foreground">
                {TRANSPORT_LABELS[transport]}
              </span>
            </div>
            <p className="text-xs leading-relaxed text-muted-foreground">
              {TRANSPORT_DESCRIPTIONS[transport]}
            </p>
          </Label>
        );
      })}
    </RadioGroup>
  );
}
