import React from "react";
import { ConsoleIcon } from "@docfabric/ui/components/icon";

interface IconProps {
  name: string;
  className?: string;
  size?: number;
}

/**
 * @deprecated Legacy Icon adapter (P2-T055 -> P2-T066).
 * Delegates to `@docfabric/ui` `ConsoleIcon` (Lucide icon mapping).
 */
export const Icon: React.FC<IconProps> = ({
  name,
  className = "",
  size = 18,
}) => <ConsoleIcon name={name} className={className} size={size} />;
