import React from "react";
import {
  Alert,
  AlertDescription,
  AlertTitle,
  ConsoleIcon,
} from "@docfabric/ui";
import type { OpsBulkResult } from "../../services/outboxDlqService.ts";
import { StatusBadge } from "../patterns/index.ts";

export interface OpsBulkReplayReceiptAlertProps {
  receipt: OpsBulkResult;
  testId: string;
  describeCode: (code: string | null) => string;
}

export const OpsBulkReplayReceiptAlert: React.FC<
  OpsBulkReplayReceiptAlertProps
> = ({ receipt, testId, describeCode }) => (
  <Alert
    variant={receipt.failed > 0 ? "warning" : "success"}
    role="status"
    data-testid={testId}
  >
    <ConsoleIcon
      name={receipt.failed > 0 ? "warning" : "check_circle"}
      size={16}
    />
    <AlertTitle>
      批量重放回执：共 {receipt.total} 条，成功 {receipt.succeeded} 条，失败{" "}
      {receipt.failed} 条
    </AlertTitle>
    <AlertDescription className="mt-1 space-y-1 text-xs">
      {receipt.items.map((item) => (
        <div key={item.id} className="flex flex-wrap items-center gap-2">
          <code className="font-mono">{item.id}</code>
          <StatusBadge tone={item.ok ? "success" : "danger"}>
            {item.ok ? "成功 (200)" : `失败 (${item.status})`}
          </StatusBadge>
          {!item.ok && <span>{describeCode(item.code)}</span>}
        </div>
      ))}
    </AlertDescription>
  </Alert>
);
